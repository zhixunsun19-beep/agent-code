/**
 * 影院只读对外能力（C18c）+ ask。
 */

import type { ChatModel, ToolCall, ToolResult, ToolRound } from "@agent-code/agent-core";
import {
  createToolRegistry,
  type ToolCallLogger,
  type ToolRegistry,
} from "@agent-code/agent-tools";
import { cinemas, films, halls, showtimes, type Db } from "@agent-code/db";
import { and, eq, gt, gte, lt, sql } from "drizzle-orm";

import { beijingDayUtcRange, parseYmd } from "./beijing-time";
import { parsePricingConfig, pricesByTicketType } from "./cinema-pricing";
import {
  computeShowEndsAt,
  DEFAULT_TRAILER_MINUTES,
  isShowtimeFormat,
  isShowtimeLanguage,
} from "./cinema-schedule";
import { isStopSale } from "./cinema-seat-rules";
import { buildSeatMap, countAvailableSeats } from "./cinema-seats";
import type { ExternalSkillContext } from "./external-skills";

function requireCinemaId(context: ExternalSkillContext): string | null {
  return context.cinemaId;
}

export async function handleGetCinemaInfo(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = requireCinemaId(context);
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const [row] = await context.db
    .select({
      name: cinemas.name,
      address: cinemas.address,
      openingHours: cinemas.openingHours,
      isOpen: cinemas.isOpen,
    })
    .from(cinemas)
    .where(eq(cinemas.id, cinemaId))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const [hallCount] = await context.db
    .select({ value: sql<number>`count(*)::int` })
    .from(halls)
    .where(eq(halls.cinemaId, cinemaId));

  return {
    status: 200,
    body: {
      name: row.name,
      address: row.address,
      opening_hours: row.openingHours,
      is_open: row.isOpen,
      hall_count: hallCount?.value ?? 0,
      demo: true,
      note: "演示用影院，不收费、非真实影院系统",
    },
  };
}

export async function handleListFilms(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = requireCinemaId(context);
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const rows = await context.db
    .select({
      id: films.id,
      title: films.title,
      durationMinutes: films.durationMinutes,
      genreTags: films.genreTags,
      synopsis: films.synopsis,
      ratingNote: films.ratingNote,
    })
    .from(films)
    .where(eq(films.isShowing, true));

  // 只保留本影院有场次的影片
  const withShows = await context.db
    .select({ filmId: showtimes.filmId })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(halls.cinemaId, cinemaId));
  const filmIds = new Set(withShows.map((r) => r.filmId));

  return {
    status: 200,
    body: {
      films: rows
        .filter((row) => filmIds.has(row.id))
        .map((row) => ({
          id: row.id,
          title: row.title,
          duration_minutes: row.durationMinutes,
          genre_tags: row.genreTags,
          synopsis: row.synopsis,
          rating_note: row.ratingNote,
        })),
    },
  };
}

export async function handleListShowtimes(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = requireCinemaId(context);
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const date = String(args.date ?? "");
  if (!parseYmd(date)) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const filmId = typeof args.film_id === "string" ? args.film_id : undefined;
  const languageRaw = args.language;
  const formatRaw = args.format;
  if (languageRaw !== undefined && !isShowtimeLanguage(languageRaw)) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }
  if (formatRaw !== undefined && !isShowtimeFormat(formatRaw)) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }
  const now = context.now ?? new Date();
  const { start, end } = beijingDayUtcRange(date);

  const conditions = [
    eq(halls.cinemaId, cinemaId),
    eq(showtimes.isOnSale, true),
    gte(showtimes.startsAt, start),
    lt(showtimes.startsAt, end),
    gt(showtimes.startsAt, now),
    eq(films.isShowing, true),
  ];
  if (filmId) {
    conditions.push(eq(showtimes.filmId, filmId));
  }
  if (isShowtimeLanguage(languageRaw)) {
    conditions.push(eq(showtimes.language, languageRaw));
  }
  if (isShowtimeFormat(formatRaw)) {
    conditions.push(eq(showtimes.format, formatRaw));
  }

  const rows = await context.db
    .select({
      id: showtimes.id,
      filmId: films.id,
      filmTitle: films.title,
      durationMinutes: films.durationMinutes,
      ratingNote: films.ratingNote,
      hallId: halls.id,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      priceCents: showtimes.priceCents,
      language: showtimes.language,
      format: showtimes.format,
      trailerMinutes: cinemas.trailerMinutes,
      pricingConfig: cinemas.pricingConfig,
      stopSaleMinutesBefore: cinemas.stopSaleMinutesBefore,
    })
    .from(showtimes)
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .innerJoin(cinemas, eq(cinemas.id, halls.cinemaId))
    .where(and(...conditions))
    .orderBy(showtimes.startsAt);

  const list = [];
  for (const row of rows) {
    // C19d：开场前 N 分钟停售的场次不再返回（Card 已说明）
    if (isStopSale(row.startsAt, now, row.stopSaleMinutesBefore ?? 15)) {
      continue;
    }
    const remaining = await countAvailableSeats(context.db, row.id, now);
    const endsAt = computeShowEndsAt(
      row.startsAt,
      row.durationMinutes,
      row.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
    );
    const pricing = parsePricingConfig(row.pricingConfig);
    const prices = pricesByTicketType(row.priceCents, row.startsAt, pricing);
    list.push({
      id: row.id,
      film_id: row.filmId,
      film_title: row.filmTitle,
      rating_note: row.ratingNote,
      hall_id: row.hallId,
      hall_name: row.hallName,
      language: row.language,
      format: row.format,
      starts_at: row.startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      price_cents: row.priceCents,
      prices_by_ticket_type: prices,
      remaining_seats: remaining ?? 0,
    });
  }

  return {
    status: 200,
    body: {
      date,
      timezone: "UTC+8",
      showtimes: list,
    },
  };
}

export async function handleGetSeatMap(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = requireCinemaId(context);
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const showtimeId = String(args.showtime_id ?? "");
  if (!showtimeId) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const [owned] = await context.db
    .select({ id: showtimes.id })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(and(eq(showtimes.id, showtimeId), eq(halls.cinemaId, cinemaId)))
    .limit(1);

  if (!owned) {
    return { status: 404, body: { error: "showtime_not_found" } };
  }

  return buildSeatMap(context.db, showtimeId, context.now ?? new Date());
}

const MAX_TOOL_ROUNDS = 3;
const MAX_TOOL_CALLS_PER_ROUND = 5;

const CINEMA_ASK_SYSTEM = `你是影院门店助手（演示用）。只能用只读工具回答：影院信息、影片、场次、座位图。
不要锁座、不要出票、不要改价。回答用简洁中文，并提醒这是演示数据。`;

export function createCinemaReadonlyToolRegistry(
  db: Db,
  cinemaId: string,
  now?: Date,
): ToolRegistry {
  const runHandler = async (
    handler: (
      args: Record<string, unknown>,
      context: ExternalSkillContext,
    ) => Promise<{ status: number; body: Record<string, unknown> }>,
    args: Record<string, unknown>,
  ) => {
    const fakeContext: ExternalSkillContext = {
      db,
      agentId: "",
      businessType: "cinema",
      restaurantId: null,
      cinemaId,
      mallId: null,
      genericMerchantId: null,
      clientId: "",
      chatModel: null as unknown as ChatModel,
      webBaseUrl: "",
      apiBaseUrl: "",
      now: now ?? new Date(),
    };
    const outcome = await handler(args, fakeContext);
    if (outcome.status >= 400) {
      return {
        kind: "not_found" as const,
        errorCode: String(outcome.body.error ?? "error"),
      };
    }
    return { kind: "ok" as const, data: outcome.body };
  };

  return createToolRegistry([
    {
      name: "get_cinema_info",
      description: "查询影院店名、地址、营业时间、厅数（演示用）。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => runHandler(handleGetCinemaInfo, {}),
    },
    {
      name: "list_films",
      description: "列出上映中的影片。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => runHandler(handleListFilms, {}),
    },
    {
      name: "list_showtimes",
      description: "按日期（YYYY-MM-DD，UTC+8）列场次；可选 film_id。",
      inputSchema: {
        type: "object",
        required: ["date"],
        properties: {
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          film_id: { type: "string", minLength: 1, maxLength: 64 },
        },
        additionalProperties: false,
      },
      execute: async (args) => runHandler(handleListShowtimes, args),
    },
    {
      name: "get_seat_map",
      description: "查询某场次座位图（可选/已售/已锁/不可售）。",
      inputSchema: {
        type: "object",
        required: ["showtime_id"],
        properties: {
          showtime_id: { type: "string", minLength: 1, maxLength: 64 },
        },
        additionalProperties: false,
      },
      execute: async (args) => runHandler(handleGetSeatMap, args),
    },
  ]);
}

export async function runCinemaAsk(options: {
  db: Db;
  chatModel: ChatModel;
  cinemaId: string;
  question: string;
  now?: Date;
}): Promise<{
  answer: string;
  rejected_tools: Array<{ name: string; status: string; errorCode: string | null }>;
}> {
  const { db, chatModel, cinemaId, question } = options;
  const registry = createCinemaReadonlyToolRegistry(db, cinemaId, options.now);
  const rejectedTools: Array<{ name: string; status: string; errorCode: string | null }> = [];

  const log: ToolCallLogger = async (record) => {
    if (
      record.status === "rejected_not_allowed" ||
      record.status === "rejected_bad_args" ||
      record.status === "rejected_limit"
    ) {
      rejectedTools.push({
        name: record.toolName,
        status: record.status,
        errorCode: record.errorCode,
      });
    }
  };

  const toolRounds: ToolRound[] = [];
  let answer = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const result = await chatModel.chat({
      system: CINEMA_ASK_SYSTEM,
      history: [],
      message: question,
      tools: registry.definitions(),
      toolRounds,
    });

    const calls: ToolCall[] = result.toolCalls ?? [];
    if (calls.length === 0) {
      answer = result.content.trim() || "暂时没有合适的回答。";
      break;
    }

    const results: ToolResult[] = [];
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index];
      if (!call) {
        continue;
      }
      const run =
        index < MAX_TOOL_CALLS_PER_ROUND
          ? await registry.run(
              call,
              {
                sessionId: "external-cinema-ask",
                restaurantId: "00000000-0000-4000-8000-000000000000",
                tableId: null,
              },
              log,
            )
          : await registry.reject(
              call,
              {
                sessionId: "external-cinema-ask",
                restaurantId: "00000000-0000-4000-8000-000000000000",
                tableId: null,
              },
              log,
              "too_many_tool_calls",
            );
      results.push({ toolCallId: call.id, content: run.content });
    }

    toolRounds.push({
      assistantContent: result.content,
      toolCalls: calls,
      results,
    });
  }

  if (!answer) {
    answer = "我查过场次了，请换个问法再试一次。";
  }

  return { answer, rejected_tools: rejectedTools };
}

export async function handleCinemaAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cinemaId = requireCinemaId(context);
  if (!cinemaId) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const question = String(args.question ?? "");
  if (question.length > 200) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const result = await runCinemaAsk({
    db: context.db,
    chatModel: context.chatModel,
    cinemaId,
    question,
    now: context.now,
  });

  return {
    status: 200,
    body: {
      answer: result.answer,
      rejected_tools: result.rejected_tools,
    },
  };
}

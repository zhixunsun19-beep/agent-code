/**
 * C25a：顾客逛影院（personal 3002）的只读查询。
 *
 * 只读，不接受任何价格字段，不产生订单。
 * 计价、座位数、停售判定全部复用现有模块，不复制逻辑：
 * - 计价：cinema-pricing.ts（parsePricingConfig / pricesByTicketType）
 * - 座位：cinema-seats.ts（buildSeatMap 的 available_count）
 * - 场次时长：cinema-schedule.ts（computeShowEndsAt）
 * - 停售：cinema-seat-rules.ts（isStopSale）
 *
 * 与 cinema-skills.ts 的 handleListShowtimes 的区别：那里把「已开场 / 已停售 /
 * is_on_sale=false」的场次**直接过滤掉**（给聊天模型用，只列能买的）；
 * 顾客页面要**照实返回并标记 sale_state**，让页面置灰、点不动。
 */

import { cinemas, films, halls, showtimes, type Db } from "@agent-code/db";
import { and, eq, gte, lt } from "drizzle-orm";

import { beijingDayUtcRange, parseYmd } from "./beijing-time";
import { parsePricingConfig, pricesByTicketType } from "./cinema-pricing";
import { computeShowEndsAt, DEFAULT_TRAILER_MINUTES } from "./cinema-schedule";
import { isStopSale } from "./cinema-seat-rules";
import { countAvailableSeats } from "./cinema-seats";

/**
 * 场次售卖状态：
 * - on_sale  可选可锁座
 * - started  已开场
 * - stopped  已过停售时间，或场次本身 is_on_sale=false（后台停售）
 */
export type ShowtimeSaleState = "on_sale" | "started" | "stopped";

export type ShowtimeSaleStateResult = {
  sale_state: ShowtimeSaleState;
  /** 中文原因，页面直接显示；on_sale 时为 null */
  sale_reason: string | null;
};

export type ShowtimePricingResult = {
  from_price_cents: number;
  prices_by_ticket_type: Record<string, number>;
};

/**
 * 售卖状态由服务器判定（C25a / C25d 共用）。
 *
 * `now` 可注入，测试不依赖真实时钟。
 */
export function resolveShowtimeSaleState(
  input: {
    startsAt: Date;
    isOnSale: boolean;
    stopSaleMinutesBefore: number | null;
    now: Date;
  },
): ShowtimeSaleStateResult {
  const minutes = input.stopSaleMinutesBefore ?? 15;

  if (!input.isOnSale) {
    return { sale_state: "stopped", sale_reason: "这场已停售" };
  }
  if (input.startsAt.getTime() <= input.now.getTime()) {
    return { sale_state: "started", sale_reason: "本场已开场" };
  }
  if (isStopSale(input.startsAt, input.now, minutes)) {
    return { sale_state: "stopped", sale_reason: `开场前 ${minutes} 分钟已停售` };
  }
  return { sale_state: "on_sale", sale_reason: null };
}

/** 影院名片：名字、地址、头图 */
export async function getCinemaCard(
  db: Db,
  cinemaId: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [row] = await db
    .select({
      id: cinemas.id,
      name: cinemas.name,
      address: cinemas.address,
      description: cinemas.description,
      coverImage: cinemas.coverImage,
      isOpen: cinemas.isOpen,
    })
    .from(cinemas)
    .where(eq(cinemas.id, cinemaId))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  return {
    status: 200,
    body: {
      id: row.id,
      name: row.name,
      address: row.address,
      description: row.description,
      cover_image: row.coverImage,
      is_open: row.isOpen,
    },
  };
}

/**
 * 某影院的「上映影片 + 当天场次」。
 *
 * 已开场 / 已停售 / is_on_sale=false 的场次**照实返回**，只把 sale_state 标成
 * started / stopped，由页面置灰。起价 = 该场次三种票种里的最低价（服务器算）。
 */
export async function listCinemaFilmsWithShowtimes(
  db: Db,
  input: { cinemaId: string; date: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const date = input.date;
  if (!parseYmd(date)) {
    return { status: 400, body: { error: "invalid_date" } };
  }

  const now = input.now ?? new Date();

  const [cinema] = await db
    .select({
      id: cinemas.id,
      pricingConfig: cinemas.pricingConfig,
      stopSaleMinutesBefore: cinemas.stopSaleMinutesBefore,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(cinemas)
    .where(eq(cinemas.id, input.cinemaId))
    .limit(1);

  if (!cinema) {
    return { status: 404, body: { error: "cinema_not_found" } };
  }

  const { start, end } = beijingDayUtcRange(date);

  // 当天该影院的所有场次（含已开场/已停售），按影片+开场时间排
  const rows = await db
    .select({
      showtimeId: showtimes.id,
      filmId: films.id,
      filmTitle: films.title,
      durationMinutes: films.durationMinutes,
      ratingNote: films.ratingNote,
      genreTags: films.genreTags,
      posterImage: films.posterImage,
      hallId: halls.id,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      priceCents: showtimes.priceCents,
      isOnSale: showtimes.isOnSale,
      language: showtimes.language,
      format: showtimes.format,
    })
    .from(showtimes)
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(
      and(
        eq(halls.cinemaId, input.cinemaId),
        eq(films.isShowing, true),
        gte(showtimes.startsAt, start),
        lt(showtimes.startsAt, end),
      ),
    )
    .orderBy(showtimes.startsAt);

  const pricing = parsePricingConfig(cinema.pricingConfig);
  const filmMap = new Map<
    string,
    {
      id: string;
      title: string;
      duration_minutes: number;
      rating_note: string;
      genre_tags: string[];
      poster_image: string | null;
      showtimes: Array<Record<string, unknown>>;
    }
  >();

  for (const row of rows) {
    const sale = resolveShowtimeSaleState({
      startsAt: row.startsAt,
      isOnSale: row.isOnSale,
      stopSaleMinutesBefore: cinema.stopSaleMinutesBefore,
      now,
    });

    const prices = pricesByTicketType(row.priceCents, row.startsAt, pricing);
    const fromPriceCents = Math.min(...Object.values(prices));

    // 剩余座位只在还能买的时候算（置灰的场次前端不给选，算了也是白算）
    const seatsLeft =
      sale.sale_state === "on_sale"
        ? ((await countAvailableSeats(db, row.showtimeId, now)) ?? 0)
        : null;

    let entry = filmMap.get(row.filmId);
    if (!entry) {
      entry = {
        id: row.filmId,
        title: row.filmTitle,
        duration_minutes: row.durationMinutes,
        rating_note: row.ratingNote,
        genre_tags: row.genreTags ?? [],
        poster_image: row.posterImage,
        showtimes: [],
      };
      filmMap.set(row.filmId, entry);
    }

    entry.showtimes.push({
      id: row.showtimeId,
      hall_id: row.hallId,
      hall_name: row.hallName,
      starts_at: row.startsAt.toISOString(),
      ends_at: computeShowEndsAt(
        row.startsAt,
        row.durationMinutes,
        cinema.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
      ).toISOString(),
      language: row.language,
      format: row.format,
      /** 服务器算的最低价（分）；页面只负责显示成元 */
      from_price_cents: fromPriceCents,
      prices_by_ticket_type: prices,
      /** 总座 − 不可售 − 已售 − 锁着；不可买时为 null */
      seats_left: seatsLeft,
      sale_state: sale.sale_state,
      sale_reason: sale.sale_reason,
    });
  }

  return {
    status: 200,
    body: {
      date,
      timezone: "UTC+8",
      cinema_id: input.cinemaId,
      films: [...filmMap.values()],
    },
  };
}

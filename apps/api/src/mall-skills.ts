/**
 * 商场导览对外能力（只读发现）+ ask。
 * 不替商家订位 / 锁座 / 下单；商家 id = 门店 Agent id。
 */

import type { ChatModel, ToolCall, ToolResult, ToolRound } from "@agent-code/agent-core";
import {
  createToolRegistry,
  type ToolCallLogger,
  type ToolRegistry,
} from "@agent-code/agent-tools";
import { agents, cinemas, genericMerchants, malls, restaurants, type Db } from "@agent-code/db";
import { and, eq, inArray } from "drizzle-orm";

import type { ExternalSkillContext } from "./external-skills";
import { walkingMinutesBetween } from "./mall-walking";
import { isMerchantOpenAt, parseIsoInstant } from "./opening-at";

const MAX_TOOL_ROUNDS = 3;
const MAX_TOOL_CALLS_PER_ROUND = 5;

const MALL_ASK_SYSTEM = `你是商场导览助手（演示用）。只能用只读工具回答：搜商家、查商家、步行时间、商场信息。
不要订位、不要锁座、不要出票、不要下单、不要改价。
若顾客要订位或买票，请引导他们去对应商家的 Agent，并给出 card_url。
回答用简洁中文，并提醒这是演示数据。`;

type MerchantType = "restaurant" | "cinema" | "generic";

type DiscoverableMerchant = {
  id: string;
  name: string;
  type: MerchantType;
  floor: number | null;
  unit_number: string | null;
  tags: string[];
  description: string;
  address: string;
  opening_hours: Record<string, string> | null;
  is_open: boolean;
  card_url: string;
  /** C27b：薄模板外链；餐厅/影院为 null */
  external_url: string | null;
  /** C26a：头像品类 / 图标（不带 Logo 大图，免得塞满模型上下文） */
  category: string;
  avatar_icon: string | null;
};

function requireMallId(context: ExternalSkillContext): string | null {
  return context.mallId;
}

function cardUrl(apiBaseUrl: string, agentId: string): string {
  const base = apiBaseUrl.replace(/\/$/, "");
  return `${base}/api/agents/${agentId}/card`;
}

function matchesKeyword(
  keyword: string,
  row: { name: string; tags: string[]; description: string },
): boolean {
  const needle = keyword.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  if (row.name.toLowerCase().includes(needle)) {
    return true;
  }
  if (row.description.toLowerCase().includes(needle)) {
    return true;
  }
  return row.tags.some((tag) => tag.toLowerCase().includes(needle));
}

function matchesTags(wanted: string[], merchantTags: string[]): boolean {
  if (wanted.length === 0) {
    return true;
  }
  const set = new Set(merchantTags.map((t) => t.toLowerCase()));
  return wanted.some((tag) => set.has(tag.toLowerCase()));
}

async function loadEnabledMall(
  db: Db,
  mallId: string,
): Promise<{
  id: string;
  name: string;
  address: string;
  openingHours: Record<string, string> | null;
  description: string;
  isEnabled: boolean;
  walkingConfig: { same_floor_minutes: number; per_floor_minutes: number };
} | null> {
  const [row] = await db
    .select({
      id: malls.id,
      name: malls.name,
      address: malls.address,
      openingHours: malls.openingHours,
      description: malls.description,
      isEnabled: malls.isEnabled,
      walkingConfig: malls.walkingConfig,
    })
    .from(malls)
    .where(eq(malls.id, mallId))
    .limit(1);

  if (!row || !row.isEnabled) {
    return null;
  }
  return row;
}

async function listDiscoverableMerchants(
  db: Db,
  mallId: string,
  apiBaseUrl: string,
  at: Date,
): Promise<DiscoverableMerchant[]> {
  const rows = await db
    .select({
      id: agents.id,
      businessType: agents.businessType,
      floor: agents.floor,
      unitNumber: agents.unitNumber,
      tags: agents.tags,
      category: agents.category,
      avatarIcon: agents.avatarIcon,
      restaurantName: restaurants.name,
      restaurantAddress: restaurants.address,
      restaurantDescription: restaurants.description,
      restaurantOpeningHours: restaurants.openingHours,
      restaurantIsOpen: restaurants.isOpen,
      cinemaName: cinemas.name,
      cinemaAddress: cinemas.address,
      cinemaDescription: cinemas.description,
      cinemaOpeningHours: cinemas.openingHours,
      cinemaIsOpen: cinemas.isOpen,
      genericName: genericMerchants.name,
      genericAddress: genericMerchants.address,
      genericDescription: genericMerchants.description,
      genericOpeningHours: genericMerchants.openingHours,
      genericIsOpen: genericMerchants.isOpen,
      genericExternalUrl: genericMerchants.externalUrl,
    })
    .from(agents)
    .leftJoin(restaurants, eq(restaurants.id, agents.restaurantId))
    .leftJoin(cinemas, eq(cinemas.id, agents.cinemaId))
    .leftJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .where(
      and(
        eq(agents.mallId, mallId),
        eq(agents.kind, "venue"),
        eq(agents.status, "active"),
        eq(agents.discoverableInMall, true),
        inArray(agents.businessType, ["restaurant", "cinema", "generic"]),
      ),
    );

  const list: DiscoverableMerchant[] = [];
  for (const row of rows) {
    if (row.businessType === "restaurant" && row.restaurantName) {
      list.push({
        id: row.id,
        name: row.restaurantName,
        type: "restaurant",
        floor: row.floor,
        unit_number: row.unitNumber,
        tags: row.tags ?? [],
        description: row.restaurantDescription ?? "",
        address: row.restaurantAddress ?? "",
        opening_hours: row.restaurantOpeningHours,
        is_open: isMerchantOpenAt({
          isOpen: row.restaurantIsOpen ?? false,
          openingHours: row.restaurantOpeningHours,
          at,
        }),
        card_url: cardUrl(apiBaseUrl, row.id),
        external_url: null,
        category: row.category,
        avatar_icon: row.avatarIcon,
      });
      continue;
    }
    if (row.businessType === "cinema" && row.cinemaName) {
      list.push({
        id: row.id,
        name: row.cinemaName,
        type: "cinema",
        floor: row.floor,
        unit_number: row.unitNumber,
        tags: row.tags ?? [],
        description: row.cinemaDescription ?? "",
        address: row.cinemaAddress ?? "",
        opening_hours: row.cinemaOpeningHours,
        is_open: isMerchantOpenAt({
          isOpen: row.cinemaIsOpen ?? false,
          openingHours: row.cinemaOpeningHours,
          at,
        }),
        card_url: cardUrl(apiBaseUrl, row.id),
        external_url: null,
        category: row.category,
        avatar_icon: row.avatarIcon,
      });
      continue;
    }
    if (row.businessType === "generic" && row.genericName) {
      list.push({
        id: row.id,
        name: row.genericName,
        type: "generic",
        floor: row.floor,
        unit_number: row.unitNumber,
        tags: row.tags ?? [],
        description: row.genericDescription ?? "",
        address: row.genericAddress ?? "",
        opening_hours: row.genericOpeningHours,
        is_open: isMerchantOpenAt({
          isOpen: row.genericIsOpen ?? false,
          openingHours: row.genericOpeningHours,
          at,
        }),
        card_url: cardUrl(apiBaseUrl, row.id),
        external_url: row.genericExternalUrl,
        category: row.category,
        avatar_icon: row.avatarIcon,
      });
    }
  }
  return list;
}

async function findDiscoverableMerchant(
  db: Db,
  mallId: string,
  merchantId: string,
  apiBaseUrl: string,
  at: Date,
): Promise<DiscoverableMerchant | null> {
  const all = await listDiscoverableMerchants(db, mallId, apiBaseUrl, at);
  return all.find((m) => m.id === merchantId) ?? null;
}

export async function handleSearchMerchants(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const mallId = requireMallId(context);
  if (!mallId) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const mall = await loadEnabledMall(context.db, mallId);
  if (!mall) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  let at = context.now ?? new Date();
  if (typeof args.at === "string") {
    const parsed = parseIsoInstant(args.at);
    if (!parsed) {
      return { status: 400, body: { error: "invalid_arguments" } };
    }
    at = parsed;
  }

  const typeFilter =
    args.type === "restaurant" || args.type === "cinema" || args.type === "generic"
      ? args.type
      : undefined;
  const keyword = typeof args.keyword === "string" ? args.keyword : undefined;
  const tags = Array.isArray(args.tags)
    ? args.tags.map((t) => String(t)).filter((t) => t.length > 0)
    : [];
  // party_size：仅作提示，不参与过滤

  let merchants = await listDiscoverableMerchants(
    context.db,
    mallId,
    context.apiBaseUrl,
    at,
  );

  if (typeFilter) {
    merchants = merchants.filter((m) => m.type === typeFilter);
  }
  if (keyword) {
    merchants = merchants.filter((m) => matchesKeyword(keyword, m));
  }
  if (tags.length > 0) {
    merchants = merchants.filter((m) => matchesTags(tags, m.tags));
  }

  return {
    status: 200,
    body: {
      merchants,
      at: at.toISOString(),
      timezone: "UTC+8",
    },
  };
}

export async function handleGetMerchant(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const mallId = requireMallId(context);
  if (!mallId) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const mall = await loadEnabledMall(context.db, mallId);
  if (!mall) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const merchantId = String(args.merchant_id ?? "");
  if (!merchantId) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const at = context.now ?? new Date();
  const merchant = await findDiscoverableMerchant(
    context.db,
    mallId,
    merchantId,
    context.apiBaseUrl,
    at,
  );
  if (!merchant) {
    return { status: 404, body: { error: "merchant_not_found" } };
  }

  return { status: 200, body: merchant };
}

export async function handleWalkingMinutes(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const mallId = requireMallId(context);
  if (!mallId) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const mall = await loadEnabledMall(context.db, mallId);
  if (!mall) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const fromId = String(args.from_merchant_id ?? "");
  const toId = String(args.to_merchant_id ?? "");
  if (!fromId || !toId) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const at = context.now ?? new Date();
  const from = await findDiscoverableMerchant(
    context.db,
    mallId,
    fromId,
    context.apiBaseUrl,
    at,
  );
  const to = await findDiscoverableMerchant(
    context.db,
    mallId,
    toId,
    context.apiBaseUrl,
    at,
  );
  if (!from || !to) {
    return { status: 404, body: { error: "merchant_not_found" } };
  }

  const fromFloor = from.floor ?? 0;
  const toFloor = to.floor ?? 0;
  const minutes = walkingMinutesBetween(fromFloor, toFloor, mall.walkingConfig, {
    sameMerchant: from.id === to.id,
  });

  return {
    status: 200,
    body: {
      from_merchant_id: from.id,
      to_merchant_id: to.id,
      minutes,
      from_floor: from.floor,
      to_floor: to.floor,
    },
  };
}

export async function handleGetMallInfo(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const mallId = requireMallId(context);
  if (!mallId) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const mall = await loadEnabledMall(context.db, mallId);
  if (!mall) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const merchants = await listDiscoverableMerchants(
    context.db,
    mallId,
    context.apiBaseUrl,
    context.now ?? new Date(),
  );

  const counts = new Map<number, number>();
  for (const m of merchants) {
    if (m.floor === null || m.floor === undefined) {
      continue;
    }
    counts.set(m.floor, (counts.get(m.floor) ?? 0) + 1);
  }

  const floors = [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([floor, merchant_count]) => ({ floor, merchant_count }));

  return {
    status: 200,
    body: {
      name: mall.name,
      address: mall.address,
      opening_hours: mall.openingHours,
      description: mall.description,
      is_enabled: mall.isEnabled,
      floors,
    },
  };
}

export function createMallReadonlyToolRegistry(
  db: Db,
  mallId: string,
  apiBaseUrl: string,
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
      businessType: "mall",
      restaurantId: null,
      cinemaId: null,
      mallId,
      genericMerchantId: null,
      clientId: "",
      chatModel: null as unknown as ChatModel,
      webBaseUrl: "",
      apiBaseUrl,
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
      name: "search_merchants",
      description: "在本商场内搜索可发现商家；可选 type/tags/keyword/at。",
      inputSchema: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["restaurant", "cinema", "generic"] },
          tags: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 40 },
            maxItems: 10,
          },
          keyword: { type: "string", minLength: 1, maxLength: 80 },
          at: { type: "string", minLength: 1 },
          party_size: { type: "integer", minimum: 1, maximum: 20 },
        },
        additionalProperties: false,
      },
      execute: async (args) => runHandler(handleSearchMerchants, args),
    },
    {
      name: "get_merchant",
      description: "按商家门店 Agent id 查详情。",
      inputSchema: {
        type: "object",
        required: ["merchant_id"],
        properties: {
          merchant_id: { type: "string", minLength: 1, maxLength: 64 },
        },
        additionalProperties: false,
      },
      execute: async (args) => runHandler(handleGetMerchant, args),
    },
    {
      name: "walking_minutes",
      description: "估算两家可发现商家之间的步行分钟数。",
      inputSchema: {
        type: "object",
        required: ["from_merchant_id", "to_merchant_id"],
        properties: {
          from_merchant_id: { type: "string", minLength: 1, maxLength: 64 },
          to_merchant_id: { type: "string", minLength: 1, maxLength: 64 },
        },
        additionalProperties: false,
      },
      execute: async (args) => runHandler(handleWalkingMinutes, args),
    },
    {
      name: "get_mall_info",
      description: "查询商场基本信息与各楼层商家数量。",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => runHandler(handleGetMallInfo, {}),
    },
  ]);
}

export async function runMallAsk(options: {
  db: Db;
  chatModel: ChatModel;
  mallId: string;
  apiBaseUrl: string;
  question: string;
  now?: Date;
}): Promise<{
  answer: string;
  rejected_tools: Array<{ name: string; status: string; errorCode: string | null }>;
}> {
  const { db, chatModel, mallId, apiBaseUrl, question } = options;
  const registry = createMallReadonlyToolRegistry(db, mallId, apiBaseUrl, options.now);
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
      system: MALL_ASK_SYSTEM,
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
                sessionId: "external-mall-ask",
                restaurantId: "00000000-0000-4000-8000-000000000000",
                tableId: null,
              },
              log,
            )
          : await registry.reject(
              call,
              {
                sessionId: "external-mall-ask",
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
    answer = "我查过商场商家了，请换个问法再试一次。";
  }

  return { answer, rejected_tools: rejectedTools };
}

export async function handleMallAsk(
  args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const mallId = requireMallId(context);
  if (!mallId) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const mall = await loadEnabledMall(context.db, mallId);
  if (!mall) {
    return { status: 404, body: { error: "mall_not_found" } };
  }

  const question = String(args.question ?? "");
  if (question.length > 200) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  const result = await runMallAsk({
    db: context.db,
    chatModel: context.chatModel,
    mallId,
    apiBaseUrl: context.apiBaseUrl,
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

import { messages, toolCalls, type Db } from "@agent-code/db";
import { and, desc, eq, inArray } from "drizzle-orm";

import { loadPricedItems } from "./recommend";
import { isSoldOutToday, loadDailyStock, stockBusinessDate } from "./menu-stock";

/** loadKnownFacts 只用到这两个字段，避免和 conversation.ts 循环引用 */
type KnownFactsContext = {
  sessionId: string;
  restaurantId: string;
};

export const VERIFIED_ROW_LIMIT = 20;
export const VERIFIED_ITEM_LIMIT = 30;

export const VERIFIED_TOOL_NAMES = [
  "get_menu",
  "get_menu_item",
  "recommend_items",
  "get_draft_order",
  "create_draft_order",
  "update_draft_order",
] as const;

export type VerifiedToolName = (typeof VERIFIED_TOOL_NAMES)[number];

export type VerifiedItem = {
  itemId: string;
  name: string;
  unitPriceCents: number;
};

export type KnownFacts = {
  partySize: number | null;
  verifiedItems: VerifiedItem[];
  /** 本会话未提交的已确认单；无则 null（submitted 走 submittedOrders） */
  confirmedOrder: ConfirmedOrderFact | null;
  /** 本桌已交厨房的订单摘要（可多张） */
  submittedOrders: SubmittedOrderFact[];
};

export type SubmittedOrderFact = {
  orderId: string;
  totalCents: number;
  submittedAt?: string;
};

export type ConfirmedOrderFact = {
  orderId: string;
  /** confirmed=窗内可改；submitted 仅兼容旧调用方，新逻辑不再写入 */
  status: "confirmed" | "submitted";
  withinEditWindow: boolean;
  remainingSeconds: number;
};

/** 出现了人数说法，但不在 1–20 */
export const PARTY_SIZE_OUT_OF_RANGE = "out_of_range" as const;

export type PartySizeExtraction = number | typeof PARTY_SIZE_OUT_OF_RANGE | null;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CN_DIGIT: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_DIGIT_CLASS = "一二两三四五六七八九";

/** 解析 1–99 的中文数字（含 十 / 十X / X十 / X十Y） */
function parseChineseNumber(raw: string): number | null {
  if (raw === "十") {
    return 10;
  }

  const tenX = raw.match(new RegExp(`^十([${CN_DIGIT_CLASS}])$`));

  if (tenX?.[1]) {
    return 10 + (CN_DIGIT[tenX[1]] ?? 0);
  }

  const xTenY = raw.match(new RegExp(`^([${CN_DIGIT_CLASS}])十([${CN_DIGIT_CLASS}])?$`));

  if (xTenY?.[1]) {
    const tens = (CN_DIGIT[xTenY[1]] ?? 0) * 10;
    const ones = xTenY[2] ? (CN_DIGIT[xTenY[2]] ?? 0) : 0;
    return tens + ones;
  }

  if (raw.length === 1 && CN_DIGIT[raw] !== undefined) {
    return CN_DIGIT[raw] ?? null;
  }

  return null;
}

type PartyMatch = { index: number; value: number; outOfRange: boolean };

/**
 * 从一句顾客话里认人数。同一句里多次出现时取最后一次；
 * 出现了人数说法但不在 1–20 → `PARTY_SIZE_OUT_OF_RANGE`（不往更早的回退）。
 */
export function extractPartySize(text: string): PartySizeExtraction {
  const matches: PartyMatch[] = [];

  // 「俩 / 我们俩 / 咱俩 / 俩人」→ 2；「仨」→ 3
  for (const match of text.matchAll(/我们俩|咱俩|俩人|俩|仨/g)) {
    const value = match[0] === "仨" ? 3 : 2;
    matches.push({ index: match.index ?? 0, value, outOfRange: false });
  }

  const numberToken = `(\\d{1,2}|十[${CN_DIGIT_CLASS}]?|[${CN_DIGIT_CLASS}]十[${CN_DIGIT_CLASS}]?|[${CN_DIGIT_CLASS}])`;
  const pattern = new RegExp(`${numberToken}\\s*(位|个人|人)`, "g");

  for (const match of text.matchAll(pattern)) {
    const raw = match[1] ?? "";
    const unit = match[2] ?? "";
    const start = match.index ?? 0;
    const end = start + match[0].length;

    // 「两三个人」「三四位」：两个数字连写
    if (start >= 1) {
      const prev = text[start - 1] ?? "";

      if (CN_DIGIT[prev] !== undefined || /\d/.test(prev)) {
        continue;
      }
    }

    // 「2人份」：人后面紧跟「份」
    if (unit === "人" && text[end] === "份") {
      continue;
    }

    // 「每人」「一人一份」：人后面紧跟数字或中文数字
    if (unit === "人") {
      const next = text[end] ?? "";

      if (CN_DIGIT[next] !== undefined || /\d/.test(next)) {
        continue;
      }
    }

    // 「叫一位服务员 / 一位师傅」
    if (unit === "位" && /^(?:服务员|师傅)/.test(text.slice(end))) {
      continue;
    }

    let value: number | null = null;

    if (/^\d{1,2}$/.test(raw)) {
      value = Number(raw);
    } else {
      value = parseChineseNumber(raw);
    }

    if (value === null) {
      continue;
    }

    matches.push({
      index: start,
      value,
      outOfRange: value < 1 || value > 20,
    });
  }

  if (matches.length === 0) {
    return null;
  }

  matches.sort((a, b) => a.index - b.index);
  const last = matches[matches.length - 1];

  if (!last) {
    return null;
  }

  if (last.outOfRange) {
    return PARTY_SIZE_OUT_OF_RANGE;
  }

  return last.value;
}

/** `userTexts` 从新到旧。碰到超范围说法就停并返回 null。 */
export function latestPartySize(userTexts: string[]): number | null {
  for (const text of userTexts) {
    const result = extractPartySize(text);

    if (result === PARTY_SIZE_OUT_OF_RANGE) {
      return null;
    }

    if (result !== null) {
      return result;
    }
  }

  return null;
}

/** 助手是不是在问人数 */
export function asksPartySize(content: string): boolean {
  return /(?:几|多少)\s*(?:位|个人|人|口人)|人数/.test(content);
}

export type DraftIntent = "cancel_order" | "remove_item" | null;

const CANCEL_WORDS = [
  "全都不要了",
  "都不要了",
  "全不要了",
  "不想要了",
  "不想点了",
  "不要了",
  "不点了",
  "不吃了",
  "取消",
  "撤销",
  "算了",
] as const;

const CLAUSE_SPLIT = /[，,。！!？?、；;\s]+/;

const LEADING_FILLER = /^(?:那就|那|好吧|还是|嗯|我们|我)/;
/** 语气词；「了」单独处理，避免把「不要了」「不点了」剥坏 */
const TRAILING_PARTICLE = /[吧啊呀哈]+$/;

const WHOLE_ORDER_PATTERN =
  /(?:取消|撤销)(?:订单|草稿|这单|整单|整个订单|这个订单)|(?:订单|草稿|这单|整单)(?:不要了|取消|撤销)|整单取消|全部取消/;

function normalizeClause(clause: string): string {
  let text = clause.trim();
  text = text.replace(LEADING_FILLER, "");
  text = text.replace(TRAILING_PARTICLE, "");
  return text.trim();
}

function clauseFromCancelWords(clause: string): { ok: boolean; hasNonSuanle: boolean } {
  let rest = clause;
  let hasNonSuanle = false;

  while (rest.length > 0) {
    const word = CANCEL_WORDS.find((item) => rest.startsWith(item));

    if (!word) {
      return { ok: false, hasNonSuanle };
    }

    if (word !== "算了") {
      hasNonSuanle = true;
    }

    rest = rest.slice(word.length);
  }

  return { ok: true, hasNonSuanle };
}

/** 整单词表匹配；必要时再剥尾部「了」（「取消了」→「取消」） */
function clauseIsCancelWords(clause: string): { ok: boolean; hasNonSuanle: boolean } {
  const direct = clauseFromCancelWords(clause);

  if (direct.ok) {
    return direct;
  }

  if (clause.endsWith("了")) {
    return clauseFromCancelWords(clause.slice(0, -1));
  }

  return { ok: false, hasNonSuanle: false };
}

const REMOVE_FORBIDDEN_X = new Set(["我", "我们", "订单", "草稿", "这单", "都", "全"]);

/**
 * 只看本轮顾客这一句：取消整单 / 去掉一道菜 / 都不是。
 */
export function detectDraftIntent(content: string): DraftIntent {
  const clauses = content
    .split(CLAUSE_SPLIT)
    .map(normalizeClause)
    .filter((clause) => clause.length > 0);

  if (clauses.length > 0) {
    let allCancel = true;
    let hasNonSuanle = false;

    for (const clause of clauses) {
      const parsed = clauseIsCancelWords(clause);

      if (!parsed.ok) {
        allCancel = false;
        break;
      }

      if (parsed.hasNonSuanle) {
        hasNonSuanle = true;
      }
    }

    if (allCancel && hasNonSuanle) {
      return "cancel_order";
    }
  }

  if (WHOLE_ORDER_PATTERN.test(content)) {
    return "cancel_order";
  }

  for (const clause of clauses) {
    const suffix = clause.match(/^(.+?)(?:不要了|不点了|去掉|删掉|拿掉)$/);
    const prefix = clause.match(/^(?:去掉|删掉|拿掉|取消)(.+)$/);
    const target = (suffix?.[1] ?? prefix?.[1] ?? "").trim();

    if (!target || REMOVE_FORBIDDEN_X.has(target)) {
      continue;
    }

    return "remove_item";
  }

  return null;
}

type ToolOutputRow = {
  toolName: string;
  output: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readItem(
  idRaw: unknown,
  nameRaw: unknown,
  priceRaw: unknown,
): VerifiedItem | null {
  if (typeof idRaw !== "string" || !UUID_PATTERN.test(idRaw)) {
    return null;
  }

  if (typeof nameRaw !== "string") {
    return null;
  }

  const name = nameRaw.trim();

  if (name.length === 0) {
    return null;
  }

  if (typeof priceRaw !== "number" || !Number.isInteger(priceRaw) || priceRaw < 0) {
    return null;
  }

  return {
    itemId: idRaw.toLowerCase(),
    name: name.length > 40 ? name.slice(0, 40) : name,
    unitPriceCents: priceRaw,
  };
}

/**
 * 从工具 output 里整理已核实的菜。不信形状；同一 id 以更新的那次为准；最多 30 道。
 */
export function collectVerifiedItems(rows: ToolOutputRow[]): VerifiedItem[] {
  const seen = new Set<string>();
  const items: VerifiedItem[] = [];

  for (const row of rows) {
    if (!VERIFIED_TOOL_NAMES.includes(row.toolName as VerifiedToolName)) {
      continue;
    }

    if (row.output === null || row.output === undefined || typeof row.output === "string") {
      continue;
    }

    const output = asRecord(row.output);

    if (!output) {
      continue;
    }

    const found: VerifiedItem[] = [];

    if (row.toolName === "get_menu") {
      for (const category of asArray(output.categories)) {
        const section = asRecord(category);

        if (!section) {
          continue;
        }

        for (const rawItem of asArray(section.items)) {
          const item = asRecord(rawItem);

          if (!item) {
            continue;
          }

          const parsed = readItem(item.id, item.name, item.priceCents);

          if (parsed) {
            found.push(parsed);
          }
        }
      }
    } else if (row.toolName === "get_menu_item") {
      const parsed = readItem(output.id, output.name, output.priceCents);

      if (parsed) {
        found.push(parsed);
      }
    } else {
      for (const rawItem of asArray(output.items)) {
        const item = asRecord(rawItem);

        if (!item) {
          continue;
        }

        const parsed = readItem(item.item_id, item.name, item.unit_price_cents);

        if (parsed) {
          found.push(parsed);
        }
      }
    }

    for (const item of found) {
      if (seen.has(item.itemId)) {
        continue;
      }

      seen.add(item.itemId);
      items.push(item);

      if (items.length >= VERIFIED_ITEM_LIMIT) {
        return items;
      }
    }
  }

  return items;
}

function sanitizeDishName(name: string): string {
  return name.replace(/[\n\r｜]/g, " ");
}

function formatYuanForFacts(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

/** 拼进系统提示的两段已知信息（可能为空串） */
export function renderKnownFacts(known: KnownFacts): {
  partyBlock: string;
  dishesBlock: string;
} {
  const partyLines: string[] = [];

  if (known.submittedOrders.length > 0) {
    partyLines.push("【本桌已交订单】");
    for (const order of known.submittedOrders) {
      const tail = order.orderId.slice(-6);
      partyLines.push(
        `- 末 6 位 ${tail}，合计 ${formatYuanForFacts(order.totalCents)} 元（已提交给厨房）`,
      );
    }
    partyLines.push(
      "可以再点饮料等，另开新单（create_draft_order）；不要把新菜默默并进旧单；旧单不可 update/cancel。",
    );
  }

  if (known.confirmedOrder) {
    const tail = known.confirmedOrder.orderId.slice(-6);
    const orderLine =
      known.confirmedOrder.status === "submitted"
        ? `- 已提交给厨房：订单号末 6 位 ${tail}。旧单不可 update/cancel；要加菜请另开新单（create_draft_order）。`
        : known.confirmedOrder.withinEditWindow
          ? `- 已确认（还可改）：订单号末 6 位 ${tail}，仍在 3 分钟可修改窗内（大约还剩 ${known.confirmedOrder.remainingSeconds} 秒）。顾客要改单：先 get_draft_order，再 update_draft_order（整单替换）——**改完这单会退回草稿，要请顾客重新核对并再点一次『确认下单』**；要取消：先 cancel_draft_order 发起请求，再请顾客点『确认取消』按钮（工具成功也不代表已取消）。没改单之前，确认无误请顾客点『提交给厨房』。不要另推荐一套菜来替代这张已确认单，除非顾客明确要求改这张单。不要 create_draft_order；先提交给厨房或取消当前确认单后再另开新单。`
          : `- 已确认：订单号末 6 位 ${tail}。请顾客先点『提交给厨房』或取消，再另开新单。不要 create_draft_order。`;

    if (partyLines.length === 0) {
      partyLines.push("【本桌已知信息】");
    }
    partyLines.push(orderLine);
  } else if (known.partySize !== null) {
    if (partyLines.length === 0) {
      partyLines.push("【本桌已知信息】");
    }
    partyLines.push(
      `- 人数：${known.partySize} 位（顾客自己说的，以最近一次为准）。建草稿时直接传 party_size=${known.partySize}，不要再问人数；顾客改口时以最新说法为准。`,
    );
  } else if (partyLines.length > 0 && known.partySize !== null) {
    partyLines.push(
      `- 人数：${known.partySize} 位（顾客自己说的，以最近一次为准）。建草稿时直接传 party_size=${known.partySize}，不要再问人数；顾客改口时以最新说法为准。`,
    );
  }

  // 有已交单但没 confirmed、有人数时也带上人数
  if (
    known.submittedOrders.length > 0 &&
    !known.confirmedOrder &&
    known.partySize !== null &&
    !partyLines.some((line) => line.startsWith("- 人数："))
  ) {
    partyLines.push(
      `- 人数：${known.partySize} 位（顾客自己说的，以最近一次为准）。建草稿时直接传 party_size=${known.partySize}，不要再问人数；顾客改口时以最新说法为准。`,
    );
  }

  const partyBlock = partyLines.length > 0 ? partyLines.join("\n") : "";

  const dishesBlock =
    known.verifiedItems.length === 0
      ? ""
      : [
          "【本会话已核实的菜】（服务端从本会话之前的工具结果里整理，以下都是现在仍在售的菜；单价是当时查询的快照，建草稿、改单时服务端会按最新价格重算）",
          ...known.verifiedItems.map(
            (item) =>
              `- ${sanitizeDishName(item.name)}｜item_id=${item.itemId}｜查询时单价 ${item.unitPriceCents} 分`,
          ),
        ].join("\n");

  return { partyBlock, dishesBlock };
}

/**
 * 从本会话用户消息和成功的工具结果里整理已知人数、已核实的菜。
 * 只看以前几轮（在建 system / 调模型之前查）。
 */
export async function loadKnownFacts(
  db: Db,
  context: KnownFactsContext,
  currentContent: string,
): Promise<KnownFacts> {
  const recentUser = await db
    .select({ content: messages.content })
    .from(messages)
    .where(and(eq(messages.sessionId, context.sessionId), eq(messages.role, "user")))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(50);

  const partySize = latestPartySize([
    currentContent,
    ...recentUser.map((row) => row.content),
  ]);

  const rows = await db
    .select({
      toolName: toolCalls.toolName,
      output: toolCalls.output,
      createdAt: toolCalls.createdAt,
      id: toolCalls.id,
    })
    .from(toolCalls)
    .where(
      and(
        eq(toolCalls.sessionId, context.sessionId),
        eq(toolCalls.status, "ok"),
        inArray(toolCalls.toolName, [...VERIFIED_TOOL_NAMES]),
      ),
    )
    .orderBy(desc(toolCalls.createdAt), desc(toolCalls.id))
    .limit(VERIFIED_ROW_LIMIT);

  const candidates = collectVerifiedItems(
    rows
      .filter((row) => row.output !== null && row.output !== undefined)
      .map((row) => ({ toolName: row.toolName, output: row.output })),
  );

  if (candidates.length === 0) {
    return { partySize, verifiedItems: [], confirmedOrder: null, submittedOrders: [] };
  }

  const priced = await loadPricedItems(
    db,
    context.restaurantId,
    candidates.map((item) => item.itemId),
  );
  const available = new Set(priced.map((row) => row.id));

  // C23b：今天卖完的菜不算「已核实的菜」（不给模型它的 id，免得拿它去下单）
  const dailyStock = await loadDailyStock(
    db,
    context.restaurantId,
    [...available],
    stockBusinessDate(),
  );
  const verifiedItems = candidates.filter(
    (item) =>
      available.has(item.itemId) &&
      !isSoldOutToday(dailyStock.get(item.itemId.toLowerCase())),
  );

  return { partySize, verifiedItems, confirmedOrder: null, submittedOrders: [] };
}

import type { ToolContext, ToolOutcome } from "@agent-code/agent-tools";
import { orderItems, orders, sessions, tables, type Db } from "@agent-code/db";
import { and, asc, desc, eq, gte, inArray, ne } from "drizzle-orm";

import { isUniqueViolation } from "./admin";
import {
  formatYuan,
  loadPricedItems,
  type PricedItem,
  type RecommendItemArg,
} from "./recommend";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOTE_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/** 确认后可对话改/取消的时间窗（毫秒）。刚好满 180000ms 起算窗外。 */
export const EDIT_WINDOW_MS = 180_000;

/** `confirmedAt + EDIT_WINDOW_MS > now` 为窗内（开区间右端）。 */
export function isWithinEditWindow(confirmedAt: Date, now: Date): boolean {
  return confirmedAt.getTime() + EDIT_WINDOW_MS > now.getTime();
}

/** 窗内剩余秒数（向上取整）；窗外为 0。 */
export function remainingEditSeconds(confirmedAt: Date, now: Date): number {
  return Math.max(0, Math.ceil((confirmedAt.getTime() + EDIT_WINDOW_MS - now.getTime()) / 1000));
}

/**
 * `create_draft_order` 的参数规则。
 *
 * 和 recommend_items 一样：**只有这一份**，既发给模型看，也用来校验。
 * 每一层 `additionalProperties: false`，所以 `price` / `total` / `status` /
 * `confirmed` 之类不管叫什么名字都被拒掉。没有「直接建正式单」这条路。
 */
export const CREATE_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    party_size: { type: "integer", minimum: 1, maximum: 20, description: "用餐人数" },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 15,
      description: "要下的菜：菜品 id（来自 get_menu / recommend_items）和份数。不要传价格",
      items: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "菜品 id（来自 get_menu 的结果）",
          },
          quantity: { type: "integer", minimum: 1, maximum: 10, description: "份数" },
        },
        required: ["item_id", "quantity"],
        additionalProperties: false,
      },
    },
  },
  required: ["party_size", "items"],
  additionalProperties: false,
};

export const CREATE_DRAFT_ORDER_DESCRIPTION =
  "把顾客确认要吃的菜交给服务端生成**草稿订单**。只传 party_size 和菜品 id、份数，不要传任何价格、总价或 status。单价、小计、总价一律由服务端按数据库计算。通过时返回 order_id、status（一定是 draft）、每道菜的 name / unit_price_cents / quantity / subtotal_cents、total_cents，以及 bill_text——回给顾客时账目必须逐字照抄 bill_text，并请顾客点界面上的「确认下单」按钮。在顾客点确认之前，这不是正式订单。本会话已有已提交给厨房的单时仍可再建新草稿（例如饮料另算）。不通过时返回 error：invalid_arguments、item_not_found、draft_exists（本会话已有待确认的草稿，不会替换；要改请用 update_draft_order）、confirm_pending（本会话已有未提交的已确认单，请顾客先点『提交给厨房』或取消后再另开新单）。不要声称已经下单成功。";

export const GET_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

export const GET_DRAFT_ORDER_DESCRIPTION =
  "读取本会话当前可操作的订单：优先返回待确认草稿；没有草稿时，若已确认单仍在确认后 3 分钟可修改窗内，则返回正式单（status=confirmed，含 confirmed_at、remaining_seconds、editable）。通过时返回 items（item_id、name、quantity、unit_price_cents、subtotal_cents、note）、total_cents、status、editable。顾客要改单前先调用它拿到当前完整菜单。价格是当时快照，改单时服务端按最新价格重算。没有可操作的草稿/窗内确认单时返回 no_draft（已提交给厨房的旧单不可读改，可另开新草稿）。不需要任何参数。";

export const UPDATE_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    items: {
      type: "array",
      minItems: 1,
      maxItems: 15,
      description: "改完之后的完整菜单：菜品 id、份数和可选备注。不要传价格",
      items: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "菜品 id（来自 get_menu / get_draft_order 的结果）",
          },
          quantity: { type: "integer", minimum: 1, maximum: 10, description: "份数" },
          note: {
            type: "string",
            maxLength: 50,
            description: "这道菜的备注，最多 50 字，比如不要香菜、少辣",
          },
        },
        required: ["item_id", "quantity"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

export const UPDATE_DRAFT_ORDER_DESCRIPTION =
  "修改本会话当前可改的订单：优先改待确认草稿；没有草稿时，若已确认单仍在确认后 3 分钟可修改窗内，也可整单替换（status 仍为 confirmed）。items 交**改完之后的完整菜单**（没改的菜也要带上，原有备注也要带上）。每项只传 item_id、quantity（1–10）和可选的 note（最多 50 字）。不要传 order_id、价格、总价、人数或 status。服务端按当前菜单价格重新计算，返回新的订单和 bill_text——回给顾客时账目必须逐字照抄 bill_text。改草稿时请顾客重新核对后点「确认下单」；改窗内已确认单后无需再确认，可请顾客点「提交给厨房」。备注只是转给后厨的文字，不影响价格和任何规则。不通过时返回 error：invalid_arguments、item_not_found（整单不改）、no_draft、order_locked（已提交给厨房或已超过 3 分钟可修改时间，请顾客找服务员）。不要声称已经下单成功。";

export const CANCEL_DRAFT_ORDER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

export const CANCEL_DRAFT_ORDER_DESCRIPTION =
  "取消本会话当前可取消的订单（顾客明确说不要了、取消时才调用）：优先取消待确认草稿；没有草稿时，若已确认单仍在确认后 3 分钟可修改窗内，也可取消（status→cancelled）。取消后可以再用 create_draft_order 建新草稿。不需要任何参数。不通过时返回 error：no_draft、order_locked（已提交给厨房或已超过 3 分钟可修改时间，请顾客找服务员）。";

export type DraftOrderArgs = {
  party_size: number;
  items: RecommendItemArg[];
};

export type UpdateDraftOrderArgs = {
  items: Array<RecommendItemArg & { note?: string }>;
};

export type OrderLineView = {
  item_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  note?: string;
};

export type OrderView = {
  id: string;
  status: "draft" | "confirmed" | "cancelled" | KitchenOrderStatus;
  party_size: number;
  items: OrderLineView[];
  total_cents: number;
  bill_text: string;
  confirmed_at?: string;
  submitted_at?: string;
  remaining_seconds?: number;
};

/** C15b：已交厨房后的进度（扩展同一 status，不用 kitchen_status 字段） */
export const KITCHEN_STATUSES = ["submitted", "preparing", "ready", "served"] as const;
export type KitchenOrderStatus = (typeof KITCHEN_STATUSES)[number];

export const KITCHEN_STATUS_LABEL_ZH: Record<KitchenOrderStatus, string> = {
  submitted: "已提交",
  preparing: "制作中",
  ready: "可取餐",
  served: "已完成",
};

export function isKitchenStatus(status: string): status is KitchenOrderStatus {
  return (KITCHEN_STATUSES as readonly string[]).includes(status);
}

/** 合法顺推：submitted→preparing→ready→served；其它为非法 */
export function nextKitchenStatus(
  current: KitchenOrderStatus,
): Exclude<KitchenOrderStatus, "submitted"> | null {
  if (current === "submitted") return "preparing";
  if (current === "preparing") return "ready";
  if (current === "ready") return "served";
  return null;
}

type PricedLine = { row: PricedItem; quantity: number; subtotalCents: number; note?: string | null };

type LineItemsResult =
  | { ok: true; priced: PricedLine[]; totalCents: number }
  | { ok: false; outcome: ToolOutcome };

/** 清洗菜品备注：去掉控制字符和不可见格式字符，再 trim；空串 / undefined → null */
export function normalizeNote(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }

  const cleaned = raw.replace(NOTE_CONTROL_CHARS, "").trim();
  return cleaned === "" ? null : cleaned;
}

/**
 * 渲染订单账单文字。没有备注时与 recommend.ts 的 renderBillText 逐字相同。
 */
export function renderOrderBillText(
  lines: Array<{ name: string; quantity: number; subtotalCents: number; note?: string | null }>,
  totalCents: number,
): string {
  const textLines = lines.map((line) => {
    const base = `${line.name} ${line.quantity} 份 ${formatYuan(line.subtotalCents)} 元`;
    return line.note ? `${base}（备注：${line.note}）` : base;
  });

  textLines.push(`合计：${formatYuan(totalCents)} 元`);
  return textLines.join("\n");
}

/**
 * 按模型给的 id/份数核算一行行价格。**纯函数、不连库**。
 *
 * 检查顺序固定：重复 id → 菜品存在 → 通过。金额全部是整数分。
 */
export function evaluateLineItems(items: RecommendItemArg[], rows: PricedItem[]): LineItemsResult {
  const firstSpelling = new Map<string, string>();
  const duplicateItemIds: string[] = [];

  for (const item of items) {
    const key = item.item_id.toLowerCase();
    const original = firstSpelling.get(key);

    if (original === undefined) {
      firstSpelling.set(key, item.item_id);
      continue;
    }

    if (!duplicateItemIds.includes(original)) {
      duplicateItemIds.push(original);
    }
  }

  if (duplicateItemIds.length > 0) {
    return { ok: false, outcome: { kind: "bad_args", details: { duplicate_item_ids: duplicateItemIds } } };
  }

  const byId = new Map<string, PricedItem>();

  for (const row of rows) {
    byId.set(row.id, row);
  }

  const missingItemIds: string[] = [];

  for (const item of items) {
    if (!byId.has(item.item_id.toLowerCase())) {
      missingItemIds.push(item.item_id);
    }
  }

  if (missingItemIds.length > 0) {
    return {
      ok: false,
      outcome: { kind: "not_found", errorCode: "item_not_found", details: { item_ids: missingItemIds } },
    };
  }

  const priced = items.map((item) => {
    const row = byId.get(item.item_id.toLowerCase());

    if (!row) {
      throw new Error("priced item missing");
    }

    return { row, quantity: item.quantity, subtotalCents: row.priceCents * item.quantity };
  });

  const totalCents = priced.reduce((sum, entry) => sum + entry.subtotalCents, 0);

  if (!Number.isSafeInteger(totalCents)) {
    throw new Error("total price overflow");
  }

  return { ok: true, priced, totalCents };
}

function toOrderView(
  order: {
    id: string;
    status: "draft" | "confirmed" | "cancelled" | KitchenOrderStatus;
    partySize: number;
    totalCents: number;
    confirmedAt?: Date | null;
    submittedAt?: Date | null;
  },
  lines: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
    subtotalCents: number;
    note?: string | null;
  }>,
  now?: Date,
): OrderView {
  const items = lines.map((line) => {
    const item: OrderLineView = {
      item_id: line.menuItemId,
      name: line.name,
      quantity: line.quantity,
      unit_price_cents: line.unitPriceCents,
      subtotal_cents: line.subtotalCents,
    };

    if (line.note) {
      item.note = line.note;
    }

    return item;
  });

  const view: OrderView = {
    id: order.id,
    status: order.status,
    party_size: order.partySize,
    items,
    total_cents: order.totalCents,
    bill_text: renderOrderBillText(
      items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        subtotalCents: item.subtotal_cents,
        note: item.note,
      })),
      order.totalCents,
    ),
  };

  if (order.confirmedAt) {
    view.confirmed_at = order.confirmedAt.toISOString();
    if (order.status === "confirmed" && now) {
      view.remaining_seconds = remainingEditSeconds(order.confirmedAt, now);
    }
  }

  if (order.submittedAt) {
    view.submitted_at = order.submittedAt.toISOString();
  }

  return view;
}

async function loadOrderLines(
  db: Db,
  orderId: string,
): Promise<
  Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
    subtotalCents: number;
    note: string | null;
  }>
> {
  return db
    .select({
      menuItemId: orderItems.menuItemId,
      name: orderItems.name,
      quantity: orderItems.quantity,
      unitPriceCents: orderItems.unitPriceCents,
      subtotalCents: orderItems.subtotalCents,
      note: orderItems.note,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));
}

export type PromoteScope = {
  sessionId?: string;
  orderId?: string;
  restaurantId?: string;
};

/**
 * 懒提升：窗外 confirmed → submitted，submitted_at = confirmed_at + EDIT_WINDOW_MS。
 * 无 cron；调用方应在同一事务里先 promote 再业务读写。
 */
export async function promoteExpiredConfirmed(
  db: Db,
  scope: PromoteScope = {},
  now: Date = new Date(),
): Promise<string[]> {
  const filters = [eq(orders.status, "confirmed")];

  if (scope.sessionId) {
    filters.push(eq(orders.sessionId, scope.sessionId));
  }

  if (scope.orderId) {
    filters.push(eq(orders.id, scope.orderId));
  }

  if (scope.restaurantId) {
    filters.push(eq(orders.restaurantId, scope.restaurantId));
  }

  const rows = await db
    .select({ id: orders.id, confirmedAt: orders.confirmedAt })
    .from(orders)
    .where(and(...filters));

  const promoted: string[] = [];

  for (const row of rows) {
    if (!row.confirmedAt || isWithinEditWindow(row.confirmedAt, now)) {
      continue;
    }

    const submittedAt = new Date(row.confirmedAt.getTime() + EDIT_WINDOW_MS);
    const [updated] = await db
      .update(orders)
      .set({ status: "submitted", submittedAt })
      .where(and(eq(orders.id, row.id), eq(orders.status, "confirmed")))
      .returning({ id: orders.id });

    if (updated) {
      promoted.push(updated.id);
    }
  }

  return promoted;
}

export async function loadDraftOrder(db: Db, sessionId: string): Promise<OrderView | null> {
  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
    })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "draft")))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  return toOrderView(row, lines);
}

/** 本会话当前已确认、尚未提交的正式单（不论是否在 3 分钟窗内） */
export async function loadConfirmedOrder(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<OrderView | null> {
  await promoteExpiredConfirmed(db, { sessionId }, now);

  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      confirmedAt: orders.confirmedAt,
      submittedAt: orders.submittedAt,
    })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "confirmed")))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  return toOrderView(row, lines, now);
}

/** 本会话已提交给厨房的单（只取 1 条；多单场景请用 loadSubmittedOrders） */
export async function loadSubmittedOrder(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<OrderView | null> {
  const list = await loadSubmittedOrders(db, sessionId, now);
  return list[0] ?? null;
}

/** 已提交订单摘要（顾客页列表 / 系统提示） */
export type SubmittedOrderSummary = {
  id: string;
  status: KitchenOrderStatus;
  progress_label: string;
  party_size: number;
  items: OrderLineView[];
  total_cents: number;
  bill_text: string;
  submitted_at?: string;
};

/** 本会话全部已提交给厨房的单（含进度态），按 submitted_at 降序 */
export async function loadSubmittedOrders(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<SubmittedOrderSummary[]> {
  await promoteExpiredConfirmed(db, { sessionId }, now);

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
      confirmedAt: orders.confirmedAt,
      submittedAt: orders.submittedAt,
    })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), inArray(orders.status, [...KITCHEN_STATUSES])))
    .orderBy(desc(orders.submittedAt), desc(orders.createdAt));

  const result: SubmittedOrderSummary[] = [];

  for (const row of rows) {
    const lines = await loadOrderLines(db, row.id);
    const view = toOrderView(row, lines, now);
    const kitchenStatus = isKitchenStatus(view.status) ? view.status : "submitted";
    result.push({
      id: view.id,
      status: kitchenStatus,
      progress_label: KITCHEN_STATUS_LABEL_ZH[kitchenStatus],
      party_size: view.party_size,
      items: view.items,
      total_cents: view.total_cents,
      bill_text: view.bill_text,
      ...(view.submitted_at ? { submitted_at: view.submitted_at } : {}),
    });
  }

  return result;
}

/**
 * GET draft-order 用：优先草稿；否则懒提升后返回窗内 confirmed。
 * submitted 一律走 submitted_orders，不回 cancelled。
 */
export async function loadCustomerOrderView(
  db: Db,
  sessionId: string,
  now: Date = new Date(),
): Promise<OrderView | null> {
  const draft = await loadDraftOrder(db, sessionId);

  if (draft) {
    return draft;
  }

  await promoteExpiredConfirmed(db, { sessionId }, now);

  return loadConfirmedOrder(db, sessionId, now);
}

/** 本会话正式单的 confirmed_at（没有正式单 → null） */
export async function loadConfirmedAt(db: Db, sessionId: string): Promise<Date | null> {
  const [row] = await db
    .select({ confirmedAt: orders.confirmedAt })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "confirmed")))
    .limit(1);

  return row?.confirmedAt ?? null;
}

/** 本轮取消的草稿：cancelled_at >= since，按取消时间倒序取 1 条 */
export async function loadCancelledOrderSince(
  db: Db,
  sessionId: string,
  since: Date,
): Promise<OrderView | null> {
  const [row] = await db
    .select({
      id: orders.id,
      status: orders.status,
      partySize: orders.partySize,
      totalCents: orders.totalCents,
    })
    .from(orders)
    .where(
      and(eq(orders.sessionId, sessionId), eq(orders.status, "cancelled"), gte(orders.cancelledAt, since)),
    )
    .orderBy(desc(orders.cancelledAt))
    .limit(1);

  if (!row) {
    return null;
  }

  const lines = await loadOrderLines(db, row.id);
  return toOrderView(row, lines);
}

function itemValues(
  orderId: string,
  priced: PricedLine[],
): Array<{
  orderId: string;
  menuItemId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
  note: string | null;
  sortOrder: number;
}> {
  return priced.map((entry, index) => ({
    orderId,
    menuItemId: entry.row.id,
    name: entry.row.name,
    quantity: entry.quantity,
    unitPriceCents: entry.row.priceCents,
    subtotalCents: entry.subtotalCents,
    note: entry.note ?? null,
    sortOrder: index,
  }));
}

/**
 * 模型只能走到这里：为本会话新建一张草稿。
 * 已有草稿 → draft_exists（不替换）；已有未提交 confirmed → confirm_pending。
 * submitted / cancelled 不占位。价格全部按菜单重算。
 */
export async function createDraftOrder(
  db: Db,
  context: ToolContext,
  args: DraftOrderArgs,
): Promise<ToolOutcome> {
  try {
    return await db.transaction(async (tx) => {
      // 锁会话行：同一会话的建草稿 / 确认排队，不挡往 messages 插行
      await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, context.sessionId))
        .for("no key update");

      await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId });

      const [existingDraft] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
        .limit(1);

      if (existingDraft) {
        return {
          kind: "rejected_rule" as const,
          errorCode: "draft_exists",
          details: { order_id: existingDraft.id },
        };
      }

      const [pendingConfirmed] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
        .limit(1);

      if (pendingConfirmed) {
        return {
          kind: "rejected_rule" as const,
          errorCode: "confirm_pending",
          details: { order_id_tail: pendingConfirmed.id.slice(-6) },
        };
      }

      const rows = await loadPricedItems(
        tx as unknown as Db,
        context.restaurantId,
        args.items.map((item) => item.item_id),
      );
      const priced = evaluateLineItems(args.items, rows);

      if (!priced.ok) {
        return priced.outcome;
      }

      const [created] = await tx
        .insert(orders)
        .values({
          sessionId: context.sessionId,
          restaurantId: context.restaurantId,
          tableId: context.tableId,
          status: "draft",
          partySize: args.party_size,
          totalCents: priced.totalCents,
        })
        .returning({ id: orders.id });

      if (!created) {
        throw new Error("draft insert failed");
      }

      await tx.insert(orderItems).values(itemValues(created.id, priced.priced));

      return {
        kind: "ok" as const,
        data: toOrderView(
          {
            id: created.id,
            status: "draft",
            partySize: args.party_size,
            totalCents: priced.totalCents,
          },
          priced.priced.map((entry) => ({
            menuItemId: entry.row.id,
            name: entry.row.name,
            quantity: entry.quantity,
            unitPriceCents: entry.row.priceCents,
            subtotalCents: entry.subtotalCents,
            note: entry.note ?? null,
          })),
        ),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { kind: "rejected_rule", errorCode: "draft_exists" };
    }

    throw error;
  }
}

/** 只读：本会话可操作单快照（草稿，或窗内已确认单）；无可操作单 → no_draft */
export async function getDraftOrderForTool(
  db: Db,
  context: ToolContext,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  return db.transaction(async (tx) => {
    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId }, now);

    const draft = await loadDraftOrder(tx as unknown as Db, context.sessionId);

    if (draft) {
      return {
        kind: "ok" as const,
        data: {
          items: draft.items.map((item) => {
            const entry: {
              item_id: string;
              name: string;
              quantity: number;
              unit_price_cents: number;
              subtotal_cents: number;
              note?: string;
            } = {
              item_id: item.item_id,
              name: item.name,
              quantity: item.quantity,
              unit_price_cents: item.unit_price_cents,
              subtotal_cents: item.subtotal_cents,
            };

            if (item.note !== undefined) {
              entry.note = item.note;
            }

            return entry;
          }),
          total_cents: draft.total_cents,
          status: "draft" as const,
          editable: true,
        },
      };
    }

    const [confirmed] = await tx
      .select({
        id: orders.id,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        confirmedAt: orders.confirmedAt,
      })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
      .limit(1);

    if (confirmed?.confirmedAt && isWithinEditWindow(confirmed.confirmedAt, now)) {
      const lines = await loadOrderLines(tx as unknown as Db, confirmed.id);
      const view = toOrderView(confirmed, lines, now);

      return {
        kind: "ok" as const,
        data: {
          items: view.items.map((item) => {
            const entry: {
              item_id: string;
              name: string;
              quantity: number;
              unit_price_cents: number;
              subtotal_cents: number;
              note?: string;
            } = {
              item_id: item.item_id,
              name: item.name,
              quantity: item.quantity,
              unit_price_cents: item.unit_price_cents,
              subtotal_cents: item.subtotal_cents,
            };

            if (item.note !== undefined) {
              entry.note = item.note;
            }

            return entry;
          }),
          total_cents: view.total_cents,
          status: "confirmed" as const,
          confirmed_at: confirmed.confirmedAt.toISOString(),
          remaining_seconds: remainingEditSeconds(confirmed.confirmedAt, now),
          editable: true,
        },
      };
    }

    return { kind: "not_found" as const, errorCode: "no_draft" };
  });
}

/**
 * 整张替换本会话草稿；无草稿时，窗内已确认单也可整单替换（status 仍为 confirmed）。
 * 订单 id / party_size / confirmed_at 不变；价格按当前菜单重算。
 */
export async function updateDraftOrder(
  db: Db,
  context: ToolContext,
  args: UpdateDraftOrderArgs,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, context.sessionId))
      .for("no key update");

    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId }, now);

    const [draft] = await tx
      .select({
        id: orders.id,
        partySize: orders.partySize,
      })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
      .for("update")
      .limit(1);

    const [confirmed] = !draft
      ? await tx
          .select({
            id: orders.id,
            partySize: orders.partySize,
            confirmedAt: orders.confirmedAt,
          })
          .from(orders)
          .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
          .for("update")
          .limit(1)
      : [undefined];

    if (!draft && confirmed) {
      if (!confirmed.confirmedAt || !isWithinEditWindow(confirmed.confirmedAt, now)) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }
    }

    if (!draft && !confirmed) {
      const [submitted] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), inArray(orders.status, [...KITCHEN_STATUSES])))
        .limit(1);

      if (submitted) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }

      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const target = draft ?? confirmed;

    if (!target) {
      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const rows = await loadPricedItems(
      tx as unknown as Db,
      context.restaurantId,
      args.items.map((item) => item.item_id),
    );
    const priced = evaluateLineItems(args.items, rows);

    if (!priced.ok) {
      return priced.outcome;
    }

    const notesById = new Map(
      args.items.map((item) => [item.item_id.toLowerCase(), normalizeNote(item.note)]),
    );
    const withNotes: PricedLine[] = priced.priced.map((entry) => ({
      ...entry,
      note: notesById.get(entry.row.id) ?? null,
    }));

    await tx.delete(orderItems).where(eq(orderItems.orderId, target.id));
    await tx.insert(orderItems).values(itemValues(target.id, withNotes));
    await tx.update(orders).set({ totalCents: priced.totalCents }).where(eq(orders.id, target.id));

    const status = draft ? ("draft" as const) : ("confirmed" as const);

    return {
      kind: "ok" as const,
      data: toOrderView(
        {
          id: target.id,
          status,
          partySize: target.partySize,
          totalCents: priced.totalCents,
        },
        withNotes.map((entry) => ({
          menuItemId: entry.row.id,
          name: entry.row.name,
          quantity: entry.quantity,
          unitPriceCents: entry.row.priceCents,
          subtotalCents: entry.subtotalCents,
          note: entry.note ?? null,
        })),
      ),
    };
  });
}

/** 取消本会话草稿；无草稿时，窗内已确认单也可取消。明细不删 */
export async function cancelDraftOrder(
  db: Db,
  context: ToolContext,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, context.sessionId))
      .for("no key update");

    await promoteExpiredConfirmed(tx as unknown as Db, { sessionId: context.sessionId }, now);

    const [draft] = await tx
      .select({
        id: orders.id,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
      })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
      .for("update")
      .limit(1);

    const [confirmed] = !draft
      ? await tx
          .select({
            id: orders.id,
            partySize: orders.partySize,
            totalCents: orders.totalCents,
            confirmedAt: orders.confirmedAt,
          })
          .from(orders)
          .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
          .for("update")
          .limit(1)
      : [undefined];

    if (!draft && confirmed) {
      if (!confirmed.confirmedAt || !isWithinEditWindow(confirmed.confirmedAt, now)) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }
    }

    if (!draft && !confirmed) {
      const [submitted] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), inArray(orders.status, [...KITCHEN_STATUSES])))
        .limit(1);

      if (submitted) {
        return { kind: "rejected_rule" as const, errorCode: "order_locked" };
      }

      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const target = draft ?? confirmed;

    if (!target) {
      return { kind: "rejected_rule" as const, errorCode: "no_draft" };
    }

    const lines = await loadOrderLines(tx as unknown as Db, target.id);
    const cancelledAt = now;

    await tx
      .update(orders)
      .set({ status: "cancelled", cancelledAt })
      .where(
        and(
          eq(orders.id, target.id),
          eq(orders.status, draft ? "draft" : "confirmed"),
        ),
      );

    return {
      kind: "ok" as const,
      data: toOrderView(
        {
          id: target.id,
          status: "cancelled",
          partySize: target.partySize,
          totalCents: target.totalCents,
        },
        lines,
      ),
    };
  });
}

export type ConfirmOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  | { status: "already_confirmed" }
  | { status: "order_cancelled" }
  | { status: "order_already_confirmed" }
  | { status: "confirm_pending" }
  | { status: "restaurant_closed" }
  | { status: "item_unavailable"; item_ids: string[] }
  | { status: "price_changed"; item_ids: string[] };

/**
 * 顾客点确认：对照草稿快照和当前菜单，通过才改成正式单。
 *
 * 不重算、不改草稿行和 total_cents。请求体在路由里已经要求为空。
 */
export async function confirmDraftOrder(
  db: Db,
  sessionId: string,
  orderId: string,
  options: { restaurantOpen: boolean },
): Promise<ConfirmOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  return db.transaction(async (tx) => {
    // 先锁会话、再锁订单：和 createDraftOrder 顺序一致，避免死锁
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("no key update");

    const [row] = await tx
      .select({
        id: orders.id,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || row.sessionId !== sessionId) {
      return { status: "order_not_found" };
    }

    if (row.status === "confirmed") {
      return { status: "already_confirmed" };
    }

    if (isKitchenStatus(row.status)) {
      return { status: "already_confirmed" };
    }

    if (row.status === "cancelled") {
      return { status: "order_cancelled" };
    }

    // 同时最多一张未提交 confirmed；已有另一张 confirmed → confirm_pending。submitted 不挡。
    const [otherConfirmed] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.sessionId, sessionId),
          eq(orders.status, "confirmed"),
          ne(orders.id, orderId),
        ),
      )
      .limit(1);

    if (otherConfirmed) {
      return { status: "confirm_pending" };
    }

    if (!options.restaurantOpen) {
      return { status: "restaurant_closed" };
    }

    const lines = await loadOrderLines(tx as unknown as Db, row.id);
    const current = await loadPricedItems(
      tx as unknown as Db,
      row.restaurantId,
      lines.map((line) => line.menuItemId),
    );
    const byId = new Map<string, PricedItem>();

    for (const item of current) {
      byId.set(item.id, item);
    }

    const unavailable = lines
      .filter((line) => !byId.has(line.menuItemId.toLowerCase()))
      .map((line) => line.menuItemId.toLowerCase());

    if (unavailable.length > 0) {
      return { status: "item_unavailable", item_ids: unavailable };
    }

    const changed = lines
      .filter((line) => {
        const item = byId.get(line.menuItemId.toLowerCase());
        return item !== undefined && item.priceCents !== line.unitPriceCents;
      })
      .map((line) => line.menuItemId.toLowerCase());

    if (changed.length > 0) {
      return { status: "price_changed", item_ids: changed };
    }

    const [updated] = await tx
      .update(orders)
      .set({ status: "confirmed", confirmedAt: new Date() })
      .where(and(eq(orders.id, row.id), eq(orders.sessionId, sessionId), eq(orders.status, "draft")))
      .returning({ id: orders.id });

    if (!updated) {
      return { status: "already_confirmed" };
    }

    return {
      status: "ok",
      order: toOrderView(
        {
          id: row.id,
          status: "confirmed",
          partySize: row.partySize,
          totalCents: row.totalCents,
        },
        lines,
      ),
    };
  });
}

export type SubmitOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  | { status: "already_submitted" }
  | { status: "order_cancelled" }
  | { status: "order_draft" }
  | { status: "restaurant_closed" };

/**
 * 顾客点「提交给厨房」：confirmed → submitted。
 * 手动提交时 submitted_at = now；窗外 confirmed 先懒提升再返回已 submitted（200）。
 * 本来就是 submitted → 409 already_submitted。
 */
export async function submitOrder(
  db: Db,
  sessionId: string,
  orderId: string,
  now: Date = new Date(),
  options: { restaurantOpen?: boolean } = {},
): Promise<SubmitOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  if (options.restaurantOpen === false) {
    return { status: "restaurant_closed" };
  }

  return db.transaction(async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("no key update");

    const promoted = await promoteExpiredConfirmed(
      tx as unknown as Db,
      { sessionId, orderId },
      now,
    );

    const [row] = await tx
      .select({
        id: orders.id,
        sessionId: orders.sessionId,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        confirmedAt: orders.confirmedAt,
        submittedAt: orders.submittedAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || row.sessionId !== sessionId) {
      return { status: "order_not_found" };
    }

    if (row.status === "draft") {
      return { status: "order_draft" };
    }

    if (row.status === "cancelled") {
      return { status: "order_cancelled" };
    }

    if (row.status === "submitted") {
      if (promoted.includes(row.id)) {
        const lines = await loadOrderLines(tx as unknown as Db, row.id);
        return { status: "ok", order: toOrderView(row, lines, now) };
      }

      return { status: "already_submitted" };
    }

    if (isKitchenStatus(row.status)) {
      return { status: "already_submitted" };
    }

    if (row.status !== "confirmed") {
      return { status: "order_not_found" };
    }

    const submittedAt = now;
    const [updated] = await tx
      .update(orders)
      .set({ status: "submitted", submittedAt })
      .where(and(eq(orders.id, row.id), eq(orders.status, "confirmed")))
      .returning({
        id: orders.id,
        status: orders.status,
        partySize: orders.partySize,
        totalCents: orders.totalCents,
        confirmedAt: orders.confirmedAt,
        submittedAt: orders.submittedAt,
      });

    if (!updated) {
      return { status: "already_submitted" };
    }

    const lines = await loadOrderLines(tx as unknown as Db, updated.id);
    return { status: "ok", order: toOrderView(updated, lines, now) };
  });
}

export type KitchenOrderItem = {
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  note?: string | null;
};

export type KitchenOrderRow = {
  id: string;
  status: KitchenOrderStatus;
  submitted_at: string | null;
  total_cents: number;
  party_size: number;
  session_id: string;
  restaurant_id: string;
  order_id_tail: string;
  table_label: string | null;
  items: KitchenOrderItem[];
};

/** 厨房列表：先懒提升再返回已交厨房各进度态（含桌号与行项目） */
export async function listKitchenOrders(
  db: Db,
  options: { restaurantId?: string } = {},
  now: Date = new Date(),
): Promise<KitchenOrderRow[]> {
  await promoteExpiredConfirmed(
    db,
    options.restaurantId ? { restaurantId: options.restaurantId } : {},
    now,
  );

  const filters = [inArray(orders.status, [...KITCHEN_STATUSES])];

  if (options.restaurantId) {
    filters.push(eq(orders.restaurantId, options.restaurantId));
  }

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      submittedAt: orders.submittedAt,
      totalCents: orders.totalCents,
      partySize: orders.partySize,
      sessionId: orders.sessionId,
      restaurantId: orders.restaurantId,
      tableLabel: tables.label,
    })
    .from(orders)
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(and(...filters))
    .orderBy(desc(orders.submittedAt), desc(orders.createdAt));

  if (rows.length === 0) {
    return [];
  }

  const orderIds = rows.map((row) => row.id);
  const lines = await db
    .select({
      orderId: orderItems.orderId,
      name: orderItems.name,
      quantity: orderItems.quantity,
      unitPriceCents: orderItems.unitPriceCents,
      subtotalCents: orderItems.subtotalCents,
      note: orderItems.note,
    })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

  const itemsByOrder = new Map<string, KitchenOrderItem[]>();
  for (const line of lines) {
    const list = itemsByOrder.get(line.orderId) ?? [];
    const item: KitchenOrderItem = {
      name: line.name,
      quantity: line.quantity,
      unit_price_cents: line.unitPriceCents,
      subtotal_cents: line.subtotalCents,
    };
    if (line.note) {
      item.note = line.note;
    }
    list.push(item);
    itemsByOrder.set(line.orderId, list);
  }

  return rows.map((row) => {
    const status = isKitchenStatus(row.status) ? row.status : "submitted";
    return {
      id: row.id,
      status,
      submitted_at: row.submittedAt ? row.submittedAt.toISOString() : null,
      total_cents: row.totalCents,
      party_size: row.partySize,
      session_id: row.sessionId,
      restaurant_id: row.restaurantId,
      order_id_tail: row.id.slice(-6),
      table_label: row.tableLabel ?? null,
      items: itemsByOrder.get(row.id) ?? [],
    };
  });
}

export type AdvanceOrderProgressResult =
  | { status: "ok"; order: KitchenOrderRow }
  | { status: "order_not_found" }
  | { status: "invalid_transition" };

/**
 * Admin 推进厨房进度：只允许顺推一级。
 * body 目标 status 必须等于 current 的 next，否则 409。
 */
export async function advanceOrderProgress(
  db: Db,
  orderId: string,
  targetStatus: "preparing" | "ready" | "served",
): Promise<AdvanceOrderProgressResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: orders.id,
        status: orders.status,
        submittedAt: orders.submittedAt,
        totalCents: orders.totalCents,
        partySize: orders.partySize,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        tableId: orders.tableId,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);

    if (!row || !isKitchenStatus(row.status)) {
      return { status: "order_not_found" };
    }

    const expected = nextKitchenStatus(row.status);

    if (expected !== targetStatus) {
      return { status: "invalid_transition" };
    }

    const [updated] = await tx
      .update(orders)
      .set({ status: targetStatus })
      .where(and(eq(orders.id, orderId), eq(orders.status, row.status)))
      .returning({
        id: orders.id,
        status: orders.status,
        submittedAt: orders.submittedAt,
        totalCents: orders.totalCents,
        partySize: orders.partySize,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        tableId: orders.tableId,
      });

    if (!updated || !isKitchenStatus(updated.status)) {
      return { status: "invalid_transition" };
    }

    const [tableRow] = updated.tableId
      ? await tx
          .select({ label: tables.label })
          .from(tables)
          .where(eq(tables.id, updated.tableId))
          .limit(1)
      : [undefined];

    const lines = await loadOrderLines(tx as unknown as Db, updated.id);
    const items: KitchenOrderItem[] = lines.map((line) => {
      const item: KitchenOrderItem = {
        name: line.name,
        quantity: line.quantity,
        unit_price_cents: line.unitPriceCents,
        subtotal_cents: line.subtotalCents,
      };
      if (line.note) {
        item.note = line.note;
      }
      return item;
    });

    return {
      status: "ok" as const,
      order: {
        id: updated.id,
        status: updated.status,
        submitted_at: updated.submittedAt ? updated.submittedAt.toISOString() : null,
        total_cents: updated.totalCents,
        party_size: updated.partySize,
        session_id: updated.sessionId,
        restaurant_id: updated.restaurantId,
        order_id_tail: updated.id.slice(-6),
        table_label: tableRow?.label ?? null,
        items,
      },
    };
  });
}

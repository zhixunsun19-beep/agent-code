import type { ToolContext, ToolOutcome } from "@agent-code/agent-tools";
import { orderItems, orders, sessions, type Db } from "@agent-code/db";
import { and, asc, eq, ne } from "drizzle-orm";

import { isUniqueViolation } from "./admin";
import {
  loadPricedItems,
  renderBillText,
  type PricedItem,
  type RecommendItemArg,
} from "./recommend";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  "把顾客确认要吃的菜交给服务端生成**草稿订单**。只传 party_size 和菜品 id、份数，不要传任何价格、总价或 status。单价、小计、总价一律由服务端按数据库计算。通过时返回 order_id、status（一定是 draft）、每道菜的 name / unit_price_cents / quantity / subtotal_cents、total_cents，以及 bill_text——回给顾客时账目必须逐字照抄 bill_text，并请顾客点界面上的「确认下单」按钮。在顾客点确认之前，这不是正式订单。不通过时返回 error：invalid_arguments、item_not_found、draft_exists（本会话已有待确认的草稿，不会替换）、order_already_confirmed（本会话已经下过单，不能再建）。不要声称已经下单成功。";

export type DraftOrderArgs = {
  party_size: number;
  items: RecommendItemArg[];
};

export type OrderLineView = {
  item_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
};

export type OrderView = {
  id: string;
  status: "draft" | "confirmed";
  party_size: number;
  items: OrderLineView[];
  total_cents: number;
  bill_text: string;
};

type PricedLine = { row: PricedItem; quantity: number; subtotalCents: number };

type LineItemsResult =
  | { ok: true; priced: PricedLine[]; totalCents: number }
  | { ok: false; outcome: ToolOutcome };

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
  order: { id: string; status: "draft" | "confirmed"; partySize: number; totalCents: number },
  lines: Array<{
    menuItemId: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
    subtotalCents: number;
  }>,
): OrderView {
  const items = lines.map((line) => ({
    item_id: line.menuItemId,
    name: line.name,
    quantity: line.quantity,
    unit_price_cents: line.unitPriceCents,
    subtotal_cents: line.subtotalCents,
  }));

  return {
    id: order.id,
    status: order.status,
    party_size: order.partySize,
    items,
    total_cents: order.totalCents,
    bill_text: renderBillText(
      items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        subtotalCents: item.subtotal_cents,
      })),
      order.totalCents,
    ),
  };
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
  }>
> {
  return db
    .select({
      menuItemId: orderItems.menuItemId,
      name: orderItems.name,
      quantity: orderItems.quantity,
      unitPriceCents: orderItems.unitPriceCents,
      subtotalCents: orderItems.subtotalCents,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));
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
  sortOrder: number;
}> {
  return priced.map((entry, index) => ({
    orderId,
    menuItemId: entry.row.id,
    name: entry.row.name,
    quantity: entry.quantity,
    unitPriceCents: entry.row.priceCents,
    subtotalCents: entry.subtotalCents,
    sortOrder: index,
  }));
}

/**
 * 模型只能走到这里：为本会话新建一张草稿。
 * 已有草稿 → draft_exists（不替换）；已有正式单 → order_already_confirmed。
 * 价格全部按菜单重算。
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

      const [confirmed] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "confirmed")))
        .limit(1);

      if (confirmed) {
        return { kind: "rejected_rule" as const, errorCode: "order_already_confirmed" };
      }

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

export type ConfirmOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  | { status: "already_confirmed" }
  | { status: "order_already_confirmed" }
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

    // C11 时期老数据：同一会话可能已有别的正式单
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
      return { status: "order_already_confirmed" };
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

import type { ToolContext, ToolOutcome } from "@agent-code/agent-tools";
import { orderItems, orders, type Db } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";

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
  "把顾客确认要吃的菜交给服务端生成**草稿订单**。只传 party_size 和菜品 id、份数，不要传任何价格、总价或 status。单价、小计、总价一律由服务端按数据库计算。通过时返回 order_id、status（一定是 draft）、每道菜的 name / unit_price_cents / quantity / subtotal_cents、total_cents，以及 bill_text——回给顾客时账目必须逐字照抄 bill_text，并请顾客点界面上的「确认下单」按钮。在顾客点确认之前，这不是正式订单。不通过时返回 error：invalid_arguments、item_not_found。不要声称已经下单成功。";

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
 * 模型只能走到这里：写入或替换本会话的草稿。价格全部按菜单重算。
 */
export async function createDraftOrder(
  db: Db,
  context: ToolContext,
  args: DraftOrderArgs,
): Promise<ToolOutcome> {
  const rows = await loadPricedItems(
    db,
    context.restaurantId,
    args.items.map((item) => item.item_id),
  );
  const priced = evaluateLineItems(args.items, rows);

  if (!priced.ok) {
    return priced.outcome;
  }

  const view = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.sessionId, context.sessionId), eq(orders.status, "draft")))
      .for("update")
      .limit(1);

    let orderId: string;

    if (existing) {
      orderId = existing.id;

      await tx.delete(orderItems).where(eq(orderItems.orderId, orderId));
      await tx
        .update(orders)
        .set({
          restaurantId: context.restaurantId,
          tableId: context.tableId,
          partySize: args.party_size,
          totalCents: priced.totalCents,
          confirmedAt: null,
        })
        .where(eq(orders.id, orderId));
    } else {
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

      orderId = created.id;
    }

    await tx.insert(orderItems).values(itemValues(orderId, priced.priced));

    return toOrderView(
      {
        id: orderId,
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
    );
  });

  return { kind: "ok", data: view };
}

export type ConfirmOrderResult =
  | { status: "ok"; order: OrderView }
  | { status: "order_not_found" }
  | { status: "already_confirmed" }
  | { status: "item_not_found"; item_ids: string[] };

/**
 * 顾客点确认：再按当前菜单核一遍，通过才改成正式单。
 *
 * 请求体里的价格、菜品、status **一律不看**。
 */
export async function confirmDraftOrder(
  db: Db,
  sessionId: string,
  orderId: string,
): Promise<ConfirmOrderResult> {
  if (!UUID_PATTERN.test(orderId)) {
    return { status: "order_not_found" };
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: orders.id,
        sessionId: orders.sessionId,
        restaurantId: orders.restaurantId,
        status: orders.status,
        partySize: orders.partySize,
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

    const existingLines = await tx
      .select({
        menuItemId: orderItems.menuItemId,
        quantity: orderItems.quantity,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, row.id))
      .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

    const args: RecommendItemArg[] = existingLines.map((line) => ({
      item_id: line.menuItemId,
      quantity: line.quantity,
    }));

    const menuRows = await loadPricedItems(
      tx as unknown as Db,
      row.restaurantId,
      args.map((item) => item.item_id),
    );
    const priced = evaluateLineItems(args, menuRows);

    if (!priced.ok) {
      const outcome = priced.outcome;

      if (outcome.kind === "not_found") {
        const itemIds = (outcome.details?.item_ids as string[] | undefined) ?? [];
        return { status: "item_not_found", item_ids: itemIds };
      }

      return { status: "item_not_found", item_ids: args.map((item) => item.item_id) };
    }

    const confirmedAt = new Date();

    await tx.delete(orderItems).where(eq(orderItems.orderId, row.id));
    await tx.insert(orderItems).values(itemValues(row.id, priced.priced));
    await tx
      .update(orders)
      .set({
        status: "confirmed",
        totalCents: priced.totalCents,
        confirmedAt,
      })
      .where(eq(orders.id, row.id));

    return {
      status: "ok",
      order: toOrderView(
        {
          id: row.id,
          status: "confirmed",
          partySize: row.partySize,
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
}

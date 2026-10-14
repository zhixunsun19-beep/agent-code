import { orderItems, orders, tables, type Db } from "@agent-code/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import {
  KITCHEN_ITEM_LABEL_ZH,
  KITCHEN_STATUSES,
  isKitchenItemStatus,
  isKitchenStatus,
  nextKitchenItemStatus,
  promoteExpiredConfirmed,
  spiceLabel,
  type KitchenItemStatus,
  type KitchenOrderStatus,
  type OrderAddon,
} from "./order";

/**
 * C23c：后厨看板。
 *
 * 「一道」= 订单里的一行（同一行 ×2 份算一道）。只有订单状态已经进了厨房
 * （submitted / preparing / ready / served）的行才出现在看板、才能推进；
 * 还在 180 秒可改窗内的 confirmed 单看不到。
 * 单道只能顺推 queued → cooking → done，用条件更新防两个人同时点。
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type KitchenBoardItem = {
  order_item_id: string;
  order_id: string;
  order_id_tail: string;
  table_label: string | null;
  name: string;
  variant_name?: string;
  spice_label?: string;
  addons?: OrderAddon[];
  quantity: number;
  note?: string | null;
  kitchen_status: KitchenItemStatus;
  kitchen_label: string;
  submitted_at: string | null;
  kitchen_updated_at: string | null;
  /** C24c：整单是否已被店员接单（没接单的道按钮不可点，推进返回 409 not_accepted） */
  accepted: boolean;
};

async function queryKitchenBoardItems(
  db: Db,
  options: { restaurantId?: string; orderItemId?: string } = {},
): Promise<KitchenBoardItem[]> {
  const filters = [inArray(orders.status, [...KITCHEN_STATUSES])];

  if (options.restaurantId) {
    filters.push(eq(orders.restaurantId, options.restaurantId));
  }

  if (options.orderItemId) {
    filters.push(eq(orderItems.id, options.orderItemId));
  }

  const rows = await db
    .select({
      orderItemId: orderItems.id,
      orderId: orders.id,
      submittedAt: orders.submittedAt,
      acceptedAt: orders.acceptedAt,
      orderStatus: orders.status,
      tableLabel: tables.label,
      name: orderItems.name,
      quantity: orderItems.quantity,
      variantName: orderItems.variantName,
      spiceLevel: orderItems.spiceLevel,
      addons: orderItems.addons,
      note: orderItems.note,
      kitchenStatus: orderItems.kitchenStatus,
      kitchenUpdatedAt: orderItems.kitchenUpdatedAt,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(and(...filters))
    .orderBy(
      asc(orders.submittedAt),
      asc(orders.createdAt),
      asc(orderItems.sortOrder),
      asc(orderItems.id),
    );

  return rows.map((row) => {
    const status: KitchenItemStatus = isKitchenItemStatus(row.kitchenStatus)
      ? row.kitchenStatus
      : "queued";

    const item: KitchenBoardItem = {
      order_item_id: row.orderItemId,
      order_id: row.orderId,
      order_id_tail: row.orderId.slice(-6),
      table_label: row.tableLabel ?? null,
      name: row.name,
      quantity: row.quantity,
      kitchen_status: status,
      kitchen_label: KITCHEN_ITEM_LABEL_ZH[status],
      submitted_at: row.submittedAt ? row.submittedAt.toISOString() : null,
      kitchen_updated_at: row.kitchenUpdatedAt ? row.kitchenUpdatedAt.toISOString() : null,
      // 已经过了 submitted（老单 / 已推进）一律视为已接单
      accepted: row.orderStatus !== "submitted" || row.acceptedAt !== null,
    };

    if (row.variantName) {
      item.variant_name = row.variantName;
    }

    if (row.spiceLevel !== null && row.spiceLevel !== undefined) {
      item.spice_label = spiceLabel(row.spiceLevel);
    }

    if (row.addons && row.addons.length > 0) {
      item.addons = row.addons;
    }

    if (row.note) {
      item.note = row.note;
    }

    return item;
  });
}

/** 看板列表：先懒提升（confirmed 窗外 → submitted）再查，按提交时间从早到晚 */
export async function listKitchenBoardItems(
  db: Db,
  options: { restaurantId?: string } = {},
  now: Date = new Date(),
): Promise<KitchenBoardItem[]> {
  await promoteExpiredConfirmed(
    db,
    options.restaurantId ? { restaurantId: options.restaurantId } : {},
    now,
  );

  return queryKitchenBoardItems(db, { restaurantId: options.restaurantId });
}

export async function loadKitchenBoardItem(
  db: Db,
  orderItemId: string,
): Promise<KitchenBoardItem | null> {
  if (!UUID_PATTERN.test(orderItemId)) {
    return null;
  }

  const items = await queryKitchenBoardItems(db, { orderItemId });
  return items[0] ?? null;
}

export type AdvanceKitchenItemResult =
  | { status: "ok"; item: KitchenBoardItem; order_status: KitchenOrderStatus }
  | { status: "order_item_not_found" }
  | { status: "invalid_transition" }
  | { status: "not_accepted" };

/**
 * 单道推进：queued → cooking → done。
 * 跳级 / 倒退 / 两人同时点 → invalid_transition（409）。
 * 整单状态在同一事务里跟着走：有任何一道开始做 → preparing；全部 done → served。
 */
export async function advanceKitchenItem(
  db: Db,
  orderItemId: string,
  target: "cooking" | "done",
  now: Date = new Date(),
): Promise<AdvanceKitchenItemResult> {
  if (!UUID_PATTERN.test(orderItemId)) {
    return { status: "order_item_not_found" };
  }

  return db.transaction(async (tx): Promise<AdvanceKitchenItemResult> => {
    const [row] = await tx
      .select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        kitchenStatus: orderItems.kitchenStatus,
        orderStatus: orders.status,
        acceptedAt: orders.acceptedAt,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(eq(orderItems.id, orderItemId))
      .for("update")
      .limit(1);

    // 订单还没进厨房（草稿 / 窗内 confirmed）→ 当成「看板里没有这一道」
    if (!row || !isKitchenStatus(row.orderStatus)) {
      return { status: "order_item_not_found" };
    }

    // C24c：店员没接单的单，后厨不能开始做
    if (row.orderStatus === "submitted" && !row.acceptedAt) {
      return { status: "not_accepted" };
    }

    const current: KitchenItemStatus = isKitchenItemStatus(row.kitchenStatus)
      ? row.kitchenStatus
      : "queued";

    if (nextKitchenItemStatus(current) !== target) {
      return { status: "invalid_transition" };
    }

    // 条件更新：两个人同时点同一道，只有一个能改到
    const updatedRows = await tx
      .update(orderItems)
      .set({ kitchenStatus: target, kitchenUpdatedAt: now })
      .where(and(eq(orderItems.id, orderItemId), eq(orderItems.kitchenStatus, current)))
      .returning({ id: orderItems.id });

    if (updatedRows.length === 0) {
      return { status: "invalid_transition" };
    }

    const lines = await tx
      .select({ status: orderItems.kitchenStatus })
      .from(orderItems)
      .where(eq(orderItems.orderId, row.orderId));

    const allDone = lines.length > 0 && lines.every((line) => line.status === "done");
    const anyStarted = lines.some((line) => line.status === "cooking" || line.status === "done");

    let nextOrderStatus: KitchenOrderStatus = row.orderStatus;

    if (allDone) {
      nextOrderStatus = "served";
    } else if (anyStarted && row.orderStatus === "submitted") {
      nextOrderStatus = "preparing";
    }

    if (nextOrderStatus !== row.orderStatus) {
      await tx.update(orders).set({ status: nextOrderStatus }).where(eq(orders.id, row.orderId));
    }

    const item = await loadKitchenBoardItem(tx as unknown as Db, orderItemId);

    if (!item) {
      return { status: "order_item_not_found" };
    }

    return { status: "ok", item, order_status: nextOrderStatus };
  });
}

export function registerAdminKitchenRoutes(scope: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  scope.get<{ Querystring: { restaurantId?: string } }>(
    "/kitchen",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request, reply) => {
      const items = await listKitchenBoardItems(db, { restaurantId: request.query.restaurantId });
      reply.send({ items });
    },
  );

  scope.post<{
    Params: { orderItemId: string };
    Body: { status: "cooking" | "done" };
  }>(
    "/kitchen/items/:orderItemId/status",
    {
      schema: {
        params: {
          type: "object",
          required: ["orderItemId"],
          additionalProperties: false,
          properties: { orderItemId: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["cooking", "done"] },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await advanceKitchenItem(db, request.params.orderItemId, request.body.status);

      if (result.status === "order_item_not_found") {
        reply.code(404).send({ error: "order_item_not_found" });
        return;
      }

      if (result.status === "invalid_transition") {
        reply.code(409).send({ error: "invalid_transition" });
        return;
      }

      if (result.status === "not_accepted") {
        reply.code(409).send({ error: "not_accepted" });
        return;
      }

      reply.send({ item: result.item, order_status: result.order_status });
    },
  );
}

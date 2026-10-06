import { orderItems, orders, tables, type Db } from "@agent-code/db";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";
import { beijingDayUtcRange, beijingYmd, parseYmd } from "./beijing-time";

const PAGE_SIZE = 50;

const HISTORY_STATUSES = ["submitted", "preparing", "ready", "served"] as const;
type HistoryStatus = (typeof HISTORY_STATUSES)[number];

const STATUS_LABEL: Record<HistoryStatus, string> = {
  submitted: "已提交",
  preparing: "制作中",
  ready: "可取餐",
  served: "已完成",
};

export type HistoryOrderRow = {
  id: string;
  order_id_tail: string;
  status: HistoryStatus;
  progress_label: string;
  submitted_at: string;
  table_label: string | null;
  total_cents: number;
  items: Array<{
    name: string;
    quantity: number;
    note: string | null;
  }>;
};

export async function listOrderHistory(
  db: Db,
  options: {
    restaurantId?: string;
    dateYmd: string;
    status?: HistoryStatus | "";
    page: number;
    now?: Date;
  },
): Promise<{
  date: string;
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  orders: HistoryOrderRow[];
}> {
  const restaurantId = options.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
  const page = Math.max(1, options.page);
  const { start, end } = beijingDayUtcRange(options.dateYmd);

  const statusFilter =
    options.status && HISTORY_STATUSES.includes(options.status)
      ? [options.status]
      : [...HISTORY_STATUSES];

  const conditions = [
    eq(orders.restaurantId, restaurantId),
    inArray(orders.status, statusFilter),
    gte(orders.submittedAt, start),
    lt(orders.submittedAt, end),
  ];

  const [countRow] = await db
    .select({ count: sql<number>`cast(count(*) as int)` })
    .from(orders)
    .where(and(...conditions));

  const total = countRow?.count ?? 0;
  const offset = (page - 1) * PAGE_SIZE;

  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      submittedAt: orders.submittedAt,
      totalCents: orders.totalCents,
      tableLabel: tables.label,
    })
    .from(orders)
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(and(...conditions))
    .orderBy(desc(orders.submittedAt), asc(orders.id))
    .limit(PAGE_SIZE)
    .offset(offset);

  const orderIds = rows.map((row) => row.id);
  const itemRows =
    orderIds.length === 0
      ? []
      : await db
          .select({
            orderId: orderItems.orderId,
            name: orderItems.name,
            quantity: orderItems.quantity,
            note: orderItems.note,
            sortOrder: orderItems.sortOrder,
          })
          .from(orderItems)
          .where(inArray(orderItems.orderId, orderIds))
          .orderBy(asc(orderItems.sortOrder), asc(orderItems.name));

  const itemsByOrder = new Map<string, HistoryOrderRow["items"]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push({
      name: item.name,
      quantity: item.quantity,
      note: item.note ?? null,
    });
    itemsByOrder.set(item.orderId, list);
  }

  const historyOrders: HistoryOrderRow[] = rows.map((row) => {
    const status = row.status as HistoryStatus;
    return {
      id: row.id,
      order_id_tail: row.id.slice(-6),
      status,
      progress_label: STATUS_LABEL[status],
      submitted_at: row.submittedAt ? row.submittedAt.toISOString() : "",
      table_label: row.tableLabel ?? null,
      total_cents: row.totalCents,
      items: itemsByOrder.get(row.id) ?? [],
    };
  });

  return {
    date: options.dateYmd,
    page,
    page_size: PAGE_SIZE,
    total,
    has_more: offset + historyOrders.length < total,
    orders: historyOrders,
  };
}

export function registerAdminHistoryRoutes(
  scope: FastifyInstance,
  options: { db: Db },
): void {
  const { db } = options;

  scope.get<{
    Querystring: { date?: string; status?: string; page?: string };
  }>(
    "/orders/history",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            date: { type: "string" },
            status: { type: "string" },
            page: { type: "string" },
          },
        },
      },
    },
    async (request, reply) => {
      const now = new Date();
      const rawDate = request.query.date ?? beijingYmd(now);
      const dateYmd = parseYmd(rawDate);

      if (!dateYmd) {
        reply.code(400).send({ error: "invalid_date" });
        return;
      }

      const rawStatus = request.query.status ?? "";
      if (
        rawStatus !== "" &&
        rawStatus !== "submitted" &&
        rawStatus !== "preparing" &&
        rawStatus !== "ready" &&
        rawStatus !== "served"
      ) {
        reply.code(400).send({ error: "invalid_status" });
        return;
      }

      const pageRaw = request.query.page ?? "1";
      const page = Number(pageRaw);
      if (!Number.isInteger(page) || page < 1) {
        reply.code(400).send({ error: "invalid_page" });
        return;
      }

      const result = await listOrderHistory(db, {
        dateYmd,
        status: rawStatus as HistoryStatus | "",
        page,
        now,
      });

      reply.send(result);
    },
  );
}

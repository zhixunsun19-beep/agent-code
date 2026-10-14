import {
  messages,
  orderItems,
  orders,
  sessions,
  staffRequests,
  toolCalls,
  type Db,
} from "@agent-code/db";
import { and, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";
import { beijingDayUtcRange, beijingLastDaysUtcRange, beijingYmd } from "./beijing-time";

const KITCHEN_STATUSES = ["submitted", "preparing", "ready", "served"] as const;

export type StatsRange = "today" | "7d";

export type AdminStats = {
  range: StatsRange;
  from_ymd: string;
  to_ymd: string;
  timezone: "UTC+8";
  session_count: number;
  interaction_rate: number | null;
  recommend_usage_rate: number | null;
  recommend_order_rate: number | null;
  targets: {
    interaction_rate: number;
    recommend_usage_rate: number;
    recommend_order_rate: number;
  };
  submitted_order_count: number;
  revenue_cents: number;
  avg_ticket_cents: number | null;
  staff_request_count: number;
  top_items: Array<{ name: string; quantity: number }>;
  /**
   * C24e：营业看板（不管 range，永远是「今天，北京时间」）。口径：
   * 今天被店员接单（accepted_at 在今天）且没取消的单。和老字段 revenue_cents 的区别：
   * 老字段按 submitted_at 落在区间内、状态是 submitted/preparing/ready/served 算（不看接没接单）。
   */
  today_revenue_cents: number;
  today_order_count: number;
  /** 当前待店员确认的单数（confirmed，或 submitted 但还没接单），不限日期 */
  pending_staff_count: number;
  /** 今天热销前 5（按份数倒序，并列按名字） */
  top5_items: Array<{ name: string; quantity: number }>;
};

/** C24e：营业看板的今日数字（`now` 可注入） */
export async function computeTodayBoard(
  db: Db,
  restaurantId: string,
  now: Date = new Date(),
): Promise<Pick<AdminStats, "today_revenue_cents" | "today_order_count" | "pending_staff_count" | "top5_items">> {
  const day = beijingDayUtcRange(beijingYmd(now));

  const todayRows = await db
    .select({ id: orders.id, totalCents: orders.totalCents })
    .from(orders)
    .where(
      and(
        eq(orders.restaurantId, restaurantId),
        isNotNull(orders.acceptedAt),
        gte(orders.acceptedAt, day.start),
        lt(orders.acceptedAt, day.end),
        ne(orders.status, "cancelled"),
      ),
    );

  const [pendingRow] = await db
    .select({ count: sql<number>`cast(count(*) as int)` })
    .from(orders)
    .where(
      and(
        eq(orders.restaurantId, restaurantId),
        or(eq(orders.status, "confirmed"), and(eq(orders.status, "submitted"), isNull(orders.acceptedAt))),
      ),
    );

  const top =
    todayRows.length === 0
      ? []
      : await db
          .select({
            name: orderItems.name,
            quantity: sql<number>`cast(sum(${orderItems.quantity}) as int)`,
          })
          .from(orderItems)
          .where(inArray(orderItems.orderId, todayRows.map((row) => row.id)))
          .groupBy(orderItems.name)
          .orderBy(sql`sum(${orderItems.quantity}) desc`, orderItems.name)
          .limit(5);

  return {
    today_revenue_cents: todayRows.reduce((sum, row) => sum + row.totalCents, 0),
    today_order_count: todayRows.length,
    pending_staff_count: pendingRow?.count ?? 0,
    top5_items: top.map((row) => ({ name: row.name, quantity: Number(row.quantity) })),
  };
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) {
    return null;
  }

  return numerator / denominator;
}

export async function computeAdminStats(
  db: Db,
  options: {
    restaurantId?: string;
    range: StatsRange;
    now?: Date;
  },
): Promise<AdminStats> {
  const restaurantId = options.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
  const now = options.now ?? new Date();

  let start: Date;
  let end: Date;
  let fromYmd: string;
  let toYmd: string;

  if (options.range === "today") {
    toYmd = beijingYmd(now);
    fromYmd = toYmd;
    const day = beijingDayUtcRange(toYmd);
    start = day.start;
    end = day.end;
  } else {
    const window = beijingLastDaysUtcRange(7, now);
    start = window.start;
    end = window.end;
    fromYmd = window.fromYmd;
    toYmd = window.toYmd;
  }

  const sessionRows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.restaurantId, restaurantId),
        gte(sessions.createdAt, start),
        lt(sessions.createdAt, end),
      ),
    );

  const sessionIds = sessionRows.map((row) => row.id);
  const sessionCount = sessionIds.length;

  let interactedSessionCount = 0;
  let recommendSessionCount = 0;
  let recommendOrderedSessionCount = 0;

  if (sessionIds.length > 0) {
    const userMessageRows = await db
      .selectDistinct({ sessionId: messages.sessionId })
      .from(messages)
      .where(and(inArray(messages.sessionId, sessionIds), eq(messages.role, "user")));

    const interactedIds = new Set(userMessageRows.map((row) => row.sessionId));
    interactedSessionCount = interactedIds.size;

    const recommendRows = await db
      .selectDistinct({ sessionId: toolCalls.sessionId })
      .from(toolCalls)
      .where(
        and(
          inArray(toolCalls.sessionId, sessionIds),
          eq(toolCalls.toolName, "recommend_items"),
          eq(toolCalls.status, "ok"),
        ),
      );

    const recommendIds = new Set(recommendRows.map((row) => row.sessionId));
    recommendSessionCount = recommendIds.size;

    if (recommendIds.size > 0) {
      const orderedRows = await db
        .selectDistinct({ sessionId: orders.sessionId })
        .from(orders)
        .where(
          and(
            inArray(orders.sessionId, [...recommendIds]),
            inArray(orders.status, [...KITCHEN_STATUSES]),
          ),
        );

      recommendOrderedSessionCount = orderedRows.length;
    }
  }

  const submittedOrderRows = await db
    .select({
      id: orders.id,
      totalCents: orders.totalCents,
    })
    .from(orders)
    .where(
      and(
        eq(orders.restaurantId, restaurantId),
        inArray(orders.status, [...KITCHEN_STATUSES]),
        gte(orders.submittedAt, start),
        lt(orders.submittedAt, end),
      ),
    );

  const submittedOrderCount = submittedOrderRows.length;
  const revenueCents = submittedOrderRows.reduce((sum, row) => sum + row.totalCents, 0);

  const [staffRow] = await db
    .select({ count: sql<number>`cast(count(*) as int)` })
    .from(staffRequests)
    .where(
      and(
        eq(staffRequests.restaurantId, restaurantId),
        gte(staffRequests.createdAt, start),
        lt(staffRequests.createdAt, end),
      ),
    );

  const staffRequestCount = staffRow?.count ?? 0;

  const topItemRows =
    submittedOrderRows.length === 0
      ? []
      : await db
          .select({
            name: orderItems.name,
            quantity: sql<number>`cast(sum(${orderItems.quantity}) as int)`,
          })
          .from(orderItems)
          .where(
            inArray(
              orderItems.orderId,
              submittedOrderRows.map((row) => row.id),
            ),
          )
          .groupBy(orderItems.name)
          .orderBy(sql`sum(${orderItems.quantity}) desc`, orderItems.name)
          .limit(5);

  const todayBoard = await computeTodayBoard(db, restaurantId, now);

  return {
    range: options.range,
    from_ymd: fromYmd,
    to_ymd: toYmd,
    timezone: "UTC+8",
    session_count: sessionCount,
    interaction_rate: ratio(interactedSessionCount, sessionCount),
    recommend_usage_rate: ratio(recommendSessionCount, interactedSessionCount),
    recommend_order_rate: ratio(recommendOrderedSessionCount, recommendSessionCount),
    targets: {
      interaction_rate: 0.3,
      recommend_usage_rate: 0.2,
      recommend_order_rate: 0.1,
    },
    submitted_order_count: submittedOrderCount,
    revenue_cents: revenueCents,
    avg_ticket_cents: ratio(revenueCents, submittedOrderCount),
    staff_request_count: staffRequestCount,
    top_items: topItemRows.map((row) => ({
      name: row.name,
      quantity: Number(row.quantity),
    })),
    ...todayBoard,
  };
}

export function registerAdminStatsRoutes(scope: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  scope.get<{ Querystring: { range?: string } }>(
    "/stats",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            range: { type: "string" },
          },
        },
      },
    },
    async (request, reply) => {
      const raw = request.query.range ?? "today";
      if (raw !== "today" && raw !== "7d") {
        reply.code(400).send({ error: "invalid_range" });
        return;
      }

      const stats = await computeAdminStats(db, { range: raw });
      reply.send({ stats });
    },
  );
}

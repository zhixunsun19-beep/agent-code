import { orderItems, orders, type Db } from "@agent-code/db";
import { and, eq, gte, isNotNull, lt, ne, sql } from "drizzle-orm";

import { beijingDayUtcRange, beijingYmd } from "./beijing-time";

export type SoldTodayRow = { menuItemId: string; name: string; quantity: number };

/**
 * 「今天卖了几份」的唯一算法（后台菜单「今天已卖」和营业看板「热销前 5」共用）。
 * 口径和今日营业额一致：今天（北京时间）被店员接单（accepted_at 落在今天）、没取消的单，
 * 按菜品 id 累加份数。`now` 可注入。
 */
export async function loadSoldToday(db: Db, restaurantId: string, now: Date = new Date()): Promise<SoldTodayRow[]> {
  const day = beijingDayUtcRange(beijingYmd(now));
  const rows = await db
    .select({
      menuItemId: orderItems.menuItemId,
      name: sql<string>`max(${orderItems.name})`,
      quantity: sql<number>`cast(sum(${orderItems.quantity}) as int)`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(
      and(
        eq(orders.restaurantId, restaurantId),
        isNotNull(orders.acceptedAt),
        gte(orders.acceptedAt, day.start),
        lt(orders.acceptedAt, day.end),
        ne(orders.status, "cancelled"),
      ),
    )
    .groupBy(orderItems.menuItemId);

  return rows
    .map((row) => ({ menuItemId: row.menuItemId.toLowerCase(), name: row.name, quantity: Number(row.quantity) }))
    .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, "zh-CN"));
}

/** 菜品 id（小写）→ 今天已卖份数 */
export function soldTodayMap(rows: SoldTodayRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.menuItemId, row.quantity]));
}

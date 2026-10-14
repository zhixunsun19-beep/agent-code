/**
 * C24e：营业看板数字（今天北京时间、已接单且没取消）—— 造几张单手算对账。
 * 用一个远在未来的 `now`（注入），避免和其它测试留下的「今天」数据混在一起。
 */
import { orderItems, orders, sessions } from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { computeAdminStats, computeTodayBoard } from "../src/admin-stats";
import { SEED, createTestKit } from "./c24-helpers";

const kit = createTestKit();
const { db, admin } = kit;
const createdOrderIds: string[] = [];

afterAll(async () => {
  if (createdOrderIds.length > 0) {
    await db.delete(orderItems).where(inArray(orderItems.orderId, createdOrderIds));
    await db.delete(orders).where(inArray(orders.id, createdOrderIds));
  }
  await kit.cleanup();
});

/** 北京时间 2031-03-01 的某个时刻 */
function bj(hhmm: string, day = 1): Date {
  return new Date(`2031-03-${String(day).padStart(2, "0")}T${hhmm}:00+08:00`);
}

async function seedOrder(
  sessionId: string,
  input: {
    status: "confirmed" | "submitted" | "preparing" | "served" | "cancelled";
    acceptedAt: Date | null;
    lines: Array<{ itemId: string; name: string; quantity: number; unit: number }>;
  },
): Promise<string> {
  const [session] = await db
    .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const total = input.lines.reduce((sum, line) => sum + line.unit * line.quantity, 0);
  const [row] = await db
    .insert(orders)
    .values({
      sessionId,
      restaurantId: session!.restaurantId,
      tableId: session!.tableId,
      status: input.status,
      partySize: 1,
      totalCents: total,
      itemsSubtotalCents: total,
      acceptedAt: input.acceptedAt,
    })
    .returning({ id: orders.id });
  createdOrderIds.push(row!.id);
  await db.insert(orderItems).values(
    input.lines.map((line, index) => ({
      orderId: row!.id,
      menuItemId: line.itemId,
      name: line.name,
      quantity: line.quantity,
      unitPriceCents: line.unit,
      subtotalCents: line.unit * line.quantity,
      lineKey: `${line.itemId}-${index}`,
      sortOrder: index,
    })),
  );
  return row!.id;
}

describe("C24e 营业看板", () => {
  it("今天营业额 / 订单数 / 待确认 / 热销前 5 和手算对得上（取消、待确认、昨天的都不算营业额）", async () => {
    const now = bj("20:00");
    const before = await computeTodayBoard(db, SEED.restaurantId, now);
    expect(before.today_revenue_cents).toBe(0);
    expect(before.today_order_count).toBe(0);

    const s1 = await kit.createSession();
    const s2 = await kit.createSession("AC-T00004");
    const s3 = await kit.createSession("AC-T00005");

    // 今天已接单：米饭×3 + 拍黄瓜×1 = 900 + 1600 = 2500
    await seedOrder(s1, {
      status: "served",
      acceptedAt: bj("12:00"),
      lines: [
        { itemId: SEED.miFan, name: "米饭", quantity: 3, unit: 300 },
        { itemId: SEED.paiHuangGua, name: "拍黄瓜", quantity: 1, unit: 1600 },
      ],
    });
    // 今天已接单：水煮鱼×1 + 米饭×2 = 8800 + 600 = 9400
    await seedOrder(s2, {
      status: "preparing",
      acceptedAt: bj("00:05"),
      lines: [
        { itemId: SEED.shuiZhuYu, name: "水煮鱼", quantity: 1, unit: 8800 },
        { itemId: SEED.miFan, name: "米饭", quantity: 2, unit: 300 },
      ],
    });
    // 今天接了又取消：不算
    await seedOrder(s3, {
      status: "cancelled",
      acceptedAt: bj("13:00"),
      lines: [{ itemId: SEED.maPoDouFu, name: "麻婆豆腐", quantity: 9, unit: 2800 }],
    });
    // 昨天（北京时间 23:59）接的单：不算
    await seedOrder(s3, {
      status: "served",
      acceptedAt: new Date("2031-02-28T23:59:00+08:00"),
      lines: [{ itemId: SEED.maPoDouFu, name: "麻婆豆腐", quantity: 9, unit: 2800 }],
    });
    // 待店员确认：一张 submitted 没接单 + 一张 confirmed
    await seedOrder(s1, {
      status: "submitted",
      acceptedAt: null,
      lines: [{ itemId: SEED.miFan, name: "米饭", quantity: 1, unit: 300 }],
    });
    await seedOrder(s2, {
      status: "confirmed",
      acceptedAt: null,
      lines: [{ itemId: SEED.miFan, name: "米饭", quantity: 1, unit: 300 }],
    });

    const board = await computeTodayBoard(db, SEED.restaurantId, now);
    expect(board.today_revenue_cents).toBe(2500 + 9400);
    expect(board.today_order_count).toBe(2);
    expect(board.pending_staff_count).toBe(before.pending_staff_count + 2);
    expect(board.top5_items).toEqual([
      { name: "米饭", quantity: 5 },
      { name: "拍黄瓜", quantity: 1 },
      { name: "水煮鱼", quantity: 1 },
    ]);

    // 也挂在 GET /api/admin/stats 上（只加字段）
    const stats = await computeAdminStats(db, { restaurantId: SEED.restaurantId, range: "today", now });
    expect(stats).toMatchObject({ today_revenue_cents: 11900, today_order_count: 2 });
    const http = await admin("GET", "/api/admin/stats?range=today");
    expect(http.statusCode).toBe(200);
    expect(http.json().stats).toHaveProperty("today_revenue_cents");
    expect(http.json().stats).toHaveProperty("top5_items");
    expect(http.json().stats).toHaveProperty("revenue_cents");
  });
});

describe("C24 复审：菜单「今天已卖」和看板热销榜同一口径", () => {
  it("通过真实后台接口取两个数，每道热销菜的份数和菜单「今天已卖」一致；取消 / 没接单的不算", async () => {
    const session = await kit.createSession();
    const now = new Date();
    await seedOrder(session, {
      status: "preparing",
      acceptedAt: now,
      lines: [
        { itemId: SEED.maPoDouFu, name: "麻婆豆腐", quantity: 2, unit: 2800 },
        { itemId: SEED.miFan, name: "米饭", quantity: 3, unit: 300 },
      ],
    });
    await seedOrder(session, {
      status: "cancelled",
      acceptedAt: now,
      lines: [{ itemId: SEED.maPoDouFu, name: "麻婆豆腐", quantity: 9, unit: 2800 }],
    });
    await seedOrder(session, {
      status: "confirmed",
      acceptedAt: null,
      lines: [{ itemId: SEED.maPoDouFu, name: "麻婆豆腐", quantity: 8, unit: 2800 }],
    });

    const stats = (await admin("GET", "/api/admin/stats")).json().stats;
    const menu = (await admin("GET", "/api/admin/menu")).json();
    const soldByName = new Map<string, number>(
      menu.items.map((item: { name: string; sold_today: number }) => [item.name, item.sold_today]),
    );

    expect(stats.top5_items.length).toBeGreaterThan(0);
    for (const top of stats.top5_items as Array<{ name: string; quantity: number }>) {
      expect(soldByName.get(top.name)).toBe(top.quantity);
    }
    const maPo = menu.items.find((item: { id: string }) => item.id === SEED.maPoDouFu);
    expect(maPo.sold_today).toBeGreaterThanOrEqual(2);
    // 被取消的 9 份、没接单的 8 份都不算
  });
});

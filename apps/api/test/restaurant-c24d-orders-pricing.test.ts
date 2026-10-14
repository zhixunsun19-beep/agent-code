/**
 * C24d：后台订单列表（筛选 / 搜索 / 分页）、店员接单 / 取消、税率服务费一处配置并在确认时冻结。
 * 改过的种子菜价 / 店铺费率都在 afterEach 恢复。
 */
import { menuItemDailyStock, orders, sessions, toolCalls } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { loadDailyStock, remainingOf, setDailyStock, stockBusinessDate } from "../src/menu-stock";

async function remainingToday(itemId: string, now: Date): Promise<number | null> {
  const map = await loadDailyStock(db, SEED.restaurantId, [itemId], stockBusinessDate(now));
  return remainingOf(map.get(itemId));
}
import { priceOrder } from "../src/order-pricing";
import { RANDOM_UUID, SEED, createTestKit, restoreMenuItem, restoreRestaurant, snapshotMenuItem } from "./c24-helpers";

const kit = createTestKit();
const { app, db, admin, fake } = kit;

let paiSnapshot: Awaited<ReturnType<typeof snapshotMenuItem>>;

beforeAll(async () => {
  paiSnapshot = await snapshotMenuItem(db, SEED.paiHuangGua);
});

afterEach(async () => {
  await restoreMenuItem(db, SEED.paiHuangGua, paiSnapshot);
  await restoreRestaurant(db);
});

afterAll(async () => {
  await kit.cleanup();
});

function cart(sessionId: string, payload: unknown) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/draft-order/items`,
    payload: payload as Record<string, unknown>,
  });
}

function confirm(sessionId: string, orderId: string, payload: unknown = {}) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    payload: payload as Record<string, unknown>,
  });
}

async function draftViaCart(sessionId: string, items: unknown[] = [{ item_id: SEED.paiHuangGua, quantity: 1 }]) {
  const response = await cart(sessionId, { items });
  expect(response.statusCode, response.payload).toBe(200);
  return response.json().order as { id: string; total_cents: number; bill_text: string } & Record<string, unknown>;
}

async function confirmedViaHttp(sessionId: string) {
  const draft = await draftViaCart(sessionId);
  const response = await confirm(sessionId, draft.id);
  expect(response.statusCode, response.payload).toBe(200);
  return draft.id;
}

async function orderRow(orderId: string) {
  const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
  return row!;
}

describe("priceOrder 纯函数", () => {
  it("费率 0：合计 = 小计", () => {
    expect(priceOrder({ lineSubtotals: [1600, 300], taxRateBp: 0, serviceFeeBp: 0 })).toEqual({
      items_subtotal_cents: 1900,
      service_fee_cents: 0,
      tax_cents: 0,
      total_cents: 1900,
    });
  });

  it("服务费 10% + 税 6%：手算对得上", () => {
    // 10000 → 服务费 1000；税 (10000+1000)×6% = 660；合计 11660
    expect(priceOrder({ lineSubtotals: [8800, 1200], taxRateBp: 600, serviceFeeBp: 1000 })).toEqual({
      items_subtotal_cents: 10000,
      service_fee_cents: 1000,
      tax_cents: 660,
      total_cents: 11660,
    });
  });

  it("四舍五入边界", () => {
    // 1 分 × 10% = 0.1 → 0；5 分 × 10% = 0.5 → 1（Math.round）；15 分 × 10% = 1.5 → 2
    expect(priceOrder({ lineSubtotals: [1], taxRateBp: 0, serviceFeeBp: 1000 }).service_fee_cents).toBe(0);
    expect(priceOrder({ lineSubtotals: [5], taxRateBp: 0, serviceFeeBp: 1000 }).service_fee_cents).toBe(1);
    expect(priceOrder({ lineSubtotals: [15], taxRateBp: 0, serviceFeeBp: 1000 }).service_fee_cents).toBe(2);
    expect(priceOrder({ lineSubtotals: [5], taxRateBp: 1000, serviceFeeBp: 0 })).toMatchObject({ tax_cents: 1, total_cents: 6 });
    expect(priceOrder({ lineSubtotals: [], taxRateBp: 600, serviceFeeBp: 1000 }).total_cents).toBe(0);
  });
});

describe("C24d 价钱冻结", () => {
  it("费率为 0：bill_text 和以前逐字一样（没有服务费 / 税行），视图不多字段", async () => {
    const sessionId = await kit.createSession();
    const draft = await draftViaCart(sessionId);
    expect(draft.bill_text).toBe("拍黄瓜 1 份 16 元\n合计：16 元");
    expect(draft).not.toHaveProperty("tax_cents");
    expect(draft).not.toHaveProperty("service_fee_cents");
  });

  it("下单后后台把菜涨价，已确认 / 已提交的老单金额不变", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedViaHttp(sessionId);
    const before = await orderRow(orderId);

    const raised = await admin("PATCH", `/api/admin/menu/items/${SEED.paiHuangGua}`, { priceCents: 9900 });
    expect(raised.statusCode).toBe(200);

    expect((await admin("POST", `/api/admin/orders/${orderId}/accept`)).statusCode).toBe(200);
    const after = await orderRow(orderId);
    expect(after.totalCents).toBe(before.totalCents);
    expect(after.totalCents).toBe(1600);
    const status = (await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/orders/${orderId}` })).json();
    expect(status.order.items[0].unit_price_cents).toBe(1600);
    expect(status.order.total_cents).toBe(1600);
  });

  it("改税率：已确认老单不变；草稿去确认 → 409 price_changed，再确认按新费率", async () => {
    const oldSession = await kit.createSession();
    const oldOrderId = await confirmedViaHttp(oldSession);

    const sessionId = await kit.createSession();
    const draft = await draftViaCart(sessionId);
    expect(draft.total_cents).toBe(1600);

    const patched = await admin("PATCH", "/api/admin/restaurant", { taxRateBp: 600, serviceFeeBp: 1000 });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().restaurant).toMatchObject({ tax_rate_bp: 600, service_fee_bp: 1000 });

    expect((await orderRow(oldOrderId)).totalCents).toBe(1600);

    const first = await confirm(sessionId, draft.id);
    expect(first.statusCode).toBe(409);
    expect(first.json().error).toBe("price_changed");

    const second = await confirm(sessionId, draft.id);
    expect(second.statusCode, second.payload).toBe(200);
    // 1600 + 服务费 160 + 税 (1760×6%=105.6→106) = 1866
    const row = await orderRow(draft.id);
    expect(row).toMatchObject({
      status: "confirmed",
      itemsSubtotalCents: 1600,
      serviceFeeCents: 160,
      taxCents: 106,
      totalCents: 1866,
      taxRateBp: 600,
      serviceFeeBp: 1000,
    });
    const view = second.json().order;
    expect(view).toMatchObject({ items_subtotal_cents: 1600, service_fee_cents: 160, tax_cents: 106, total_cents: 1866 });
    expect(view.bill_text).toBe("拍黄瓜 1 份 16 元\n服务费 1.60 元\n税 1.06 元\n合计：18.66 元");

    // 确认后再改费率，这单金额冻结不变
    await admin("PATCH", "/api/admin/restaurant", { taxRateBp: 0, serviceFeeBp: 0 });
    expect((await orderRow(draft.id)).totalCents).toBe(1866);
  });

  it("费率越界 → 400", async () => {
    expect((await admin("PATCH", "/api/admin/restaurant", { taxRateBp: 3001 })).statusCode).toBe(400);
    expect((await admin("PATCH", "/api/admin/restaurant", { serviceFeeBp: -1 })).statusCode).toBe(400);
    expect((await admin("PATCH", "/api/admin/restaurant", { taxRateBp: 6.5 })).statusCode).toBe(400);
  });
});

describe("C24d 伪造前端价钱", () => {
  it("购物车接口塞价格 → 400；确认接口带体 → 400；金额 = 服务器算价", async () => {
    const sessionId = await kit.createSession();
    const forged = await cart(sessionId, {
      items: [{ item_id: SEED.paiHuangGua, quantity: 1, unit_price_cents: 1 }],
    });
    expect(forged.statusCode).toBe(400);
    const forgedTotal = await cart(sessionId, { items: [{ item_id: SEED.paiHuangGua, quantity: 1 }], total_cents: 1 });
    expect(forgedTotal.statusCode).toBe(400);

    const draft = await draftViaCart(sessionId);
    expect(draft.total_cents).toBe(1600);
    const withBody = await confirm(sessionId, draft.id, { total_cents: 1 });
    expect(withBody.statusCode).toBe(400);
    expect((await orderRow(draft.id)).status).toBe("draft");
  });

  it("工具参数里塞价格 → rejected_bad_args", async () => {
    const sessionId = await kit.createSession();
    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: { party_size: 1, items: [{ item_id: SEED.paiHuangGua, quantity: 1, unit_price_cents: 1 }] },
          },
        ],
      },
      { content: "被拒了" },
    ]);
    await app.inject({ method: "POST", url: `/api/sessions/${sessionId}/messages`, payload: { content: "下单" } });
    const logs = await db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionId))
      .orderBy(asc(toolCalls.createdAt));
    expect(logs.at(-1)?.status).toBe("rejected_bad_args");
  });
});

describe("C24d 后台订单列表", () => {
  it("不传新参数：返回和以前一样（只有 orders）", async () => {
    const response = await admin("GET", "/api/admin/orders");
    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json())).toEqual(["orders"]);
  });

  it("状态筛选 / 按单号搜 / 分页数对；非法参数 400", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedViaHttp(sessionId);

    const pending = (await admin("GET", `/api/admin/orders?status=pending_staff&q=${orderId.slice(-6)}`)).json();
    expect(pending.total).toBe(1);
    expect(pending.orders[0]).toMatchObject({ id: orderId, stage: "pending_staff" });

    expect((await admin("GET", `/api/admin/orders?status=accepted&q=${orderId.slice(-6)}`)).json().total).toBe(0);
    await admin("POST", `/api/admin/orders/${orderId}/accept`);
    expect((await admin("GET", `/api/admin/orders?status=accepted&q=${orderId.slice(0, 8)}`)).json().total).toBe(1);

    const all = (await admin("GET", "/api/admin/orders?status=all&pageSize=1&page=1")).json();
    expect(all.pageSize).toBe(1);
    expect(all.page).toBe(1);
    expect(all.orders).toHaveLength(1);
    expect(all.total).toBeGreaterThanOrEqual(1);

    // 按桌号搜（AC-T00003 → 3 号桌）
    const [tableRow] = await db
      .select({ tableId: sessions.tableId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(tableRow?.tableId).toBeTruthy();
    const byTable = (await admin("GET", "/api/admin/orders?q=3&pageSize=50")).json();
    expect(byTable.orders.some((row: { id: string }) => row.id === orderId)).toBe(true);

    expect((await admin("GET", "/api/admin/orders?status=bogus")).statusCode).toBe(400);
    expect((await admin("GET", "/api/admin/orders?pageSize=51")).statusCode).toBe(400);
    expect((await admin("GET", "/api/admin/orders?page=0")).statusCode).toBe(400);
    expect((await admin("GET", "/api/admin/orders?evil=1")).statusCode).toBe(400);
    expect((await admin("GET", `/api/admin/orders?q=${"x".repeat(41)}`)).statusCode).toBe(400);
    // LIKE 通配符被转义：搜 % 不会匹配全部
    expect((await admin("GET", "/api/admin/orders?q=%25&pageSize=50")).json().total).toBe(0);
  });
});

describe("C24d 接单 / 取消", () => {
  it("不带 token 401；accept 带字段 400；重复接单 409；草稿 409 order_draft", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedViaHttp(sessionId);

    expect((await app.inject({ method: "POST", url: `/api/admin/orders/${orderId}/accept` })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: `/api/admin/orders/${orderId}/cancel`, payload: { reason: "x" } }))
        .statusCode,
    ).toBe(401);
    expect((await admin("POST", `/api/admin/orders/${orderId}/accept`, { force: true })).statusCode).toBe(400);
    expect((await admin("POST", `/api/admin/orders/${orderId}/accept`)).statusCode).toBe(200);
    const again = await admin("POST", `/api/admin/orders/${orderId}/accept`);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_accepted");
    expect((await admin("POST", `/api/admin/orders/${RANDOM_UUID}/accept`)).statusCode).toBe(404);

    const draftSession = await kit.createSession();
    const draft = await draftViaCart(draftSession);
    const draftAccept = await admin("POST", `/api/admin/orders/${draft.id}/accept`);
    expect(draftAccept.statusCode).toBe(409);
    expect(draftAccept.json().error).toBe("order_draft");
  });

  it("取消：不填原因 400；取消窗内已确认单份数退回；顾客状态页显示已取消和原因；再取消 409", async () => {
    const now = new Date();
    const date = stockBusinessDate(now);
    const stockWhere = and(
      eq(menuItemDailyStock.menuItemId, SEED.paiHuangGua),
      eq(menuItemDailyStock.businessDate, date),
    );
    const [existing] = await db.select().from(menuItemDailyStock).where(stockWhere);
    await setDailyStock(db, SEED.paiHuangGua, SEED.restaurantId, date, { remainingToday: 5 }, now);

    try {
      const sessionId = await kit.createSession();
      const orderId = await confirmedViaHttp(sessionId);
      expect(await remainingToday(SEED.paiHuangGua, now)).toBe(4);

      expect((await admin("POST", `/api/admin/orders/${orderId}/cancel`, {})).statusCode).toBe(400);
      expect((await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "" })).statusCode).toBe(400);
      expect((await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "   " })).statusCode).toBe(400);
      expect((await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "x".repeat(101) })).statusCode).toBe(400);
      expect(
        (await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "食材用完", extra: 1 })).statusCode,
      ).toBe(400);

      const cancelled = await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "食材用完<b>" });
      expect(cancelled.statusCode).toBe(200);
      expect(await remainingToday(SEED.paiHuangGua, now)).toBe(5);

      const view = (await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/orders/${orderId}` })).json();
      expect(view.order).toMatchObject({
        stage: "cancelled",
        stage_label: "店里取消了这单",
        cancelled_by: "staff",
        staff_cancel_reason: "食材用完b",
      });

      const again = await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "再来" });
      expect(again.statusCode).toBe(409);
      expect(again.json().error).toBe("order_cancelled");
    } finally {
      await db.delete(menuItemDailyStock).where(stockWhere);
      if (existing) await db.insert(menuItemDailyStock).values(existing);
    }
  });

  it("已上菜的单不能取消 → 409 order_locked", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedViaHttp(sessionId);
    await admin("POST", `/api/admin/orders/${orderId}/accept`);
    await admin("POST", `/api/admin/orders/${orderId}/progress`, { status: "preparing" });
    await admin("POST", `/api/admin/orders/${orderId}/progress`, { status: "ready" });
    const response = await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "晚了" });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("order_locked");
  });
});


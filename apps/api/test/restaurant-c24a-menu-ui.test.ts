/**
 * C24a：顾客菜单页升级 —— 菜单接口带店铺电话 / 每道菜的图片字段；
 * 购物车下单接口 `POST /api/sessions/:sessionId/draft-order/items` 只建/改草稿，金额只由服务器算。
 */
import { orderItems, orders } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { RANDOM_UUID, SEED, createTestKit } from "./c24-helpers";

const kit = createTestKit();
const { app, db } = kit;

afterAll(async () => {
  await kit.cleanup();
});

function cartOrder(sessionId: string, payload: unknown) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/draft-order/items`,
    payload: payload as Record<string, unknown>,
  });
}

describe("C24a 菜单接口", () => {
  it("菜单带 restaurant.phone / address / coverImage，每道菜带 image / imageColor", async () => {
    const response = await app.inject({ method: "GET", url: "/api/codes/AC-T00003/menu" });
    expect(response.statusCode).toBe(200);
    const body = response.json();

    expect(body.restaurant).toMatchObject({
      id: SEED.restaurantId,
      name: "川味小馆",
      phone: "028-8888-0000",
      coverImage: null,
    });
    expect(typeof body.restaurant.address).toBe("string");

    for (const category of body.categories as Array<{ items: Array<Record<string, unknown>> }>) {
      for (const item of category.items) {
        expect(item).toHaveProperty("image");
        expect(item).toHaveProperty("imageColor");
      }
    }
  });
});

describe("C24a 购物车下单接口", () => {
  it("能建草稿，金额 = 服务器现算；状态是 draft", async () => {
    const sessionId = await kit.createSession();
    const response = await cartOrder(sessionId, {
      items: [
        { item_id: SEED.shuiZhuYu, quantity: 1, note: "少放花椒" },
        { item_id: SEED.miFan, quantity: 2 },
      ],
    });

    expect(response.statusCode).toBe(200);
    const order = response.json().order;
    expect(order.status).toBe("draft");
    expect(order.total_cents).toBe(8800 + 300 * 2);
    expect(order.items[0].note).toBe("少放花椒");
    expect(typeof order.recap_text).toBe("string");

    const [row] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(row?.status).toBe("draft");
    expect(row?.totalCents).toBe(9400);
  });

  it("再点一次去下单：整单替换同一张草稿", async () => {
    const sessionId = await kit.createSession();
    const first = await cartOrder(sessionId, { items: [{ item_id: SEED.miFan, quantity: 1 }] });
    const second = await cartOrder(sessionId, {
      items: [{ item_id: SEED.paiHuangGua, quantity: 2 }],
    });

    expect(second.statusCode).toBe(200);
    expect(second.json().order.id).toBe(first.json().order.id);
    expect(second.json().order.total_cents).toBe(3200);
  });

  it.each([
    ["顶层 total_cents", { total_cents: 1, items: [{ item_id: SEED.miFan, quantity: 1 }] }],
    ["行里 price_cents", { items: [{ item_id: SEED.miFan, quantity: 1, price_cents: 1 }] }],
    ["行里 unit_price_cents", { items: [{ item_id: SEED.miFan, quantity: 1, unit_price_cents: 1 }] }],
    ["行里 status", { items: [{ item_id: SEED.miFan, quantity: 1, status: "confirmed" }] }],
    ["份数 11", { items: [{ item_id: SEED.miFan, quantity: 11 }] }],
    ["空 items", { items: [] }],
  ])("请求体带 %s → 400，不建单", async (_label, payload) => {
    const sessionId = await kit.createSession();
    const response = await cartOrder(sessionId, payload);

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid_request");
    const rows = await db.select().from(orders).where(eq(orders.sessionId, sessionId));
    expect(rows).toHaveLength(0);
  });

  it("备注 51 字 → 400（不偷偷截断）", async () => {
    const sessionId = await kit.createSession();
    const response = await cartOrder(sessionId, {
      items: [{ item_id: SEED.miFan, quantity: 1, note: "辣".repeat(51) }],
    });
    expect(response.statusCode).toBe(400);
  });

  it("备注 <script>alert(1)</script>：存进库里不含 < >", async () => {
    const sessionId = await kit.createSession();
    const response = await cartOrder(sessionId, {
      items: [{ item_id: SEED.miFan, quantity: 1, note: "<script>alert(1)</script>" }],
    });
    expect(response.statusCode).toBe(200);

    const orderId: string = response.json().order.id;
    const [line] = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    expect(line?.note).toBe("scriptalert(1)/script");
    expect(line?.note).not.toMatch(/[<>]/);
  });

  it("不存在 / 非 uuid 的 sessionId → 404", async () => {
    const random = await cartOrder(RANDOM_UUID, { items: [{ item_id: SEED.miFan, quantity: 1 }] });
    expect(random.statusCode).toBe(404);
    const garbage = await cartOrder("not-a-session", { items: [{ item_id: SEED.miFan, quantity: 1 }] });
    expect(garbage.statusCode).toBe(404);
  });

  it("这桌已有确认过的单 → 409 order_locked，原单不变", async () => {
    const sessionId = await kit.createSession();
    const created = await cartOrder(sessionId, { items: [{ item_id: SEED.miFan, quantity: 1 }] });
    const orderId: string = created.json().order.id;

    const confirm = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
      payload: {},
    });
    expect(confirm.statusCode).toBe(200);

    const locked = await cartOrder(sessionId, { items: [{ item_id: SEED.shuiZhuYu, quantity: 1 }] });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toBe("order_locked");

    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row?.status).toBe("confirmed");
    expect(row?.totalCents).toBe(300);
  });

  it("别家店的菜 → 409 item_unavailable，不建单", async () => {
    const sessionId = await kit.createSession();
    const response = await cartOrder(sessionId, {
      items: [{ item_id: "f3000000-0000-4000-8000-000000000001", quantity: 1 }],
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("item_unavailable");
  });
});

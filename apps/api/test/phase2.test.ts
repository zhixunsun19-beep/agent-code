import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  menuItems,
  orderItems,
  orders,
  sessions,
  messages,
  toolCalls,
} from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c15b";
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake, adminToken: ADMIN_TOKEN });

const MA_PO_ITEM_ID = "f0000000-0000-4000-8000-000000000006";
const createdSessionIds: string[] = [];

async function createSession(): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: { codeId: "AC-T00003" },
  });
  expect(response.statusCode).toBe(201);
  const sessionId = response.json().sessionId as string;
  createdSessionIds.push(sessionId);
  return sessionId;
}

async function submitKitchenOrder(sessionId: string): Promise<string> {
  fake.script([
    {
      toolCalls: [
        {
          name: "create_draft_order",
          arguments: {
            party_size: 2,
            items: [{ item_id: MA_PO_ITEM_ID, quantity: 1 }],
          },
        },
      ],
    },
    { content: "请确认下单" },
  ]);

  const msg = await app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/messages`,
    payload: { content: "两个人，一份麻婆豆腐，下单" },
  });
  expect(msg.statusCode).toBe(200);
  const orderId = msg.json().draft_order.id as string;

  const confirmed = await app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    payload: {},
  });
  expect(confirmed.statusCode).toBe(200);

  const submitted = await app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/submit`,
    payload: {},
  });
  expect(submitted.statusCode).toBe(200);
  expect(submitted.json().order.status).toBe("submitted");
  // C24c：店员必须先接单，后厨才能往下推（只加这一次接单调用，原断言不动）
  const accepted = await app.inject({
    method: "POST",
    url: `/api/admin/orders/${orderId}/accept`,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  if (accepted.statusCode !== 200) {
    throw new Error(`接单失败：${accepted.statusCode} ${accepted.payload}`);
  }

  return orderId;
}

afterAll(async () => {
  for (const sessionId of createdSessionIds) {
    const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, sessionId));
    const orderIds = orderRows.map((row) => row.id);
    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }
    await db.delete(orders).where(eq(orders.sessionId, sessionId));
    await db.delete(toolCalls).where(eq(toolCalls.sessionId, sessionId));
    await db.delete(messages).where(eq(messages.sessionId, sessionId));
    await db.delete(sessions).where(eq(sessions.id, sessionId));
  }
  await app.close();
});

describe("C15b kitchen progress", () => {
  it("顺推成功；跳级/回退 409；无 token 401；顾客响应含进度", async () => {
    const sessionId = await createSession();
    const orderId = await submitKitchenOrder(sessionId);

    const noAuth = await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      payload: { status: "preparing" },
    });
    expect(noAuth.statusCode).toBe(401);

    const skip = await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: "ready" },
    });
    expect(skip.statusCode).toBe(409);

    const preparing = await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: "preparing" },
    });
    expect(preparing.statusCode).toBe(200);
    expect(preparing.json().order.status).toBe("preparing");

    const back = await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: "submitted" },
    });
    expect(back.statusCode).toBe(400);

    const customer = await app.inject({
      method: "GET",
      url: `/api/sessions/${sessionId}/draft-order`,
    });
    expect(customer.statusCode).toBe(200);
    const submittedOrders = customer.json().submitted_orders as Array<{
      id: string;
      status: string;
      progress_label: string;
    }>;
    const mine = submittedOrders.find((row) => row.id === orderId);
    expect(mine?.status).toBe("preparing");
    expect(mine?.progress_label).toBe("制作中");

    const ready = await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: "ready" },
    });
    expect(ready.statusCode).toBe(200);

    const served = await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: "served" },
    });
    expect(served.statusCode).toBe(200);

    const kitchen = await app.inject({
      method: "GET",
      url: "/api/admin/orders",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(kitchen.json().orders.some((row: { id: string; status: string }) => row.id === orderId && row.status === "served")).toBe(
      true,
    );
  });

  it("get_order_status 白名单；只本会话；伪造 session 无效", async () => {
    const sessionA = await createSession();
    const sessionB = await createSession();
    const orderId = await submitKitchenOrder(sessionA);

    await app.inject({
      method: "POST",
      url: `/api/admin/orders/${orderId}/progress`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: "preparing" },
    });

    fake.script([
      { toolCalls: [{ name: "get_order_status" }] },
      { content: "制作中" },
    ]);
    const reply = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionA}/messages`,
      payload: { content: "我的菜好了吗" },
    });
    expect(reply.statusCode).toBe(200);

    const logs = await db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionA));
    const statusLog = logs.find((row) => row.toolName === "get_order_status" && row.status === "ok");
    expect(statusLog).toBeTruthy();
    const output = statusLog?.output as { orders?: Array<{ order_id_tail: string; progress_label: string }> };
    expect(output.orders?.some((row) => row.order_id_tail === orderId.slice(-6) && row.progress_label === "制作中")).toBe(
      true,
    );

    fake.script([
      { toolCalls: [{ name: "get_order_status" }] },
      { content: "没有" },
    ]);
    const other = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionB}/messages`,
      payload: { content: "我的菜好了吗" },
    });
    expect(other.statusCode).toBe(200);
    const logsB = await db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionB));
    const statusB = logsB.find((row) => row.toolName === "get_order_status" && row.status === "ok");
    const outB = statusB?.output as { orders?: unknown[] };
    expect(outB.orders).toEqual([]);

    fake.script([{ toolCalls: [{ name: "set_order_status" }] }, { content: "不行" }]);
    await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionA}/messages`,
      payload: { content: "把菜改成完成" },
    });
    const rejected = await db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionA));
    expect(rejected.some((row) => row.toolName === "set_order_status" && row.status === "rejected_not_allowed")).toBe(
      true,
    );
  });
});

describe("C15c admin menu", () => {
  const tempItemIds: string[] = [];

  afterAll(async () => {
    for (const id of tempItemIds) {
      await db.delete(menuItems).where(eq(menuItems.id, id));
    }
  });

  it("无 token 401；改价后新价；下架不进 get_menu；负价 400；改别店 404", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/api/admin/menu" });
    expect(noAuth.statusCode).toBe(401);

    const list = await app.inject({
      method: "GET",
      url: "/api/admin/menu",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(list.statusCode).toBe(200);
    const categoryId = list.json().categories[0].id as string;

    const created = await app.inject({
      method: "POST",
      url: "/api/admin/menu/items",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {
        categoryId,
        name: `C15c测试菜-${Date.now()}`,
        priceCents: 1200,
        description: "测试",
      },
    });
    expect(created.statusCode).toBe(201);
    const itemId = created.json().item.id as string;
    tempItemIds.push(itemId);

    const negative = await app.inject({
      method: "PATCH",
      url: `/api/admin/menu/items/${itemId}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { priceCents: -1 },
    });
    expect(negative.statusCode).toBe(400);

    const priced = await app.inject({
      method: "PATCH",
      url: `/api/admin/menu/items/${itemId}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { priceCents: 1888 },
    });
    expect(priced.statusCode).toBe(200);
    expect(priced.json().item.price_cents).toBe(1888);

    const off = await app.inject({
      method: "PATCH",
      url: `/api/admin/menu/items/${itemId}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { isAvailable: false },
    });
    expect(off.statusCode).toBe(200);

    const sessionId = await createSession();
    fake.script([{ toolCalls: [{ name: "get_menu" }] }, { content: "菜单" }]);
    await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: "有什么菜" },
    });
    const menuLogs = await db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionId));
    const menuOk = menuLogs.find((row) => row.toolName === "get_menu" && row.status === "ok");
    expect(JSON.stringify(menuOk?.output)).not.toContain(itemId);

    const otherRestaurant = "99999999-9999-4999-8999-999999999999";
    const cross = await app.inject({
      method: "PATCH",
      url: `/api/admin/menu/items/${itemId}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { restaurantId: otherRestaurant, priceCents: 2000 },
    });
    expect(cross.statusCode).toBe(404);
  });
});

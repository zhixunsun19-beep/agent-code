import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  messages,
  orderItems,
  orders,
  restaurants,
  sessions,
  toolCalls,
} from "@agent-code/db";
import { asc, eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { listKitchenBoardItems } from "../src/kitchen";
import { confirmDraftOrder, createDraftOrder, type OrderView } from "../src/order";

const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

const ADMIN_TOKEN = "c23c-admin-token";

const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake, adminToken: ADMIN_TOKEN });

/** 拍黄瓜 16 元；米饭 3 元 */
const PAI_HUANG_GUA = "f0000000-0000-4000-8000-000000000003";
const MI_FAN = "f0000000-0000-4000-8000-000000000018";

const createdSessionIds: string[] = [];
let seedRestaurantId = "";

type ToolContext = { sessionId: string; restaurantId: string; tableId: string | null };

async function toolContext(sessionId: string): Promise<ToolContext> {
  const [row] = await db
    .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (!row) {
    throw new Error("session missing");
  }

  return { sessionId, restaurantId: row.restaurantId, tableId: row.tableId };
}

async function deleteSessions(ids: string[]): Promise<void> {
  for (const id of ids) {
    const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, id));
    const orderIds = orderRows.map((row) => row.id);

    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }

    await db.delete(orders).where(eq(orders.sessionId, id));
    await db.delete(toolCalls).where(eq(toolCalls.sessionId, id));
    await db.delete(messages).where(eq(messages.sessionId, id));
    await db.delete(sessions).where(eq(sessions.id, id));
  }
}

beforeAll(async () => {
  const [seedRestaurant] = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(eq(restaurants.name, "川味小馆"))
    .limit(1);

  if (!seedRestaurant) {
    throw new Error("种子数据里找不到「川味小馆」，先在仓库根目录跑 pnpm db:seed");
  }

  seedRestaurantId = seedRestaurant.id;
});

afterAll(async () => {
  await deleteSessions(createdSessionIds);
  await app.close();
  await db.$client.end();
});

async function createSession(codeId = "AC-T00003"): Promise<string> {
  const response = await app.inject({ method: "POST", url: "/api/sessions", payload: { codeId } });

  if (response.statusCode !== 201) {
    throw new Error(`建会话失败：${response.statusCode} ${response.payload}`);
  }

  const sessionId: string = response.json().sessionId;
  createdSessionIds.push(sessionId);
  return sessionId;
}

/** 建草稿 → 确认 → 手动提交给厨房，返回订单 id（厨房看板就该看到它了） */
async function submittedOrderWithRiceAndCucumber(sessionId: string): Promise<string> {
  const context = await toolContext(sessionId);
  const outcome = await createDraftOrder(db, context, {
    party_size: 2,
    items: [
      { item_id: PAI_HUANG_GUA, quantity: 1 },
      { item_id: MI_FAN, quantity: 1 },
    ],
  });

  if (outcome.kind !== "ok") {
    throw new Error(`建草稿失败：${outcome.kind}`);
  }

  const orderId = (outcome.data as OrderView).id;
  const confirmed = await confirmDraftOrder(db, sessionId, orderId, { restaurantOpen: true });

  if (confirmed.status !== "ok") {
    throw new Error(`确认失败：${confirmed.status}`);
  }

  const submitted = await app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/submit`,
    payload: {},
  });

  if (submitted.statusCode !== 200) {
    throw new Error(`提交失败：${submitted.statusCode} ${submitted.payload}`);
  }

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

function kitchenGet(token: string | null = ADMIN_TOKEN, restaurantId?: string) {
  const query = restaurantId ? `?restaurantId=${restaurantId}` : "";
  return app.inject({
    method: "GET",
    url: `/api/admin/kitchen${query}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function kitchenAdvance(orderItemId: string, status: "cooking" | "done", token: string | null = ADMIN_TOKEN) {
  return app.inject({
    method: "POST",
    url: `/api/admin/kitchen/items/${orderItemId}/status`,
    payload: { status },
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function getDraftOrder(sessionId: string) {
  return app.inject({ method: "GET", url: `/api/sessions/${sessionId}/draft-order` });
}

async function lineIdsOf(orderId: string): Promise<string[]> {
  const rows = await db
    .select({ id: orderItems.id })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

  return rows.map((row) => row.id);
}

async function orderStatusOf(orderId: string): Promise<string | null> {
  const [row] = await db
    .select({ status: orders.status })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  return row?.status ?? null;
}

// ------------------------------------------------------------------ 看板出现 / 不出现
describe("C23c 看板：哪些单会出现", () => {
  it("已提交给厨房的单拆成一道道菜出现；窗内 confirmed 和草稿都不出现", async () => {
    const sessionId = await createSession();
    const orderId = await submittedOrderWithRiceAndCucumber(sessionId);

    // 另开一个会话：只有草稿
    const draftSession = await createSession();
    const draftContext = await toolContext(draftSession);
    const draftOutcome = await createDraftOrder(db, draftContext, {
      party_size: 1,
      items: [{ item_id: MI_FAN, quantity: 1 }],
    });
    const draftOrderId = (draftOutcome as { data: OrderView }).data.id;

    // 再开一个会话：确认了但还在 180 秒可改窗内（没提交）
    const confirmedSession = await createSession();
    const confirmedContext = await toolContext(confirmedSession);
    const confirmedOutcome = await createDraftOrder(db, confirmedContext, {
      party_size: 1,
      items: [{ item_id: MI_FAN, quantity: 1 }],
    });
    const confirmedOrderId = (confirmedOutcome as { data: OrderView }).data.id;
    expect(
      (await confirmDraftOrder(db, confirmedSession, confirmedOrderId, { restaurantOpen: true })).status,
    ).toBe("ok");

    try {
      const response = await kitchenGet(ADMIN_TOKEN, seedRestaurantId);
      expect(response.statusCode).toBe(200);

      const items = response.json().items as Array<{
        order_item_id: string;
        order_id: string;
        name: string;
        quantity: number;
        kitchen_status: string;
        kitchen_label: string;
      }>;

      const mine = items.filter((item) => item.order_id === orderId);
      expect(mine).toHaveLength(2);
      expect(new Set(mine.map((item) => item.name))).toEqual(new Set(["米饭", "拍黄瓜"]));
      for (const item of mine) {
        expect(item.kitchen_status).toBe("queued");
        expect(item.kitchen_label).toBe("待做");
      }

      // 窗内 confirmed 和草稿的菜都不在看板上
      expect(items.some((item) => item.order_id === confirmedOrderId)).toBe(false);
      expect(items.some((item) => item.order_id === draftOrderId)).toBe(false);
    } finally {
      await deleteSessions([sessionId, draftSession, confirmedSession]);
    }
  });

  it("无 token → 401", async () => {
    const response = await kitchenGet(null);
    expect(response.statusCode).toBe(401);
  });
});

// ------------------------------------------------------------------ 逐道推进
describe("C23c 逐道推进", () => {
  it("queued → cooking → done；跳级 / 倒退 → 409；不存在 → 404", async () => {
    const sessionId = await createSession();

    try {
      const orderId = await submittedOrderWithRiceAndCucumber(sessionId);
      const lineIds = await lineIdsOf(orderId);
      expect(lineIds).toHaveLength(2);
      const [first, second] = lineIds as [string, string];

      // 跳级：queued 直接 done
      const jump = await kitchenAdvance(first, "done");
      expect(jump.statusCode).toBe(409);
      expect(jump.json().error).toBe("invalid_transition");

      // 正常：queued → cooking
      const cooking = await kitchenAdvance(first, "cooking");
      expect(cooking.statusCode).toBe(200);
      expect(cooking.json().item.kitchen_status).toBe("cooking");
      expect(cooking.json().item.kitchen_label).toBe("在做");
      expect(cooking.json().order_status).toBe("preparing");

      // 倒退：cooking → cooking
      const again = await kitchenAdvance(first, "cooking");
      expect(again.statusCode).toBe(409);

      // cooking → done
      const done = await kitchenAdvance(first, "done");
      expect(done.statusCode).toBe(200);
      expect(done.json().item.kitchen_status).toBe("done");

      // 第二道还没做 → 订单还是 preparing（不是 served）
      expect(await orderStatusOf(orderId)).toBe("preparing");

      // 不存在 / 非 uuid
      const missing = await kitchenAdvance("99999999-9999-4999-8999-999999999999", "cooking");
      expect(missing.statusCode).toBe(404);

      const notUuid = await app.inject({
        method: "POST",
        url: "/api/admin/kitchen/items/not-a-uuid/status",
        payload: { status: "cooking" },
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(notUuid.statusCode).toBe(400);

      // 无 token
      const noToken = await kitchenAdvance(second, "cooking", null);
      expect(noToken.statusCode).toBe(401);
    } finally {
      await deleteSessions([sessionId]);
    }
  });

  it("全部出餐 → 订单 served；旧整单接口推到 served 时行全 done", async () => {
    const sessionId = await createSession();

    try {
      const orderId = await submittedOrderWithRiceAndCucumber(sessionId);
      const [first, second] = (await lineIdsOf(orderId)) as [string, string];

      expect((await kitchenAdvance(first, "cooking")).statusCode).toBe(200);
      expect(await orderStatusOf(orderId)).toBe("preparing");

      expect((await kitchenAdvance(first, "done")).statusCode).toBe(200);
      expect((await kitchenAdvance(second, "cooking")).statusCode).toBe(200);
      const last = await kitchenAdvance(second, "done");
      expect(last.statusCode).toBe(200);
      expect(last.json().order_status).toBe("served");
      expect(await orderStatusOf(orderId)).toBe("served");

      const rows = await db
        .select({ status: orderItems.kitchenStatus })
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId));
      expect(rows.every((row) => row.status === "done")).toBe(true);
    } finally {
      await deleteSessions([sessionId]);
    }
  });

  it("旧整单接口推到 served → 每一道都变 done", async () => {
    const sessionId = await createSession();

    try {
      const orderId = await submittedOrderWithRiceAndCucumber(sessionId);
      const lineIds = await lineIdsOf(orderId);
      const [first] = lineIds as [string];

      // 先让第一道开始做：逐道推进会把整单顺带推到 preparing，
      // 所以后面整单接口要从 preparing 的**下一步** ready 开始推（不能重推 preparing）。
      expect((await kitchenAdvance(first, "cooking")).statusCode).toBe(200);
      expect(await orderStatusOf(orderId)).toBe("preparing");

      for (const status of ["ready", "served"]) {
        const response = await app.inject({
          method: "POST",
          url: `/api/admin/orders/${orderId}/progress`,
          payload: { status },
          headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        });
        expect(response.statusCode).toBe(200);
      }

      const rows = await db
        .select({ status: orderItems.kitchenStatus })
        .from(orderItems)
        .where(eq(orderItems.orderId, orderId));
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.status === "done")).toBe(true);
      expect(await orderStatusOf(orderId)).toBe("served");
    } finally {
      await deleteSessions([sessionId]);
    }
  });

  it("两个独立连接同时点同一道「已出餐」→ 一个成功一个 409", async () => {
    const db2 = createDb(databaseUrl);
    const app2 = buildApp({ logger: false, db: db2, chatModel: createFakeChatModel(), adminToken: ADMIN_TOKEN });

    const sessionId = await createSession();

    try {
      const orderId = await submittedOrderWithRiceAndCucumber(sessionId);
      const [first] = (await lineIdsOf(orderId)) as [string];

      expect((await kitchenAdvance(first, "cooking")).statusCode).toBe(200);

      const [a, b] = await Promise.all([
        kitchenAdvance(first, "done"),
        app2.inject({
          method: "POST",
          url: `/api/admin/kitchen/items/${first}/status`,
          payload: { status: "done" },
          headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
        }),
      ]);

      expect([a.statusCode, b.statusCode].sort((x, y) => x - y)).toEqual([200, 409]);

      const rows = await db
        .select({ status: orderItems.kitchenStatus })
        .from(orderItems)
        .where(eq(orderItems.id, first));
      expect(rows[0]?.status).toBe("done");
    } finally {
      await app2.close();
      await db2.$client.end();
      await deleteSessions([sessionId]);
    }
  });
});

// ------------------------------------------------------------------ 顾客侧进度
describe("C23c 顾客端按道显示进度", () => {
  it("progress_text 从「2 道菜已上 0 道」→「…已上 1 道」→「菜已上齐」", async () => {
    const sessionId = await createSession();

    try {
      const orderId = await submittedOrderWithRiceAndCucumber(sessionId);
      const [first, second] = (await lineIdsOf(orderId)) as [string, string];

      type Submitted = { item_count: number; served_count: number; progress_text: string; items: Array<{ name: string; kitchen_label?: string }> };

      const before = (await getDraftOrder(sessionId)).json().submitted_orders[0] as Submitted;
      expect(before.item_count).toBe(2);
      expect(before.served_count).toBe(0);
      expect(before.progress_text).toBe("2 道菜已上 0 道");
      expect(before.items.every((item) => item.kitchen_label === "待做")).toBe(true);

      expect((await kitchenAdvance(first, "cooking")).statusCode).toBe(200);
      expect((await kitchenAdvance(first, "done")).statusCode).toBe(200);

      const middle = (await getDraftOrder(sessionId)).json().submitted_orders[0] as Submitted;
      expect(middle.served_count).toBe(1);
      expect(middle.progress_text).toBe("2 道菜已上 1 道");
      expect(middle.items.filter((item) => item.kitchen_label === "已出餐")).toHaveLength(1);

      expect((await kitchenAdvance(second, "cooking")).statusCode).toBe(200);
      expect((await kitchenAdvance(second, "done")).statusCode).toBe(200);

      const after = (await getDraftOrder(sessionId)).json().submitted_orders[0] as Submitted;
      expect(after.served_count).toBe(2);
      expect(after.progress_text).toBe("菜已上齐");
    } finally {
      await deleteSessions([sessionId]);
    }
  });

  it("get_order_status 工具也带 progress_text 和每道菜的状态（只读）", async () => {
    const sessionId = await createSession();

    try {
      await submittedOrderWithRiceAndCucumber(sessionId);

      fake.script([
        { toolCalls: [{ name: "get_order_status" }] },
        { content: "两道菜都在做了" },
      ]);
      await app.inject({
        method: "POST",
        url: `/api/sessions/${sessionId}/messages`,
        payload: { content: "我的菜好了吗" },
      });

      const rows = await db
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.sessionId, sessionId))
        .orderBy(asc(toolCalls.createdAt));
      const row = rows.find((entry) => entry.toolName === "get_order_status" && entry.status === "ok");
      expect(row).toBeDefined();

      const output = row?.output as {
        orders: Array<{
          progress_text: string;
          items: Array<{ name: string; quantity: number; kitchen_label: string }>;
        }>;
      };

      expect(output.orders[0]?.progress_text).toBe("2 道菜已上 0 道");
      expect(output.orders[0]?.items.map((item) => item.kitchen_label)).toEqual(["待做", "待做"]);
    } finally {
      await deleteSessions([sessionId]);
    }
  });
});

// ------------------------------------------------------------------ 辅助函数
describe("C23c 辅助函数", () => {
  it("listKitchenBoardItems 只看本店、只出现在厨房态的单", async () => {
    const items = await listKitchenBoardItems(db, { restaurantId: seedRestaurantId });
    expect(Array.isArray(items)).toBe(true);

    for (const item of items) {
      expect(["queued", "cooking", "done"]).toContain(item.kitchen_status);
      expect(item.order_id_tail).toHaveLength(6);
    }
  });
});

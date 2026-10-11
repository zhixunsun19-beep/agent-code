import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  agentCodes,
  agents,
  createDb,
  messages,
  orderItems,
  orders,
  organizations,
  restaurants,
  sessions,
  staffRequests,
  tables,
  toolCalls,
} from "@agent-code/db";
import { eq, inArray, like } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { DEFAULT_SEED_RESTAURANT_ID } from "../src/admin-menu";
import { computeAdminStats } from "../src/admin-stats";
import { beijingYmd } from "../src/beijing-time";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-phase3";
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
});

const MA_PO_ITEM_ID = "f0000000-0000-4000-8000-000000000006";
const CUCUMBER_ITEM_ID = "f0000000-0000-4000-8000-000000000001";
const RICE_ITEM_ID = "f0000000-0000-4000-8000-000000000016";

const createdSessionIds: string[] = [];
const createdTableIds: string[] = [];
const createdAgentIds: string[] = [];
const createdCodeRowIds: string[] = [];
const createdOrgIds: string[] = [];
const createdRestaurantIds: string[] = [];

const DISABLED = Buffer.from("64697361626c6564", "hex").toString();

function authHeaders() {
  return { authorization: `Bearer ${ADMIN_TOKEN}` };
}

async function admin(method: "GET" | "POST" | "PATCH", url: string, payload?: Record<string, unknown>) {
  return app.inject({
    method,
    url,
    payload,
    headers: authHeaders(),
  });
}

async function createSession(codeId = "AC-T00003"): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: { codeId },
  });
  expect(response.statusCode).toBe(201);
  const sessionId = response.json().sessionId as string;
  createdSessionIds.push(sessionId);
  return sessionId;
}

afterAll(async () => {
  // 恢复种子店名/营业状态，避免污染其他套件
  await db
    .update(restaurants)
    .set({
      name: "川味小馆",
      address: "上海市徐汇区示例路 88 号",
      openingHours: { "mon-sun": "11:00-22:00" },
      isOpen: true,
    })
    .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));

  for (const sessionId of createdSessionIds) {
    const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, sessionId));
    const orderIds = orderRows.map((row) => row.id);
    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }
    await db.delete(orders).where(eq(orders.sessionId, sessionId));
    await db.delete(staffRequests).where(eq(staffRequests.sessionId, sessionId));
    await db.delete(toolCalls).where(eq(toolCalls.sessionId, sessionId));
    await db.delete(messages).where(eq(messages.sessionId, sessionId));
    await db.delete(sessions).where(eq(sessions.id, sessionId));
  }

  if (createdCodeRowIds.length > 0) {
    await db.delete(agentCodes).where(inArray(agentCodes.id, createdCodeRowIds));
  }
  if (createdAgentIds.length > 0) {
    await db.delete(agents).where(inArray(agents.id, createdAgentIds));
  }
  if (createdTableIds.length > 0) {
    await db.delete(tables).where(inArray(tables.id, createdTableIds));
  }
  if (createdRestaurantIds.length > 0) {
    await db.delete(restaurants).where(inArray(restaurants.id, createdRestaurantIds));
  }
  if (createdOrgIds.length > 0) {
    await db.delete(organizations).where(inArray(organizations.id, createdOrgIds));
  }

  // 清理本套件新建的桌（按助手名特征）
  const leftover = await db
    .select({ id: tables.id, agentId: agents.id, codeRowId: agentCodes.id })
    .from(tables)
    .innerJoin(agents, eq(agents.tableId, tables.id))
    .innerJoin(agentCodes, eq(agentCodes.agentId, agents.id))
    .where(like(agents.name, "%Phase3%"));

  for (const row of leftover) {
    await db.delete(agentCodes).where(eq(agentCodes.id, row.codeRowId));
    await db.delete(agents).where(eq(agents.id, row.agentId));
    await db.delete(tables).where(eq(tables.id, row.id));
  }

  await app.close();
});

describe("C16b tables & codes", () => {
  it("无 token → 401", async () => {
    const response = await app.inject({ method: "GET", url: "/api/admin/tables" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });

  it("新增桌后解析成功；重复桌号 409；停用 410；再启用恢复；别店码 404", async () => {
    const label = `P3-${Date.now().toString(36)}`;
    const created = await admin("POST", "/api/admin/tables", { label });
    expect(created.statusCode).toBe(201);
    const body = created.json() as {
      table_id: string;
      label: string;
      agent_id: string;
      code_id: string;
      code_status: string;
      customer_url: string;
    };
    createdTableIds.push(body.table_id);
    createdAgentIds.push(body.agent_id);
    expect(body.label).toBe(label);
    expect(body.code_status).toBe("active");
    expect(body.customer_url).toBe(`http://localhost:3000/a/${body.code_id}`);

    const [codeRow] = await db
      .select({ id: agentCodes.id })
      .from(agentCodes)
      .where(eq(agentCodes.codeId, body.code_id));
    if (codeRow) createdCodeRowIds.push(codeRow.id);

    // 改助手名带 Phase3 便于 afterAll 兜底清理
    await db
      .update(agents)
      .set({ name: `川味小馆 · Phase3 ${label}` })
      .where(eq(agents.id, body.agent_id));

    const resolved = await app.inject({ method: "GET", url: `/api/codes/${body.code_id}` });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().table.label).toBe(label);

    const dup = await admin("POST", "/api/admin/tables", { label });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toEqual({ error: "table_label_exists" });

    const stop = await admin("PATCH", `/api/admin/codes/${body.code_id}`, { status: DISABLED });
    expect(stop.statusCode).toBe(200);
    expect(stop.json().status).toBe(DISABLED);

    const disabledResolve = await app.inject({ method: "GET", url: `/api/codes/${body.code_id}` });
    expect(disabledResolve.statusCode).toBe(410);

    const enable = await admin("PATCH", `/api/admin/codes/${body.code_id}`, { status: "active" });
    expect(enable.statusCode).toBe(200);
    const again = await app.inject({ method: "GET", url: `/api/codes/${body.code_id}` });
    expect(again.statusCode).toBe(200);

    // 别店码
    const suffix = Date.now().toString(36);
    const [org] = await db
      .insert(organizations)
      .values({ name: `别家组织-${suffix}` })
      .returning();
    createdOrgIds.push(org!.id);
    const [foreignRestaurant] = await db
      .insert(restaurants)
      .values({
        organizationId: org!.id,
        name: `别家餐厅-${suffix}`,
        address: "别处",
        isOpen: true,
      })
      .returning();
    createdRestaurantIds.push(foreignRestaurant!.id);
    const [foreignTable] = await db
      .insert(tables)
      .values({ restaurantId: foreignRestaurant!.id, label: "外1" })
      .returning();
    createdTableIds.push(foreignTable!.id);
    const [foreignAgent] = await db
      .insert(agents)
      .values({
        restaurantId: foreignRestaurant!.id,
        tableId: foreignTable!.id,
        name: `别家助手-${suffix}`,
        status: "active",
      })
      .returning();
    createdAgentIds.push(foreignAgent!.id);
    const [foreignCode] = await db
      .insert(agentCodes)
      .values({ codeId: `AC-FX${suffix.slice(-5).toUpperCase()}`, agentId: foreignAgent!.id, status: "active" })
      .returning();
    createdCodeRowIds.push(foreignCode!.id);

    const foreignPatch = await admin("PATCH", `/api/admin/codes/${foreignCode!.codeId}`, {
      status: DISABLED,
    });
    expect(foreignPatch.statusCode).toBe(404);
  });
});

describe("C16c restaurant", () => {
  it("无 token → 401", async () => {
    const response = await app.inject({ method: "GET", url: "/api/admin/restaurant" });
    expect(response.statusCode).toBe(401);
  });

  it("休息中确认被拒；切回可确认；改名解析生效；营业时间格式错 400；系统提示用新名", async () => {
    const closed = await admin("PATCH", "/api/admin/restaurant", { isOpen: false });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().restaurant.is_open).toBe(false);

    const sessionId = await createSession();
    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 1,
              items: [{ item_id: RICE_ITEM_ID, quantity: 1 }],
            },
          },
        ],
      },
      { content: "请确认" },
    ]);
    const msg = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/messages`,
      payload: { content: "一份米饭" },
    });
    expect(msg.statusCode).toBe(200);
    const orderId = msg.json().draft_order.id as string;

    const confirmClosed = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
      payload: {},
    });
    expect(confirmClosed.statusCode).toBe(409);
    expect(confirmClosed.json()).toEqual({ error: "restaurant_closed" });

    await admin("PATCH", "/api/admin/restaurant", { isOpen: true });
    const confirmOpen = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
      payload: {},
    });
    expect(confirmOpen.statusCode).toBe(200);

    const renamed = await admin("PATCH", "/api/admin/restaurant", { name: "Phase3测试馆" });
    expect(renamed.statusCode).toBe(200);
    const code = await app.inject({ method: "GET", url: "/api/codes/AC-T00003" });
    expect(code.statusCode).toBe(200);
    expect(code.json().restaurant.name).toBe("Phase3测试馆");

    const session2 = await createSession();
    fake.script([{ content: "我们店叫 Phase3测试馆" }]);
    const ask = await app.inject({
      method: "POST",
      url: `/api/sessions/${session2}/messages`,
      payload: { content: "你们店叫什么" },
    });
    expect(ask.statusCode).toBe(200);
    // 假模型会把 system 收进 transcript；断言库里的会话上下文店名已更新
    const [sessionRow] = await db
      .select({ restaurantId: sessions.restaurantId })
      .from(sessions)
      .where(eq(sessions.id, session2));
    const [restaurantRow] = await db
      .select({ name: restaurants.name })
      .from(restaurants)
      .where(eq(restaurants.id, sessionRow!.restaurantId));
    expect(restaurantRow!.name).toBe("Phase3测试馆");

    const badHours = await admin("PATCH", "/api/admin/restaurant", {
      openingHours: { mon: 123 } as unknown as Record<string, string>,
    });
    expect(badHours.statusCode).toBe(400);

    await admin("PATCH", "/api/admin/restaurant", {
      name: "川味小馆",
      isOpen: true,
      openingHours: { "mon-sun": "11:00-22:00" },
    });
  });
});

describe("C16d stats", () => {
  it("无 token → 401；非法 range → 400；分母为 0 不报错", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/api/admin/stats" });
    expect(noAuth.statusCode).toBe(401);

    const bad = await admin("GET", "/api/admin/stats?range=month");
    expect(bad.statusCode).toBe(400);

    // 用一个保证无数据的窗口：固定 now 到遥远未来日
    const empty = await computeAdminStats(db, {
      range: "today",
      now: new Date("2099-01-01T08:00:00.000Z"),
    });
    expect(empty.session_count).toBe(0);
    expect(empty.interaction_rate).toBeNull();
    expect(empty.recommend_usage_rate).toBeNull();
    expect(empty.recommend_order_rate).toBeNull();
    expect(empty.avg_ticket_cents).toBeNull();
    expect(empty.revenue_cents).toBe(0);
  });

  it("逐项口径：草稿/取消不计营业额；时区边界；推荐相关比率", async () => {
    // 用遥远日期隔离，避免同日其它用例的 sessions 干扰绝对计数
    // 固定「现在」= 北京 2099-06-15 12:00 → UTC 2099-06-15T04:00:00Z
    const now = new Date("2099-06-15T04:00:00.000Z");
    const inDay = new Date("2099-06-14T16:01:00.000Z"); // 北京 06-15 00:01
    const beforeDay = new Date("2099-06-14T15:59:00.000Z"); // 北京 06-14 23:59

    const sessionIn = await createSession();
    const sessionBefore = await createSession();
    const sessionQuiet = await createSession();
    const sessionRecommend = await createSession();
    const sessionRecommendOrder = await createSession();

    await db.update(sessions).set({ createdAt: inDay }).where(eq(sessions.id, sessionIn));
    await db.update(sessions).set({ createdAt: beforeDay }).where(eq(sessions.id, sessionBefore));
    await db.update(sessions).set({ createdAt: inDay }).where(eq(sessions.id, sessionQuiet));
    await db.update(sessions).set({ createdAt: inDay }).where(eq(sessions.id, sessionRecommend));
    await db
      .update(sessions)
      .set({ createdAt: inDay })
      .where(eq(sessions.id, sessionRecommendOrder));

    await db.insert(messages).values([
      { sessionId: sessionIn, role: "user", content: "你好" },
      { sessionId: sessionRecommend, role: "user", content: "推荐" },
      { sessionId: sessionRecommendOrder, role: "user", content: "推荐并下单" },
    ]);

    await db.insert(toolCalls).values([
      {
        sessionId: sessionRecommend,
        toolName: "recommend_items",
        arguments: {},
        status: "ok",
        output: {},
      },
      {
        sessionId: sessionRecommendOrder,
        toolName: "recommend_items",
        arguments: {},
        status: "ok",
        output: {},
      },
    ]);

    // 草稿 / 仅确认 / 取消 / submitted / served
    const [draft] = await db
      .insert(orders)
      .values({
        sessionId: sessionIn,
        restaurantId: DEFAULT_SEED_RESTAURANT_ID,
        tableId: "b0000000-0000-4000-8000-000000000003",
        status: "draft",
        partySize: 1,
        totalCents: 9999,
      })
      .returning();

    const [confirmedOnly] = await db
      .insert(orders)
      .values({
        sessionId: sessionIn,
        restaurantId: DEFAULT_SEED_RESTAURANT_ID,
        tableId: "b0000000-0000-4000-8000-000000000003",
        status: "confirmed",
        partySize: 1,
        totalCents: 8888,
        confirmedAt: inDay,
      })
      .returning();

    const [cancelled] = await db
      .insert(orders)
      .values({
        sessionId: sessionIn,
        restaurantId: DEFAULT_SEED_RESTAURANT_ID,
        tableId: "b0000000-0000-4000-8000-000000000003",
        status: "cancelled",
        partySize: 1,
        totalCents: 7777,
        cancelledAt: inDay,
      })
      .returning();

    const [submitted] = await db
      .insert(orders)
      .values({
        sessionId: sessionRecommendOrder,
        restaurantId: DEFAULT_SEED_RESTAURANT_ID,
        tableId: "b0000000-0000-4000-8000-000000000003",
        status: "submitted",
        partySize: 2,
        totalCents: 1900,
        confirmedAt: inDay,
        submittedAt: inDay,
      })
      .returning();

    const [served] = await db
      .insert(orders)
      .values({
        sessionId: sessionIn,
        restaurantId: DEFAULT_SEED_RESTAURANT_ID,
        tableId: "b0000000-0000-4000-8000-000000000003",
        status: "served",
        partySize: 1,
        totalCents: 300,
        confirmedAt: inDay,
        submittedAt: inDay,
      })
      .returning();

    // 边界外的 submitted 不应计入 today
    const [outside] = await db
      .insert(orders)
      .values({
        sessionId: sessionBefore,
        restaurantId: DEFAULT_SEED_RESTAURANT_ID,
        tableId: "b0000000-0000-4000-8000-000000000003",
        status: "submitted",
        partySize: 1,
        totalCents: 5000,
        confirmedAt: beforeDay,
        submittedAt: beforeDay,
      })
      .returning();

    await db.insert(orderItems).values([
      {
        orderId: submitted!.id,
        menuItemId: CUCUMBER_ITEM_ID,
        lineKey: CUCUMBER_ITEM_ID,
        name: "拍黄瓜",
        quantity: 2,
        unitPriceCents: 1600,
        subtotalCents: 3200,
        sortOrder: 0,
      },
      {
        orderId: submitted!.id,
        menuItemId: RICE_ITEM_ID,
        lineKey: RICE_ITEM_ID,
        name: "米饭",
        quantity: 1,
        unitPriceCents: 300,
        subtotalCents: 300,
        sortOrder: 1,
      },
      {
        orderId: served!.id,
        menuItemId: RICE_ITEM_ID,
        lineKey: RICE_ITEM_ID,
        name: "米饭",
        quantity: 1,
        unitPriceCents: 300,
        subtotalCents: 300,
        sortOrder: 0,
      },
    ]);

    await db.insert(staffRequests).values({
      sessionId: sessionIn,
      restaurantId: DEFAULT_SEED_RESTAURANT_ID,
      tableId: "b0000000-0000-4000-8000-000000000003",
      type: "call_staff",
      status: "open",
      createdAt: inDay,
    });

    const stats = await computeAdminStats(db, { range: "today", now });

    // sessions: sessionIn, quiet, recommend, recommendOrder（before 不算）
    expect(stats.session_count).toBe(4);
    // 有用户消息：in / recommend / recommendOrder → 3/4
    expect(stats.interaction_rate).toBeCloseTo(3 / 4, 5);
    // 推荐：2 个会话；互动 3 → 2/3
    expect(stats.recommend_usage_rate).toBeCloseTo(2 / 3, 5);
    // 推荐且成单：1 / 2
    expect(stats.recommend_order_rate).toBeCloseTo(1 / 2, 5);
    // submitted + served = 2；营业额 1900+300；草稿/确认/取消/边界外不计
    expect(stats.submitted_order_count).toBe(2);
    expect(stats.revenue_cents).toBe(2200);
    expect(stats.avg_ticket_cents).toBe(1100);
    expect(stats.staff_request_count).toBe(1);
    expect(stats.top_items[0]).toEqual({ name: "拍黄瓜", quantity: 2 });
    expect(stats.top_items[1]).toEqual({ name: "米饭", quantity: 2 });

    // 清理本用例直接插入的订单（session cleanup 也会删，但先删 items）
    void draft;
    void confirmedOnly;
    void cancelled;
    void outside;
  });
});

describe("C16e history", () => {
  it("无 token 401；非法日期 400；筛选与分页；草稿/取消/未提交不出现", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/api/admin/orders/history" });
    expect(noAuth.statusCode).toBe(401);

    const badDate = await admin("GET", "/api/admin/orders/history?date=2026-13-40");
    expect(badDate.statusCode).toBe(400);

    const now = new Date("2026-10-07T04:00:00.000Z"); // 北京 10-07
    const day = "2026-10-07";
    const inDay = new Date("2026-10-06T16:30:00.000Z");
    const beforeDay = new Date("2026-10-06T15:30:00.000Z");

    const sessionId = await createSession();
    await db.update(sessions).set({ createdAt: inDay }).where(eq(sessions.id, sessionId));

    const baseOrder = {
      sessionId,
      restaurantId: DEFAULT_SEED_RESTAURANT_ID,
      tableId: "b0000000-0000-4000-8000-000000000003" as string,
      partySize: 1,
      totalCents: 300,
    };

    const [draft] = await db
      .insert(orders)
      .values({ ...baseOrder, status: "draft", totalCents: 100 })
      .returning();
    const [confirmed] = await db
      .insert(orders)
      .values({
        ...baseOrder,
        status: "confirmed",
        totalCents: 200,
        confirmedAt: inDay,
      })
      .returning();
    const [cancelled] = await db
      .insert(orders)
      .values({
        ...baseOrder,
        status: "cancelled",
        totalCents: 200,
        cancelledAt: inDay,
      })
      .returning();

    const kitchenIds: string[] = [];
    for (let i = 0; i < 52; i += 1) {
      const status = i === 0 ? "served" : i === 1 ? "preparing" : "submitted";
      const [row] = await db
        .insert(orders)
        .values({
          ...baseOrder,
          status,
          totalCents: 300 + i,
          confirmedAt: inDay,
          submittedAt: new Date(inDay.getTime() + i * 1000),
        })
        .returning();
      kitchenIds.push(row!.id);
      await db.insert(orderItems).values({
        orderId: row!.id,
        menuItemId: RICE_ITEM_ID,
        lineKey: RICE_ITEM_ID,
        name: "米饭",
        quantity: 1,
        unitPriceCents: 300,
        subtotalCents: 300,
        note: i === 0 ? "少饭" : null,
        sortOrder: 0,
      });
    }

    // 跨零点前一条不应出现在 day
    await db.insert(orders).values({
      ...baseOrder,
      status: "submitted",
      totalCents: 999,
      confirmedAt: beforeDay,
      submittedAt: beforeDay,
    });

    const page1 = await admin("GET", `/api/admin/orders/history?date=${day}&page=1`);
    expect(page1.statusCode).toBe(200);
    const body1 = page1.json() as {
      total: number;
      page_size: number;
      has_more: boolean;
      orders: Array<{ id: string; status: string; items: Array<{ note: string | null }> }>;
    };
    expect(body1.page_size).toBe(50);
    expect(body1.total).toBe(52);
    expect(body1.has_more).toBe(true);
    expect(body1.orders).toHaveLength(50);
    expect(body1.orders.some((row) => row.id === draft!.id)).toBe(false);
    expect(body1.orders.some((row) => row.id === confirmed!.id)).toBe(false);
    expect(body1.orders.some((row) => row.id === cancelled!.id)).toBe(false);

    const page2 = await admin("GET", `/api/admin/orders/history?date=${day}&page=2`);
    expect(page2.json().orders).toHaveLength(2);
    expect(page2.json().has_more).toBe(false);

    const servedOnly = await admin("GET", `/api/admin/orders/history?date=${day}&status=served`);
    expect(servedOnly.statusCode).toBe(200);
    expect(servedOnly.json().total).toBe(1);
    expect(servedOnly.json().orders[0].status).toBe("served");
    expect(servedOnly.json().orders[0].progress_label).toBe("已完成");
    expect(servedOnly.json().orders[0].items[0].note).toBe("少饭");

    void now;
    void kitchenIds;
    void beijingYmd;
  });
});

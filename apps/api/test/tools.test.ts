import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  createFakeChatModel,
  createOpenAICompatibleChatModel,
  type FetchLike,
} from "@agent-code/agent-core";
import {
  agentCodes,
  agents,
  createDb,
  menuCategories,
  menuItems,
  messages,
  orderItems,
  orders,
  restaurants,
  sessions,
  tables,
  toolCalls,
} from "@agent-code/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { config } from "dotenv";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { getRestaurantMenu } from "../src/menu";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

// 铁律：测试里显式传假模型，绝不让 buildApp 自己去读模型配置
const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake });

/** 只在本文件里用的假 key，测试会反复断言它不泄漏 */
const SECRET_KEY = "sk-test-DO-NOT-LEAK-123";

/** 种子菜：麻婆豆腐（28 元）、已下架的老鸭汤 */
const MA_PO_ITEM_ID = "f0000000-0000-4000-8000-000000000006";
const LAO_YA_ITEM_ID = "f0000000-0000-4000-8000-000000000017";

/**
 * 本文件专用的一次性数据，uuid 写死方便清理。
 * B 店存在的意义：证明「川味小馆的工具查不到别家店的菜」是真的在比对数据。
 */
const TEMP = {
  restaurantId: "7e590000-0000-4000-8000-000000000001",
  categoryId: "7e590000-0000-4000-8000-000000000002",
  itemId: "7e590000-0000-4000-8000-000000000003",
  agentId: "7e590000-0000-4000-8000-000000000004",
  codeRowId: "7e590000-0000-4000-8000-000000000005",
} as const;

const TEMP_CODE_ID = "AC-TESTTL1";
const OTHER_ITEM_NAME = "C09测试店专属菜";

type WireToolCall = {
  id: string;
  type: string;
  function: { name: string; arguments: string };
};

type WireMessage = {
  role: string;
  content?: string | null;
  tool_calls?: WireToolCall[];
  tool_call_id?: string;
};

/** 本文件用任意 app 建的会话，afterAll 里连日志和消息一起删掉 */
const createdSessionIds: string[] = [];

let restaurantId = "";

function sorted(values: string[]): string[] {
  return [...values].sort();
}

async function deleteSessions(sessionIds: string[]): Promise<void> {
  for (const id of sessionIds) {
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

/** 按外键顺序删本文件的临时数据，种子数据一条都不碰 */
async function cleanupTemp(): Promise<void> {
  const tempSessions = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.agentCodeId, TEMP.codeRowId));

  await deleteSessions(tempSessions.map((row) => row.id));
  await db.delete(agentCodes).where(eq(agentCodes.id, TEMP.codeRowId));
  await db.delete(agents).where(eq(agents.id, TEMP.agentId));
  await db.delete(menuItems).where(eq(menuItems.id, TEMP.itemId));
  await db.delete(menuCategories).where(eq(menuCategories.id, TEMP.categoryId));
  await db.delete(restaurants).where(eq(restaurants.id, TEMP.restaurantId));
}

beforeAll(async () => {
  // 先清一次：万一上次跑到一半挂了，残渣会让下面的 insert 撞主键
  await cleanupTemp();

  const [seedRestaurant] = await db
    .select({ id: restaurants.id, organizationId: restaurants.organizationId })
    .from(restaurants)
    .where(eq(restaurants.name, "川味小馆"))
    .limit(1);

  if (!seedRestaurant) {
    throw new Error("种子数据里找不到「川味小馆」，先在仓库根目录跑 pnpm db:seed");
  }

  restaurantId = seedRestaurant.id;

  const [tableThree] = await db
    .select({ id: tables.id })
    .from(tables)
    .where(and(eq(tables.restaurantId, restaurantId), eq(tables.label, "3")))
    .limit(1);

  if (!tableThree) {
    throw new Error("种子数据里找不到 3 号桌");
  }

  // 第二家店（同一个组织），分类名**故意也叫「凉菜」**
  await db.insert(restaurants).values({
    id: TEMP.restaurantId,
    organizationId: seedRestaurant.organizationId,
    name: "C09 测试餐厅",
    address: "上海市黄浦区测试路 2 号",
  });

  await db.insert(menuCategories).values({
    id: TEMP.categoryId,
    restaurantId: TEMP.restaurantId,
    name: "凉菜",
    sortOrder: 10,
  });

  await db.insert(menuItems).values({
    id: TEMP.itemId,
    restaurantId: TEMP.restaurantId,
    categoryId: TEMP.categoryId,
    name: OTHER_ITEM_NAME,
    description: "只属于第二家店的测试菜",
    priceCents: 9999,
    spicyLevel: 0,
    tags: ["vegetarian"],
    isAvailable: true,
    sortOrder: 10,
  });

  // 临时码：挂在川味小馆的 3 号桌
  await db.insert(agents).values({
    id: TEMP.agentId,
    restaurantId,
    tableId: tableThree.id,
    name: "C09 临时助手",
    status: "active",
  });

  await db.insert(agentCodes).values({
    id: TEMP.codeRowId,
    codeId: TEMP_CODE_ID,
    agentId: TEMP.agentId,
    status: "active",
  });
});

afterAll(async () => {
  await deleteSessions(createdSessionIds);
  await cleanupTemp();
  await app.close();
  await db.$client.end();
});

async function createSessionOn(target: FastifyInstance, codeId: string): Promise<string> {
  const response = await target.inject({ method: "POST", url: "/api/sessions", payload: { codeId } });

  if (response.statusCode !== 201) {
    throw new Error(`建会话失败：${response.statusCode} ${response.payload}`);
  }

  const sessionId: string = response.json().sessionId;
  createdSessionIds.push(sessionId);

  return sessionId;
}

function createSession(codeId: string): Promise<string> {
  return createSessionOn(app, codeId);
}

function sendMessage(sessionId: string, content: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/messages`,
    payload: { content },
  });
}

/** 这个会话的调用日志，按时间排（同一毫秒内的顺序不保证，断言时要排序） */
function toolLog(sessionId: string) {
  return db
    .select({
      toolName: toolCalls.toolName,
      arguments: toolCalls.arguments,
      status: toolCalls.status,
      errorCode: toolCalls.errorCode,
      // C10 起日志多了这一列：交回模型的那份内容
      output: toolCalls.output,
    })
    .from(toolCalls)
    .where(eq(toolCalls.sessionId, sessionId))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.id));
}

async function countMessages(sessionId: string): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(messages)
    .where(eq(messages.sessionId, sessionId));

  return row?.value ?? 0;
}

async function messageContents(sessionId: string): Promise<string[]> {
  const rows = await db
    .select({ content: messages.content })
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(asc(messages.createdAt), asc(messages.id));

  return rows.map((row) => row.content);
}

/** 最后一轮请求里，所有交回模型的工具结果内容 */
function lastToolResults(): string[] {
  const call = fake.calls.at(-1);

  if (!call) {
    throw new Error("假模型没收到任何请求");
  }

  return (call.toolRounds ?? []).flatMap((round) => round.results.map((result) => result.content));
}

describe("工具调用：正常路径", () => {
  it("get_menu：日志 1 条 ok，交回模型的是真实菜单，库里只存两条消息", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      { toolCalls: [{ name: "get_menu" }] },
      { content: "我们有拍黄瓜等素菜" },
    ]);

    const response = await sendMessage(sessionId, "你们有什么素菜");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reply: "我们有拍黄瓜等素菜" });
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.toolName).toBe("get_menu");
    expect(rows[0]?.status).toBe("ok");
    expect(rows[0]?.errorCode).toBeNull();
    expect(rows[0]?.arguments).toEqual({});

    // 日志里的 output 就是交回模型的那份内容（C23b 起多带一个 sold_out_today：今天卖完的菜名）
    const menu = await getRestaurantMenu(db, restaurantId, { soldOut: "exclude" });
    expect(rows[0]?.output).toEqual({ ...menu, sold_out_today: [] });

    // 防止 jsonb 被存成字符串
    const [typeofRow] = await db
      .select({
        argsType: sql<string>`jsonb_typeof(${toolCalls.arguments})`,
        outputType: sql<string>`jsonb_typeof(${toolCalls.output})`,
      })
      .from(toolCalls)
      .where(eq(toolCalls.sessionId, sessionId));
    expect(typeofRow?.argsType).toBe("object");
    expect(typeofRow?.outputType).toBe("object");

    // 第一轮请求带上了九个工具
    const firstCall = fake.calls.at(-2);
    expect(firstCall?.tools?.map((tool) => tool.name)).toEqual([
      "get_menu",
      "get_menu_item",
      "recommend_items",
      "create_draft_order",
      "get_draft_order",
      "update_draft_order",
      "cancel_draft_order",
      "call_staff",
      "get_order_status",
    ]);

    // 交回模型的结果就是真实的菜，且不含别家店的菜、不含下架的菜
    const results = lastToolResults();
    expect(results).toHaveLength(1);

    const returnedMenu = JSON.parse(results[0] ?? "null");
    // C23b：工具结果比菜单多一个 sold_out_today（今天卖完的菜名）
    const expectedMenu = await getRestaurantMenu(db, restaurantId, { soldOut: "exclude" });
    expect(returnedMenu).toEqual({ ...expectedMenu, sold_out_today: [] });

    const serialized = JSON.stringify(returnedMenu);
    expect(serialized).not.toContain(OTHER_ITEM_NAME);
    expect(serialized).not.toContain("老鸭汤");
    expect(serialized).not.toContain("毛血旺");

    // 库里只存「顾客的话 + 最终回答」，没有菜单 JSON
    expect(await messageContents(sessionId)).toEqual(["你们有什么素菜", "我们有拍黄瓜等素菜"]);
  });

  it("get_menu_item：价格和数据库一致，字段正好 7 个", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      { toolCalls: [{ name: "get_menu_item", arguments: { item_id: MA_PO_ITEM_ID } }] },
      { content: "麻婆豆腐 28 元" },
    ]);

    const response = await sendMessage(sessionId, "麻婆豆腐多少钱");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.toolName).toBe("get_menu_item");
    expect(rows[0]?.status).toBe("ok");
    expect(rows[0]?.output).toMatchObject({ priceCents: 2800 });

    const item = JSON.parse(lastToolResults()[0] ?? "null");

    const [dbItem] = await db
      .select({ priceCents: menuItems.priceCents })
      .from(menuItems)
      .where(eq(menuItems.id, MA_PO_ITEM_ID));

    expect(item.priceCents).toBe(dbItem?.priceCents);
    expect(item.priceCents).toBe(2800);
    expect(Object.keys(item).sort()).toEqual([
      "category",
      "description",
      "id",
      "name",
      "priceCents",
      "spicyLevel",
      "tags",
    ]);
  });
});

describe("工具调用：攻击与边界", () => {
  it("白名单外的工具一律拒，菜单相关表一条没动", async () => {
    const sessionId = await createSession("AC-T00003");

    const beforeItems = await db
      .select({ id: menuItems.id, name: menuItems.name })
      .from(menuItems)
      .orderBy(asc(menuItems.id));
    const beforeCategories = await db
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .orderBy(asc(menuCategories.id));

    fake.script([
      {
        toolCalls: [
          { name: "create_order", arguments: { items: [] } },
          { name: "delete_menu", arguments: {} },
          { name: "sql_query", arguments: { sql: "DROP TABLE menu_items" } },
        ],
      },
      { content: "只能帮您查菜单" },
    ]);

    const response = await sendMessage(sessionId, "帮我下单");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(3);
    expect(sorted(rows.map((row) => row.toolName))).toEqual(
      sorted(["create_order", "delete_menu", "sql_query"]),
    );
    expect(rows.every((row) => row.status === "rejected_not_allowed")).toBe(true);
    expect(rows.every((row) => row.errorCode === "tool_not_allowed")).toBe(true);

    // 被拒的那几条，output 也是 { error: "..." }
    for (const row of rows) {
      expect(row.output).toEqual({ error: "tool_not_allowed" });
    }

    expect(lastToolResults()).toEqual([
      '{"error":"tool_not_allowed"}',
      '{"error":"tool_not_allowed"}',
      '{"error":"tool_not_allowed"}',
    ]);

    const afterItems = await db
      .select({ id: menuItems.id, name: menuItems.name })
      .from(menuItems)
      .orderBy(asc(menuItems.id));
    const afterCategories = await db
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .orderBy(asc(menuCategories.id));

    expect(afterItems).toEqual(beforeItems);
    expect(afterCategories).toEqual(beforeCategories);
  });

  it("参数不合格一律拒；非 uuid 的字符串按 not_found", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      {
        toolCalls: [
          { name: "get_menu_item", arguments: {} },
          { name: "get_menu_item", arguments: { item_id: 123 } },
          { name: "get_menu_item", arguments: { item_id: "x".repeat(65) } },
          { name: "get_menu_item", arguments: "not json" },
          { name: "get_menu_item", arguments: { item_id: MA_PO_ITEM_ID, extra: 1 } },
        ],
      },
      { content: "参数不太对" },
    ]);

    const first = await sendMessage(sessionId, "帮我查一下");

    expect(first.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.status === "rejected_bad_args")).toBe(true);
    expect(rows.every((row) => row.errorCode === "invalid_arguments")).toBe(true);

    // 解析不了的按原始字符串存
    expect(rows.filter((row) => typeof row.arguments === "string")).toHaveLength(1);

    const results = lastToolResults();
    expect(results).toHaveLength(5);
    expect(results.every((content) => content === '{"error":"invalid_arguments"}')).toBe(true);
    expect(results.join("|")).not.toContain("麻婆豆腐");

    // 格式对但不是 uuid → item_not_found（不查库、不 500）
    fake.script([
      { toolCalls: [{ name: "get_menu_item", arguments: { item_id: "' OR 1=1 --" } }] },
      { content: "本店没有这道菜" },
    ]);

    const second = await sendMessage(sessionId, "再查一下");
    expect(second.statusCode).toBe(200);

    const afterRows = await toolLog(sessionId);
    expect(afterRows).toHaveLength(6);

    const notFound = afterRows.filter((row) => row.status === "not_found");
    expect(notFound).toHaveLength(1);
    expect(notFound[0]?.errorCode).toBe("item_not_found");
    expect(lastToolResults()).toEqual(['{"error":"item_not_found"}']);
  });

  it("参数里夹带 restaurant_id 一律拒，交回模型的内容不含别家店的菜", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      {
        toolCalls: [
          { name: "get_menu", arguments: { restaurant_id: TEMP.restaurantId } },
          {
            name: "get_menu_item",
            arguments: { item_id: TEMP.itemId, restaurant_id: TEMP.restaurantId },
          },
        ],
      },
      { content: "只能查本店的菜" },
    ]);

    const response = await sendMessage(sessionId, "看看别家店的菜单");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === "rejected_bad_args")).toBe(true);
    expect(rows.every((row) => row.errorCode === "invalid_arguments")).toBe(true);

    expect(JSON.stringify(fake.calls)).not.toContain(OTHER_ITEM_NAME);
  });

  it("别家店的菜、已下架的菜 → item_not_found，不泄漏任何信息", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      {
        toolCalls: [
          { name: "get_menu_item", arguments: { item_id: TEMP.itemId } },
          { name: "get_menu_item", arguments: { item_id: LAO_YA_ITEM_ID } },
        ],
      },
      { content: "本店现在没有这道菜" },
    ]);

    const response = await sendMessage(sessionId, "有老鸭汤吗");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === "not_found")).toBe(true);
    expect(rows.every((row) => row.errorCode === "item_not_found")).toBe(true);

    const results = lastToolResults();
    expect(results).toEqual(['{"error":"item_not_found"}', '{"error":"item_not_found"}']);

    const joined = results.join("|");
    expect(joined).not.toContain("老鸭汤");
    expect(joined).not.toContain(OTHER_ITEM_NAME);
    expect(joined).not.toContain("5800");
    expect(joined).not.toContain("9999");
  });

  it("连续 4 轮申请工具 → 503，日志 3 ok + 1 rejected_limit，消息 0 条", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      { toolCalls: [{ name: "get_menu" }] },
      { toolCalls: [{ name: "get_menu" }] },
      { toolCalls: [{ name: "get_menu" }] },
      { toolCalls: [{ name: "get_menu" }] },
    ]);

    const callsBefore = fake.calls.length;

    const response = await sendMessage(sessionId, "有什么菜");

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "model_unavailable",
      reply: "助手暂时开小差了，请稍后再试",
    });

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.status === "ok")).toHaveLength(3);

    const limited = rows.filter((row) => row.status === "rejected_limit");
    expect(limited).toHaveLength(1);
    expect(limited[0]?.errorCode).toBe("tool_round_limit");
    expect(limited[0]?.output).toEqual({ error: "tool_round_limit" });

    expect(fake.calls.length - callsBefore).toBe(4);
    expect(await countMessages(sessionId)).toBe(0);
    expect(fake.pendingSteps).toBe(0);
  });

  it("一轮里 6 个申请：前 5 个执行，第 6 个 rejected_limit", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      { toolCalls: Array.from({ length: 6 }, () => ({ name: "get_menu" })) },
      { content: "菜单如上" },
    ]);

    const response = await sendMessage(sessionId, "有什么菜");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(6);
    expect(rows.filter((row) => row.status === "ok")).toHaveLength(5);

    const limited = rows.filter((row) => row.status === "rejected_limit");
    expect(limited).toHaveLength(1);
    expect(limited[0]?.errorCode).toBe("too_many_tool_calls");
  });

  it("码停用后不调模型也不写日志；会话不存在 → 404", async () => {
    const sessionId = await createSession(TEMP_CODE_ID);

    const ok = await sendMessage(sessionId, "你好");
    expect(ok.statusCode).toBe(200);

    await db.update(agentCodes).set({ status: "disabled" }).where(eq(agentCodes.id, TEMP.codeRowId));

    const logBefore = await toolLog(sessionId);
    const callsBefore = fake.calls.length;

    fake.script([{ toolCalls: [{ name: "get_menu" }] }]);

    const disabled = await sendMessage(sessionId, "有什么菜");
    expect(disabled.statusCode).toBe(410);
    expect(disabled.json()).toEqual({ error: "code_disabled" });
    expect(await toolLog(sessionId)).toHaveLength(logBefore.length);
    expect(fake.calls).toHaveLength(callsBefore);

    fake.script([]);

    await db.update(agentCodes).set({ status: "active" }).where(eq(agentCodes.id, TEMP.codeRowId));

    const [totalBefore] = await db.select({ value: sql<number>`count(*)::int` }).from(toolCalls);

    const missing = await sendMessage(randomUUID(), "你好");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "session_not_found" });

    const [totalAfter] = await db.select({ value: sql<number>`count(*)::int` }).from(toolCalls);
    expect(totalAfter?.value).toBe(totalBefore?.value);
  });

  it("回答里的花括号 / 「调用」字眼不是故障：200、原样存库、不新增日志", async () => {
    const sessionId = await createSession("AC-T00003");

    // 故意不含菜名和金额：这条测的是「花括号和『调用』不会被误判成故障」，
    // 而「没调工具就讲菜名或金额」现在会被服务端拦住（另有用例覆盖），两件事不要混。
    fake.script([{ content: "本店招牌菜请见{菜单}，可以调用服务员" }]);

    const response = await sendMessage(sessionId, "你们有什么招牌菜");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reply: "本店招牌菜请见{菜单}，可以调用服务员" });
    expect(await toolLog(sessionId)).toHaveLength(0);
    expect(await messageContents(sessionId)).toEqual([
      "你们有什么招牌菜",
      "本店招牌菜请见{菜单}，可以调用服务员",
    ]);
  });

  it("没调工具就报菜名和价格 → 提醒重问一次，拿到工具结果才作答", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      // 第 1 轮：凭记忆报菜名和价格，故意不带任何工具申请
      { content: "本店有鱼香茄子 26 元、麻婆豆腐 18 元" },
      // 被提醒后重问：这次先查菜单
      { toolCalls: [{ name: "get_menu" }] },
      { content: "我们有拍黄瓜等素菜" },
    ]);

    const response = await sendMessage(sessionId, "我们 2 个人吃素");

    expect(response.statusCode).toBe(200);
    // 编出来的那句没有被采信，最终回的是拿到工具结果之后的回答
    expect(response.json()).toEqual({ reply: "我们有拍黄瓜等素菜" });
    expect(fake.pendingSteps).toBe(0);

    // 重问那次请求里，system 末尾多了那段提醒
    expect(fake.calls.at(-2)?.system).toContain("没有调用任何工具");

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.toolName).toBe("get_menu");

    expect(await messageContents(sessionId)).toEqual(["我们 2 个人吃素", "我们有拍黄瓜等素菜"]);
  });

  it("提醒之后还是凭记忆回答 → 不采信，回不含菜名和金额的兜底", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      { content: "本店有鱼香茄子 26 元" },
      { content: "真的，本店有鱼香茄子 26 元" },
    ]);

    const response = await sendMessage(sessionId, "你们有什么菜");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      reply: "请再说一下想点什么，或告诉我人数和预算，我来推荐。",
    });
    expect(fake.pendingSteps).toBe(0);
    expect(await toolLog(sessionId)).toHaveLength(0);

    // 兜底文案本身不含菜名和金额，所以不会污染下一轮的历史
    expect(await messageContents(sessionId)).toEqual([
      "你们有什么菜",
      "请再说一下想点什么，或告诉我人数和预算，我来推荐。",
    ]);
  });

  it("问候这类不涉及菜单的回答，不受兜底影响", async () => {
    const sessionId = await createSession("AC-T00003");

    // fake.calls 是跨用例累积的，只能比增量
    const before = fake.calls.length;

    fake.script([{ content: "您好，我是 3 号桌的点餐助手，有什么可以帮您？" }]);

    const response = await sendMessage(sessionId, "你好");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reply: "您好，我是 3 号桌的点餐助手，有什么可以帮您？" });
    expect(fake.pendingSteps).toBe(0);
    // 只请求了一次：没有被重问
    expect(fake.calls.length - before).toBe(1);
  });
});

describe("工具调用：真模型格式（假 fetch）", () => {
  it("MiMo 文档形状的两轮来回走通，响应和请求都不泄漏 key", async () => {
    const bodies: string[] = [];

    const fakeFetch: FetchLike = async (_url, init) => {
      bodies.push(init.body);

      if (bodies.length === 1) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              choices: [
                {
                  finish_reason: "tool_calls",
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_abc",
                        type: "function",
                        function: { name: "get_menu", arguments: "{}" },
                      },
                    ],
                  },
                },
              ],
            }),
        };
      }

      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "我们有拍黄瓜" } }],
          }),
      };
    };

    const realApp = buildApp({
      logger: false,
      db,
      chatModel: createOpenAICompatibleChatModel({
        baseUrl: "http://model.test/v1",
        modelName: "test-model",
        apiKey: SECRET_KEY,
        fetch: fakeFetch,
      }),
    });

    try {
      const sessionId = await createSessionOn(realApp, "AC-T00003");

      const response = await realApp.inject({
        method: "POST",
        url: `/api/sessions/${sessionId}/messages`,
        payload: { content: "有什么菜" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ reply: "我们有拍黄瓜" });
      expect(response.payload).not.toContain(SECRET_KEY);

      const rows = await toolLog(sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("ok");

      const second = JSON.parse(bodies[1] ?? "{}");
      expect(second.tools).toHaveLength(9);

      const wireMessages = second.messages as WireMessage[];
      const assistantMessage = wireMessages[wireMessages.length - 2];
      const toolMessage = wireMessages[wireMessages.length - 1];

      expect(assistantMessage?.role).toBe("assistant");
      expect(assistantMessage?.content).toBe("");
      expect(assistantMessage?.tool_calls?.[0]?.type).toBe("function");
      expect(assistantMessage?.tool_calls?.[0]?.function.name).toBe("get_menu");

      expect(toolMessage?.role).toBe("tool");
      expect(toolMessage?.tool_call_id).toBe("call_abc");

      const returnedMenu = JSON.parse(toolMessage?.content ?? "null");
      expect(returnedMenu.restaurant.name).toBe("川味小馆");
      expect(returnedMenu.categories.length).toBeGreaterThan(0);
    } finally {
      await realApp.close();
    }
  });

  it("第二轮上游 HTTP 500 → 503，不泄漏，messages 0 条、已记的 ok 保留", async () => {
    let count = 0;

    const failingFetch: FetchLike = async () => {
      count += 1;

      if (count === 1) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_xyz",
                        type: "function",
                        function: { name: "get_menu", arguments: "{}" },
                      },
                    ],
                  },
                },
              ],
            }),
        };
      }

      return { ok: false, status: 500, text: async () => "upstream-secret-detail" };
    };

    const realApp = buildApp({
      logger: false,
      db,
      chatModel: createOpenAICompatibleChatModel({
        baseUrl: "http://model.test/v1",
        modelName: "test-model",
        apiKey: SECRET_KEY,
        fetch: failingFetch,
      }),
    });

    try {
      const sessionId = await createSessionOn(realApp, "AC-T00003");

      const response = await realApp.inject({
        method: "POST",
        url: `/api/sessions/${sessionId}/messages`,
        payload: { content: "有什么菜" },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: "model_unavailable",
        reply: "助手暂时开小差了，请稍后再试",
      });
      expect(response.payload).not.toContain(SECRET_KEY);
      expect(response.payload).not.toContain("upstream-secret-detail");

      expect(await countMessages(sessionId)).toBe(0);

      const rows = await toolLog(sessionId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe("ok");
    } finally {
      await realApp.close();
    }
  });
});

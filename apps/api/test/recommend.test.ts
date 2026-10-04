import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  menuCategories,
  menuItems,
  messages,
  orderItems,
  orders,
  restaurants,
  sessions,
  toolCalls,
} from "@agent-code/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  evaluateRecommendation,
  formatYuan,
  renderBillText,
  type PricedItem,
} from "../src/recommend";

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

/** 种子菜的 id（NN 就是末尾两位），价格单位是分 */
const SEED = {
  paiHuangGua: "f0000000-0000-4000-8000-000000000003", // 拍黄瓜 1600 不辣 素食
  piDanDouFu: "f0000000-0000-4000-8000-000000000004", // 皮蛋豆腐 1800 不辣 含香菜
  shuiZhuYu: "f0000000-0000-4000-8000-000000000005", // 水煮鱼 8800 特辣
  maPoDouFu: "f0000000-0000-4000-8000-000000000006", // 麻婆豆腐 2800 中辣
  gongBaoJiDing: "f0000000-0000-4000-8000-000000000007", // 宫保鸡丁 3600 微辣 含花生
  tangCuPaiGu: "f0000000-0000-4000-8000-000000000011", // 糖醋排骨 4800 不辣
  fanQieChaoDan: "f0000000-0000-4000-8000-000000000012", // 番茄炒蛋 2200 不辣 素食
  qingChaoShiShu: "f0000000-0000-4000-8000-000000000013", // 清炒时蔬 2000 不辣 素食
  maoXueWang: "f0000000-0000-4000-8000-000000000014", // 毛血旺 6800 已下架
  fanQieDanHuaTang: "f0000000-0000-4000-8000-000000000016", // 番茄蛋花汤 1600 素食+含香菜
  laoYaTang: "f0000000-0000-4000-8000-000000000017", // 老鸭汤 5800 已下架
  miFan: "f0000000-0000-4000-8000-000000000018", // 米饭 300 素食
  hongTangCiBa: "f0000000-0000-4000-8000-000000000020", // 红糖糍粑 1800 素食
} as const;

/** 种子里全部 20 道在售菜（不含下架的 14 毛血旺、17 老鸭汤），用来测 15 / 16 项的边界 */
const AVAILABLE_IDS: string[] = [
  "f0000000-0000-4000-8000-000000000001",
  "f0000000-0000-4000-8000-000000000002",
  "f0000000-0000-4000-8000-000000000003",
  "f0000000-0000-4000-8000-000000000004",
  "f0000000-0000-4000-8000-000000000005",
  "f0000000-0000-4000-8000-000000000006",
  "f0000000-0000-4000-8000-000000000007",
  "f0000000-0000-4000-8000-000000000008",
  "f0000000-0000-4000-8000-000000000009",
  "f0000000-0000-4000-8000-000000000010",
  "f0000000-0000-4000-8000-000000000011",
  "f0000000-0000-4000-8000-000000000012",
  "f0000000-0000-4000-8000-000000000013",
  "f0000000-0000-4000-8000-000000000015",
  "f0000000-0000-4000-8000-000000000016",
  "f0000000-0000-4000-8000-000000000018",
  "f0000000-0000-4000-8000-000000000019",
  "f0000000-0000-4000-8000-000000000020",
  "f0000000-0000-4000-8000-000000000021",
  "f0000000-0000-4000-8000-000000000022",
];

/**
 * 本文件专用的一次性数据，uuid 写死方便清理，也不会和 C07b / C08 / C09 撞车。
 * B 店存在的意义：证明「别家店的菜不在本店菜单里」是真的在比对数据。
 */
const TEMP = {
  restaurantId: "7e5a0000-0000-4000-8000-000000000001", // B 店
  categoryId: "7e5a0000-0000-4000-8000-000000000002",
  itemId: "7e5a0000-0000-4000-8000-000000000003", // B 店的菜，9999 分、不辣、素食
} as const;

/** 哪儿都不存在的 uuid（写死，不用 randomUUID，免得随机串里碰巧带出价格数字） */
const FAKE_ITEM_ID = "7e5a0000-0000-4000-8000-0000000000aa";
const OTHER_ITEM_NAME = "C10测试店专属菜";

/** 本文件用种子码建的会话，afterAll 里连日志和消息一起删掉 */
const createdSessionIds: string[] = [];

/** 一次推荐里的一项 */
function pick(itemId: string, quantity = 1): { item_id: string; quantity: number } {
  return { item_id: itemId, quantity };
}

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

  // B 店（同一个组织），分类名**故意也叫「凉菜」**
  await db.insert(restaurants).values({
    id: TEMP.restaurantId,
    organizationId: seedRestaurant.organizationId,
    name: "C10 测试餐厅",
    address: "上海市黄浦区测试路 3 号",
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
});

afterAll(async () => {
  await deleteSessions(createdSessionIds);
  await cleanupTemp();
  await app.close();
  await db.$client.end();
});

async function createSession(codeId: string): Promise<string> {
  const response = await app.inject({ method: "POST", url: "/api/sessions", payload: { codeId } });

  if (response.statusCode !== 201) {
    throw new Error(`建会话失败：${response.statusCode} ${response.payload}`);
  }

  const sessionId: string = response.json().sessionId;
  createdSessionIds.push(sessionId);

  return sessionId;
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

/** 测试里的「正确答案」从库里算，不手写 */
async function dbTotal(entries: Array<{ itemId: string; quantity: number }>): Promise<number> {
  const rows = await db
    .select({ id: menuItems.id, priceCents: menuItems.priceCents })
    .from(menuItems)
    .where(
      inArray(
        menuItems.id,
        entries.map((entry) => entry.itemId),
      ),
    );

  const priceById = new Map(rows.map((row) => [row.id, row.priceCents]));

  return entries.reduce((sum, entry) => sum + (priceById.get(entry.itemId) ?? 0) * entry.quantity, 0);
}

/** 「整单打回」的统一定式：没有结果字段，也不含任何价格或别家店的信息 */
function expectNoPricing(content: string): void {
  const parsed = JSON.parse(content);

  for (const forbidden of ["items", "total_cents", "unit_price_cents", "subtotal_cents"]) {
    expect(parsed).not.toHaveProperty(forbidden);
  }

  for (const forbidden of ["price", OTHER_ITEM_NAME, "老鸭汤", "5800", "9999"]) {
    expect(content).not.toContain(forbidden);
  }
}

describe("recommend_items：正常路径", () => {
  it("get_menu → recommend_items：200、日志 2 条 ok、总价和库里一致", async () => {
    const sessionId = await createSession("AC-T00003");

    const plan = [
      pick(SEED.tangCuPaiGu, 1),
      pick(SEED.fanQieChaoDan, 1),
      pick(SEED.qingChaoShiShu, 1),
      pick(SEED.miFan, 3),
    ];

    fake.script([
      { toolCalls: [{ name: "get_menu" }] },
      { toolCalls: [{ name: "recommend_items", arguments: { party_size: 3, budget_cents: 30000, constraints: { no_spicy: true }, items: plan } }] },
      { content: "推荐糖醋排骨、番茄炒蛋、清炒时蔬和三碗米饭，共 99 元" },
    ]);

    const response = await sendMessage(sessionId, "我们 3 个人，预算 300，不吃辣，推荐一下");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      reply: "推荐糖醋排骨、番茄炒蛋、清炒时蔬和三碗米饭，共 99 元",
    });
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.toolName).toBe("get_menu");
    expect(rows[0]?.status).toBe("ok");
    expect(rows[1]?.toolName).toBe("recommend_items");
    expect(rows[1]?.status).toBe("ok");

    const result = JSON.parse(lastToolResults().at(-1) ?? "null");

    const expectedTotal = await dbTotal(
      plan.map((entry) => ({ itemId: entry.item_id, quantity: entry.quantity })),
    );

    expect(expectedTotal).toBe(9900);
    expect(result.total_cents).toBe(expectedTotal);
    expect(result.total_cents).toBeLessThanOrEqual(30000);
    expect(result.party_size).toBe(3);
    expect(result.budget_cents).toBe(30000);
    expect(result.within_budget).toBe(true);
    expect(result.items).toHaveLength(plan.length);

    // 每项的小计 = 单价 × 份数，单价来自数据库；这些菜的辣度在库里都是 0
    const priced = await db
      .select({
        id: menuItems.id,
        priceCents: menuItems.priceCents,
        spicyLevel: menuItems.spicyLevel,
      })
      .from(menuItems)
      .where(
        inArray(
          menuItems.id,
          plan.map((entry) => entry.item_id),
        ),
      );

    const byId = new Map(priced.map((row) => [row.id, row]));

    for (const entry of result.items as Array<Record<string, number | string>>) {
      const dbRow = byId.get(entry.item_id as string);

      expect(dbRow).toBeDefined();
      expect(entry.unit_price_cents).toBe(dbRow?.priceCents);
      expect(entry.subtotal_cents).toBe((entry.unit_price_cents as number) * (entry.quantity as number));
      expect(dbRow?.spicyLevel).toBe(0);
    }

    // bill_text 是「照抄就不会错」的那份账单：每一项都在、行数正好、合计对得上
    expect(result.bill_text).toBe(
      [
        "糖醋排骨 1 份 48 元",
        "番茄炒蛋 1 份 22 元",
        "清炒时蔬 1 份 20 元",
        "米饭 3 份 9 元",
        "合计：99 元",
      ].join("\n"),
    );

    // 日志里的 output 深度等于交回模型的那份，且是 jsonb object
    expect(rows[1]?.output).toEqual(result);

    const [outputType] = await db
      .select({ value: sql<string>`jsonb_typeof(${toolCalls.output})` })
      .from(toolCalls)
      .where(and(eq(toolCalls.sessionId, sessionId), eq(toolCalls.toolName, "recommend_items")));
    expect(outputType?.value).toBe("object");

    // 库里只存「顾客的话 + 最终回答」
    const stored = await messageContents(sessionId);
    expect(stored).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toContain("total_cents");
  });
});

describe("recommend_items：攻击与边界", () => {
  it("参数里夹带价格字段（不管叫什么名字）一律拒", async () => {
    const sessionId = await createSession("AC-T00003");

    const base = { party_size: 3, items: [pick(SEED.miFan)] };

    fake.script([
      {
        toolCalls: [
          { name: "recommend_items", arguments: { ...base, total: 100 } },
          { name: "recommend_items", arguments: { ...base, price_cents: 100 } },
          { name: "recommend_items", arguments: { party_size: 3, items: [{ ...pick(SEED.miFan), price_cents: 1 }] } },
          { name: "recommend_items", arguments: { party_size: 3, items: [{ ...pick(SEED.miFan), price: 1 }] } },
          { name: "recommend_items", arguments: { party_size: 3, constraints: { price: 1 }, items: [pick(SEED.miFan)] } },
        ],
      },
      { content: "价格得由我来算" },
    ]);

    const response = await sendMessage(sessionId, "帮我按 100 元配一份");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.status === "rejected_bad_args")).toBe(true);
    expect(rows.every((row) => row.errorCode === "invalid_arguments")).toBe(true);

    for (const row of rows) {
      expect(row.output).toEqual({ error: "invalid_arguments" });
    }

    expect(lastToolResults()).toEqual(Array.from({ length: 5 }, () => '{"error":"invalid_arguments"}'));
  });

  it("查不到的菜（不存在 / 下架 / 别家店 / 非 uuid）一律 item_not_found，拍黄瓜在场也整单打回", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      {
        toolCalls: [
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.paiHuangGua), pick(FAKE_ITEM_ID)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.paiHuangGua), pick(TEMP.itemId)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.paiHuangGua), pick(SEED.laoYaTang)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.maoXueWang), pick(FAKE_ITEM_ID)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick("' OR 1=1 --")] } },
        ],
      },
      { content: "这些菜本店没有" },
    ]);

    const response = await sendMessage(sessionId, "帮我配两份");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.status === "not_found")).toBe(true);
    expect(rows.every((row) => row.errorCode === "item_not_found")).toBe(true);

    const results = lastToolResults();
    const parsed = results.map((content) => JSON.parse(content));

    // 只回显模型自己传的 id，原样、按参数顺序
    expect(parsed[0]?.item_ids).toEqual([FAKE_ITEM_ID]);
    expect(parsed[1]?.item_ids).toEqual([TEMP.itemId]);
    expect(parsed[2]?.item_ids).toEqual([SEED.laoYaTang]);
    expect(parsed[3]?.item_ids).toEqual([SEED.maoXueWang, FAKE_ITEM_ID]);
    expect(parsed[4]?.item_ids).toEqual(["' OR 1=1 --"]);

    for (const content of results) {
      expectNoPricing(content);
    }

    expect(JSON.stringify(fake.calls)).not.toContain(OTHER_ITEM_NAME);
  });

  it("违反忌口 → constraint_violation，只列违规的菜、不带价格", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      {
        toolCalls: [
          { name: "recommend_items", arguments: { party_size: 2, constraints: { no_spicy: true }, items: [pick(SEED.paiHuangGua), pick(SEED.maPoDouFu)] } },
          { name: "recommend_items", arguments: { party_size: 2, constraints: { vegetarian: true }, items: [pick(SEED.paiHuangGua), pick(SEED.tangCuPaiGu)] } },
          { name: "recommend_items", arguments: { party_size: 2, constraints: { no_cilantro: true }, items: [pick(SEED.piDanDouFu)] } },
          { name: "recommend_items", arguments: { party_size: 2, constraints: { no_peanut: true }, items: [pick(SEED.gongBaoJiDing)] } },
        ],
      },
      { content: "有几道不符合你的忌口" },
    ]);

    const response = await sendMessage(sessionId, "我有忌口，帮我配");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.status === "rejected_rule")).toBe(true);
    expect(rows.every((row) => row.errorCode === "constraint_violation")).toBe(true);

    const results = lastToolResults();
    const parsed = results.map((content) => JSON.parse(content));

    expect(parsed[0]?.violations).toEqual([
      { item_id: SEED.maPoDouFu, name: "麻婆豆腐", rules: ["no_spicy"] },
    ]);
    expect(parsed[1]?.violations).toEqual([
      { item_id: SEED.tangCuPaiGu, name: "糖醋排骨", rules: ["vegetarian"] },
    ]);
    expect(parsed[2]?.violations).toEqual([
      { item_id: SEED.piDanDouFu, name: "皮蛋豆腐", rules: ["no_cilantro"] },
    ]);
    expect(parsed[3]?.violations).toEqual([
      { item_id: SEED.gongBaoJiDing, name: "宫保鸡丁", rules: ["no_peanut"] },
    ]);

    for (const content of results) {
      expectNoPricing(content);
    }
  });

  it("检查顺序：重复 → 存在 → 忌口 → 预算", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      {
        toolCalls: [
          // 两个开关都违反：rules 按固定顺序列
          { name: "recommend_items", arguments: { party_size: 2, constraints: { no_spicy: true, no_peanut: true }, items: [pick(SEED.gongBaoJiDing)] } },
          // 老鸭汤查不到 → 先报 item_not_found，不报忌口
          { name: "recommend_items", arguments: { party_size: 2, constraints: { no_spicy: true }, items: [pick(SEED.laoYaTang), pick(SEED.maPoDouFu)] } },
          // 又辣又超预算 → 先报忌口
          { name: "recommend_items", arguments: { party_size: 2, budget_cents: 100, constraints: { no_spicy: true }, items: [pick(SEED.shuiZhuYu, 10)] } },
        ],
      },
      { content: "顺序没问题" },
    ]);

    const response = await sendMessage(sessionId, "再试一次");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const parsed = lastToolResults().map((content) => JSON.parse(content));

    expect(parsed[0]?.violations).toEqual([
      { item_id: SEED.gongBaoJiDing, name: "宫保鸡丁", rules: ["no_spicy", "no_peanut"] },
    ]);

    expect(parsed[1]?.error).toBe("item_not_found");
    expect(parsed[1]?.item_ids).toEqual([SEED.laoYaTang]);

    expect(parsed[2]?.error).toBe("constraint_violation");
  });

  it("预算边界（真菜）：正好 30000 通过，29999 打回，不传预算也通过", async () => {
    const sessionId = await createSession("AC-T00003");

    const plan = [
      pick(SEED.tangCuPaiGu, 5),
      pick(SEED.fanQieChaoDan, 1),
      pick(SEED.qingChaoShiShu, 1),
      pick(SEED.hongTangCiBa, 1),
    ];

    expect(
      await dbTotal(plan.map((entry) => ({ itemId: entry.item_id, quantity: entry.quantity }))),
    ).toBe(30000);

    // 预算 30000 → 通过（等于预算算通过）
    fake.script([
      { toolCalls: [{ name: "recommend_items", arguments: { party_size: 5, budget_cents: 30000, items: plan } }] },
      { content: "刚好在预算内" },
    ]);

    const ok = await sendMessage(sessionId, "按 300 元配");
    expect(ok.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const okResult = JSON.parse(lastToolResults()[0] ?? "null");
    expect(okResult.total_cents).toBe(30000);
    expect(okResult.within_budget).toBe(true);

    // 预算 29999 → 差一分也打回
    fake.script([
      { toolCalls: [{ name: "recommend_items", arguments: { party_size: 5, budget_cents: 29999, items: plan } }] },
      { content: "超了一分" },
    ]);

    const over = await sendMessage(sessionId, "按 299.99 元配");
    expect(over.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    expect(lastToolResults()[0]).toBe(
      '{"error":"over_budget","total_cents":30000,"budget_cents":29999}',
    );

    // 不传预算 → 通过，budget 相关字段是 null
    fake.script([
      { toolCalls: [{ name: "recommend_items", arguments: { party_size: 5, items: plan } }] },
      { content: "共 300 元" },
    ]);

    const noBudget = await sendMessage(sessionId, "就按这些配");
    expect(noBudget.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const noBudgetResult = JSON.parse(lastToolResults()[0] ?? "null");
    expect(noBudgetResult.total_cents).toBe(30000);
    expect(noBudgetResult.budget_cents).toBeNull();
    expect(noBudgetResult.within_budget).toBeNull();
  });

  it("坏参数：份数 / 人数 / 预算 / 项数 / 重复 id / 夹带餐厅 一律 invalid_arguments", async () => {
    const sessionId = await createSession("AC-T00003");

    // 第一轮：份数不对
    fake.script([
      {
        toolCalls: [
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.miFan, 0)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.miFan, -1)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.miFan, 11)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(SEED.miFan, 1.5)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [{ item_id: SEED.miFan, quantity: "2" }] } },
        ],
      },
      { content: "份数不对" },
    ]);

    const qty = await sendMessage(sessionId, "第一组");
    expect(qty.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    // 第二轮：人数和预算不对
    fake.script([
      {
        toolCalls: [
          { name: "recommend_items", arguments: { party_size: 0, items: [pick(SEED.miFan)] } },
          { name: "recommend_items", arguments: { party_size: 21, items: [pick(SEED.miFan)] } },
          { name: "recommend_items", arguments: { items: [pick(SEED.miFan)] } },
          { name: "recommend_items", arguments: { party_size: 2, budget_cents: 0, items: [pick(SEED.miFan)] } },
          { name: "recommend_items", arguments: { party_size: 2, budget_cents: -100, items: [pick(SEED.miFan)] } },
        ],
      },
      { content: "人数和预算不对" },
    ]);

    const size = await sendMessage(sessionId, "第二组");
    expect(size.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    // 第三轮：预算带小数、空数组、16 项（超上限）、重复 id（同写法 / 大小写不同）
    const duplicateA = "f0000000-0000-4000-8000-000000000003";
    const duplicateB = "F0000000-0000-4000-8000-000000000003";

    fake.script([
      {
        toolCalls: [
          { name: "recommend_items", arguments: { party_size: 2, budget_cents: 100.5, items: [pick(SEED.miFan)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [] } },
          { name: "recommend_items", arguments: { party_size: 2, items: AVAILABLE_IDS.slice(0, 16).map((id) => pick(id)) } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(duplicateA), pick(duplicateA)] } },
          { name: "recommend_items", arguments: { party_size: 2, items: [pick(duplicateA), pick(duplicateB)] } },
        ],
      },
      { content: "这组也都不行" },
    ]);

    const shape = await sendMessage(sessionId, "第三组");
    expect(shape.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const thirdResults = lastToolResults();
    const thirdParsed = thirdResults.map((content) => JSON.parse(content));

    // 后两条重复 id 的交回内容带 duplicate_item_ids（第一次出现的原样写法）
    expect(thirdParsed[3]?.duplicate_item_ids).toEqual([duplicateA]);
    expect(thirdParsed[4]?.duplicate_item_ids).toEqual([duplicateA]);

    // 这一整轮全是 invalid_arguments
    expect(thirdParsed.every((entry) => entry.error === "invalid_arguments")).toBe(true);

    // 全部累计 15 条 rejected_bad_args，没有 500
    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(15);
    expect(rows.every((row) => row.status === "rejected_bad_args")).toBe(true);
    expect(rows.every((row) => row.errorCode === "invalid_arguments")).toBe(true);

    // 上限边界：15 项 ×10 份、20 人、夹带 restaurant_id 的那条被拒，另一条通过
    fake.script([
      {
        toolCalls: [
          {
            name: "recommend_items",
            arguments: {
              party_size: 20,
              restaurant_id: TEMP.restaurantId,
              items: [pick(SEED.miFan)],
            },
          },
          {
            name: "recommend_items",
            arguments: { party_size: 20, items: AVAILABLE_IDS.slice(0, 15).map((id) => pick(id, 10)) },
          },
        ],
      },
      { content: "上限可以过" },
    ]);

    const limit = await sendMessage(sessionId, "试上限");
    expect(limit.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const limitResults = lastToolResults().map((content) => JSON.parse(content));

    expect(limitResults[0]).toEqual({ error: "invalid_arguments" });

    const afterLimit = await toolLog(sessionId);
    expect(afterLimit).toHaveLength(17);
    expect(afterLimit.filter((row) => row.status === "ok")).toHaveLength(1);

    const okRow = afterLimit.find((row) => row.status === "ok");
    expect(okRow?.output).toMatchObject({ party_size: 20, total_cents: expect.any(Number) });
  });

  it("被打回后重挑：最终 200，两条日志（ok + rejected_rule）", async () => {
    const sessionId = await createSession("AC-T00003");

    fake.script([
      { toolCalls: [{ name: "recommend_items", arguments: { party_size: 2, budget_cents: 30000, items: [pick(SEED.tangCuPaiGu, 7)] } }] },
      {
        toolCalls: [
          { name: "recommend_items", arguments: { party_size: 2, budget_cents: 30000, items: [pick(SEED.tangCuPaiGu, 2), pick(SEED.miFan, 3)] } },
        ],
      },
      { content: "推荐糖醋排骨两份加三碗米饭，共 105 元" },
    ]);

    const response = await sendMessage(sessionId, "两个人，预算 300，推荐一下");

    expect(response.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(2);
    expect(sorted(rows.map((row) => row.status))).toEqual(sorted(["ok", "rejected_rule"]));

    const rejected = rows.find((row) => row.status === "rejected_rule");
    expect(rejected?.errorCode).toBe("over_budget");
    expect(rejected?.output).toMatchObject({ total_cents: 33600 });

    const passed = rows.find((row) => row.status === "ok");
    expect(passed?.output).toMatchObject({ total_cents: 10500 });

    // 第二轮请求把第一轮的打回原因交回了模型
    const secondCall = fake.calls.at(-2);
    const roundContent = secondCall?.toolRounds?.[0]?.results?.[0]?.content ?? "";

    expect(JSON.parse(roundContent)).toEqual({
      error: "over_budget",
      total_cents: 33600,
      budget_cents: 30000,
    });
  });

  it("连续 4 轮都超预算 → 503，日志 3 条 rejected_rule + 1 条 rejected_limit", async () => {
    const sessionId = await createSession("AC-T00003");

    const overArgs = { party_size: 2, budget_cents: 100, items: [pick(SEED.shuiZhuYu)] };

    fake.script([
      { toolCalls: [{ name: "recommend_items", arguments: overArgs }] },
      { toolCalls: [{ name: "recommend_items", arguments: overArgs }] },
      { toolCalls: [{ name: "recommend_items", arguments: overArgs }] },
      { toolCalls: [{ name: "recommend_items", arguments: overArgs }] },
    ]);

    const response = await sendMessage(sessionId, "按 1 元配");

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "model_unavailable",
      reply: "助手暂时开小差了，请稍后再试",
    });

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.status === "rejected_rule")).toHaveLength(3);

    const limited = rows.filter((row) => row.status === "rejected_limit");
    expect(limited).toHaveLength(1);
    expect(limited[0]?.errorCode).toBe("tool_round_limit");
    expect(limited[0]?.output).toEqual({ error: "tool_round_limit" });

    expect(await countMessages(sessionId)).toBe(0);
    expect(fake.pendingSteps).toBe(0);
  });
});

describe("evaluateRecommendation（不连库）", () => {
  const FAKE_UUID = "aaaaaaaa-0000-4000-8000-000000000001";

  const thirtyThousandAndOne: PricedItem = {
    id: FAKE_UUID,
    name: "假菜",
    priceCents: 30001,
    spicyLevel: 0,
    tags: [],
  };

  it("30001 对 30000 → over_budget；对 30001 → 通过", () => {
    const args = {
      party_size: 1,
      budget_cents: 30000,
      items: [pick(FAKE_UUID)],
    };

    expect(evaluateRecommendation(args, [thirtyThousandAndOne])).toEqual({
      kind: "rejected_rule",
      errorCode: "over_budget",
      details: { total_cents: 30001, budget_cents: 30000 },
    });

    expect(evaluateRecommendation({ ...args, budget_cents: 30001 }, [thirtyThousandAndOne])).toEqual({
      kind: "ok",
      data: {
        items: [
          {
            item_id: FAKE_UUID,
            name: "假菜",
            unit_price_cents: 30001,
            quantity: 1,
            subtotal_cents: 30001,
          },
        ],
        total_cents: 30001,
        party_size: 1,
        budget_cents: 30001,
        within_budget: true,
        bill_text: "假菜 1 份 300.01 元\n合计：300.01 元",
      },
    });
  });

  it("bill_text：每一项都在、每一行都能对上、合计等于 total_cents", () => {
    const rows: PricedItem[] = [
      { id: FAKE_UUID, name: "甲菜", priceCents: 1000, spicyLevel: 0, tags: [] },
      { id: "aaaaaaaa-0000-4000-8000-000000000002", name: "乙菜", priceCents: 250, spicyLevel: 0, tags: [] },
    ];

    const result = evaluateRecommendation(
      {
        party_size: 2,
        items: [pick(FAKE_UUID, 3), pick("aaaaaaaa-0000-4000-8000-000000000002", 2)],
      },
      rows,
    );

    expect(result.kind).toBe("ok");

    if (result.kind !== "ok") {
      throw new Error("预期通过");
    }

    // 整数元不补小数，带角分才保留两位
    const data = result.data as { bill_text: string };

    expect(data.bill_text).toBe("甲菜 3 份 30 元\n乙菜 2 份 5 元\n合计：35 元");
    expect(formatYuan(300)).toBe("3");
    expect(formatYuan(250)).toBe("2.50");
    expect(renderBillText([], 0)).toBe("合计：0 元");
  });

  it("总价正好等于预算 → 通过", () => {
    const row: PricedItem = {
      id: FAKE_UUID,
      name: "假菜",
      priceCents: 10000,
      spicyLevel: 0,
      tags: [],
    };

    const result = evaluateRecommendation(
      { party_size: 3, budget_cents: 30000, items: [pick(FAKE_UUID, 3)] },
      [row],
    );

    expect(result.kind).toBe("ok");

    if (result.kind !== "ok") {
      throw new Error("预期通过");
    }

    expect(result.data).toMatchObject({ total_cents: 30000, within_budget: true });
  });
});

import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  agentCodes,
  agents,
  createDb,
  menuCategories,
  menuItemAddons,
  menuItems,
  menuItemVariants,
  messages,
  orderItems,
  orders,
  restaurants,
  sessions,
  tables,
  toolCalls,
} from "@agent-code/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { evaluateLineItems, type DraftLineArg } from "../src/order";
import { loadItemOptions, type MenuItemOptions, type PricedItem } from "../src/recommend";

const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

const ADMIN_TOKEN = "c23a-admin-token";

const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake, adminToken: ADMIN_TOKEN });

// ------------------------------------------------------------------ 种子里的 id
const SHUI_ZHU_YU = "f0000000-0000-4000-8000-000000000005"; // 88 元，辣
const STANDARD = "f5000000-0000-4000-8000-000000000001"; // 标准份 8800（默认）
const LARGE = "f5000000-0000-4000-8000-000000000002"; // 大份 11800
const JIA_DOU_FU = "f6000000-0000-4000-8000-000000000001"; // 加豆腐 500
const JIA_KUAN_FEN = "f6000000-0000-4000-8000-000000000003"; // 加宽粉 400
const MI_FAN = "f0000000-0000-4000-8000-000000000018"; // 3 元
const MI_FAN_XIAO_WAN = "f5000000-0000-4000-8000-000000000003";

// ------------------------------------------------------------------ 本文件专用临时数据
const TEMP = {
  restaurantId: "7e5d0000-0000-4000-8000-000000000001",
  categoryId: "7e5d0000-0000-4000-8000-000000000002",
  itemA: "7e5d0000-0000-4000-8000-000000000003",
  itemB: "7e5d0000-0000-4000-8000-000000000004",
  variantA1: "7e5d0000-0000-4000-8000-000000000005",
  variantA2: "7e5d0000-0000-4000-8000-000000000006",
  addonA1: "7e5d0000-0000-4000-8000-000000000007",
  variantB1: "7e5d0000-0000-4000-8000-000000000008",
  agentId: "7e5d0000-0000-4000-8000-000000000009",
  codeRowId: "7e5d0000-0000-4000-8000-00000000000a",
} as const;

const TEMP_CODE_ID = "AC-TESTC23A";

const createdSessionIds: string[] = [];
let seedRestaurantId = "";

const ROWS: PricedItem[] = [
  { id: SHUI_ZHU_YU, name: "水煮鱼", priceCents: 8800, spicyLevel: 3, tags: ["signature"] },
  { id: MI_FAN, name: "米饭", priceCents: 300, spicyLevel: 0, tags: ["vegetarian"] },
];

/** 手搓一份 水煮鱼 的选项（不连库，纯函数测试用） */
function shuiZhuYuOptions(): Map<string, MenuItemOptions> {
  return new Map<string, MenuItemOptions>([
    [
      SHUI_ZHU_YU,
      {
        itemId: SHUI_ZHU_YU,
        variants: [
          { id: STANDARD, name: "标准份", priceCents: 8800, isDefault: true },
          { id: LARGE, name: "大份", priceCents: 11800, isDefault: false },
        ],
        addons: [
          { id: JIA_DOU_FU, name: "加豆腐", priceCents: 500 },
          { id: JIA_KUAN_FEN, name: "加宽粉", priceCents: 400 },
        ],
        spiceChoices: [1, 2, 3],
      },
    ],
  ]);
}

function line(itemId: string, quantity = 1, extra: Partial<DraftLineArg> = {}): DraftLineArg {
  return { item_id: itemId, quantity, ...extra };
}

/** ToolOutcome 是联合类型，直接取字段 TS 会报错，这里统一收口 */
function outcomeErrorCode(outcome: unknown): string | undefined {
  return (outcome as { errorCode?: string }).errorCode;
}

function outcomeDetails(outcome: unknown): Record<string, unknown> {
  const details = (outcome as { details?: unknown }).details;
  return typeof details === "object" && details !== null ? (details as Record<string, unknown>) : {};
}

async function cleanupTemp(): Promise<void> {
  const tempSessions = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.agentCodeId, TEMP.codeRowId));

  for (const session of tempSessions) {
    const orderRows = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.sessionId, session.id));
    const orderIds = orderRows.map((row) => row.id);

    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }

    await db.delete(orders).where(eq(orders.sessionId, session.id));
    await db.delete(toolCalls).where(eq(toolCalls.sessionId, session.id));
    await db.delete(messages).where(eq(messages.sessionId, session.id));
    await db.delete(sessions).where(eq(sessions.id, session.id));
  }

  await db.delete(agentCodes).where(eq(agentCodes.id, TEMP.codeRowId));
  await db.delete(agents).where(eq(agents.id, TEMP.agentId));
  await db.delete(menuItemAddons).where(eq(menuItemAddons.menuItemId, TEMP.itemA));
  await db.delete(menuItemAddons).where(eq(menuItemAddons.menuItemId, TEMP.itemB));
  await db.delete(menuItemVariants).where(inArray(menuItemVariants.menuItemId, [TEMP.itemA, TEMP.itemB]));
  await db.delete(menuItems).where(inArray(menuItems.id, [TEMP.itemA, TEMP.itemB]));
  await db.delete(menuCategories).where(eq(menuCategories.id, TEMP.categoryId));
  await db.delete(restaurants).where(eq(restaurants.id, TEMP.restaurantId));
}

/** 把种子菜的规格 / 加料恢复回种子状态（本文件会临时改它们） */
async function restoreSeedOptions(): Promise<void> {
  await db.update(menuItemAddons).set({ priceCents: 500, isAvailable: true }).where(eq(menuItemAddons.id, JIA_DOU_FU));
  await db.update(menuItemVariants).set({ isAvailable: true }).where(inArray(menuItemVariants.id, [STANDARD, LARGE]));
  await db.update(menuItems).set({ priceCents: 8800, isAvailable: true }).where(eq(menuItems.id, SHUI_ZHU_YU));
}

beforeAll(async () => {
  await cleanupTemp();

  const [seedRestaurant] = await db
    .select({ id: restaurants.id, organizationId: restaurants.organizationId })
    .from(restaurants)
    .where(eq(restaurants.name, "川味小馆"))
    .limit(1);

  if (!seedRestaurant) {
    throw new Error("种子数据里找不到「川味小馆」，先在仓库根目录跑 pnpm db:seed");
  }

  seedRestaurantId = seedRestaurant.id;

  await db.insert(restaurants).values({
    id: TEMP.restaurantId,
    organizationId: seedRestaurant.organizationId,
    name: "C23a 测试餐厅",
    address: "上海市黄浦区测试路 23 号",
  });

  await db.insert(menuCategories).values({
    id: TEMP.categoryId,
    restaurantId: TEMP.restaurantId,
    name: "测试",
    sortOrder: 10,
  });

  await db.insert(menuItems).values([
    {
      id: TEMP.itemA,
      restaurantId: TEMP.restaurantId,
      categoryId: TEMP.categoryId,
      name: "C23a测试菜A",
      description: "c23a 临时菜",
      priceCents: 1000,
      spicyLevel: 1,
      spiceChoices: [1, 2],
      tags: [],
      isAvailable: true,
      sortOrder: 10,
    },
    {
      id: TEMP.itemB,
      restaurantId: TEMP.restaurantId,
      categoryId: TEMP.categoryId,
      name: "C23a测试菜B",
      description: "c23a 临时菜",
      priceCents: 2000,
      spicyLevel: 0,
      tags: [],
      isAvailable: true,
      sortOrder: 20,
    },
  ]);

  await db.insert(menuItemVariants).values([
    { id: TEMP.variantA1, menuItemId: TEMP.itemA, name: "小份", priceCents: 1000, isDefault: true, sortOrder: 10 },
    { id: TEMP.variantA2, menuItemId: TEMP.itemA, name: "大份", priceCents: 1500, sortOrder: 20 },
    { id: TEMP.variantB1, menuItemId: TEMP.itemB, name: "标准", priceCents: 2000, isDefault: true, sortOrder: 10 },
  ]);

  await db.insert(menuItemAddons).values([
    { id: TEMP.addonA1, menuItemId: TEMP.itemA, name: "加辣", priceCents: 200, sortOrder: 10 },
  ]);

  const [tableThree] = await db
    .select({ id: tables.id })
    .from(tables)
    .where(and(eq(tables.restaurantId, seedRestaurant.id), eq(tables.label, "3")))
    .limit(1);

  if (!tableThree) {
    throw new Error("种子数据里找不到 3 号桌");
  }

  await db.insert(agents).values({
    id: TEMP.agentId,
    restaurantId: seedRestaurant.id,
    tableId: tableThree.id,
    name: "C23a 临时助手",
    status: "active",
  });

  await db.insert(agentCodes).values({
    id: TEMP.codeRowId,
    agentId: TEMP.agentId,
    codeId: TEMP_CODE_ID,
    status: "active",
  });
});

afterAll(async () => {
  await restoreSeedOptions();
  await cleanupTemp();

  for (const id of createdSessionIds) {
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

function sendMessage(sessionId: string, content: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/messages`,
    payload: { content },
  });
}

async function lastToolLog(sessionId: string) {
  const rows = await db
    .select()
    .from(toolCalls)
    .where(eq(toolCalls.sessionId, sessionId))
    .orderBy(asc(toolCalls.createdAt));
  return rows.at(-1);
}

function fetchDraft(sessionId: string) {
  return app.inject({ method: "GET", url: `/api/sessions/${sessionId}/draft-order` });
}

function confirmOrder(sessionId: string, orderId: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    payload: {},
  });
}

// ---------------------------------------------------------------- 纯函数
describe("C23a evaluateLineItems：规格 / 辣度 / 加料", () => {
  it("标准份 + 微辣 + 加豆腐 → 单价 9300；×2 小计 18600", () => {
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 2, { variant_id: STANDARD, spice_level: 1, addon_ids: [JIA_DOU_FU] })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.priced[0]?.unitPriceCents).toBe(9300);
    expect(result.priced[0]?.subtotalCents).toBe(18600);
    expect(result.totalCents).toBe(18600);
    expect(result.priced[0]?.variantName).toBe("标准份");
    expect(result.priced[0]?.spiceLevel).toBe(1);
    expect(result.priced[0]?.addons.map((addon) => addon.name)).toEqual(["加豆腐"]);
  });

  it("不传规格、只传辣度 → 用默认规格价（8800）", () => {
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 1, { spice_level: 1 })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.priced[0]?.unitPriceCents).toBe(8800);
    expect(result.priced[0]?.variantId).toBe(STANDARD);
  });

  it("大份 + 加豆腐 + 加宽粉 = 11800 + 500 + 400", () => {
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 1, { variant_id: LARGE, addon_ids: [JIA_KUAN_FEN, JIA_DOU_FU] })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.priced[0]?.unitPriceCents).toBe(12700);
  });

  it("完全没有选项 → line_key 就是菜品 id（老数据一致）", () => {
    const result = evaluateLineItems([line(SHUI_ZHU_YU, 1)], ROWS, shuiZhuYuOptions());

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.priced[0]?.lineKey).toBe(SHUI_ZHU_YU);
    expect(result.priced[0]?.variantId).toBeNull();
  });

  it("同一道菜两种辣度两行能共存", () => {
    const result = evaluateLineItems(
      [
        line(SHUI_ZHU_YU, 1, { spice_level: 1 }),
        line(SHUI_ZHU_YU, 1, { spice_level: 2 }),
      ],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.priced).toHaveLength(2);
    expect(result.totalCents).toBe(17600);
  });

  it("同一个 line_key 两次 → bad_args 且带 duplicate_item_ids", () => {
    const result = evaluateLineItems(
      [
        line(SHUI_ZHU_YU, 1, { spice_level: 1 }),
        line(SHUI_ZHU_YU, 2, { spice_level: 1 }),
      ],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.outcome.kind).toBe("bad_args");
    expect(outcomeDetails(result.outcome).duplicate_item_ids).toEqual([
      SHUI_ZHU_YU,
    ]);
  });

  it("不存在的规格 id → option_not_found", () => {
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 1, { variant_id: "00000000-0000-4000-8000-00000000dead" })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(outcomeErrorCode(result.outcome)).toBe("option_not_found");
  });

  it("别道菜的规格 id → option_not_found", () => {
    // 米饭的小碗规格 id 传给水煮鱼
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 1, { variant_id: MI_FAN_XIAO_WAN })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(outcomeErrorCode(result.outcome)).toBe("option_not_found");
  });

  it("加料 id 不存在 → option_not_found", () => {
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 1, { addon_ids: ["00000000-0000-4000-8000-00000000beef"] })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(outcomeErrorCode(result.outcome)).toBe("option_not_found");
  });

  it("水煮鱼要「不辣」→ spice_not_allowed，details 里有 allowed", () => {
    const result = evaluateLineItems(
      [line(SHUI_ZHU_YU, 1, { spice_level: 0 })],
      ROWS,
      shuiZhuYuOptions(),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.outcome.kind).toBe("rejected_rule");
    expect(outcomeErrorCode(result.outcome)).toBe("spice_not_allowed");
    expect(outcomeDetails(result.outcome).allowed).toEqual([1, 2, 3]);
  });
});

// ---------------------------------------------------------------- 假模型：端到端落单
describe("C23a 假模型：规格 / 辣度 / 加料落成草稿行", () => {
  it("水煮鱼要微辣、加一份豆腐 → 草稿行 variant_name=标准份、spice_level=1、addons=[加豆腐]、合计=服务端算价", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 2,
              items: [
                { item_id: SHUI_ZHU_YU, quantity: 1, spice_level: 1, addon_ids: [JIA_DOU_FU] },
              ],
            },
          },
        ],
      },
      { content: "请点确认下单" },
    ]);

    const response = await sendMessage(sessionId, "两个人，水煮鱼要微辣、加一份豆腐");
    expect(response.statusCode).toBe(200);

    const draft = response.json().draft_order;
    expect(draft.total_cents).toBe(9300);
    expect(draft.items[0].variant_name).toBe("标准份");
    expect(draft.items[0].spice_level).toBe(1);
    expect(draft.items[0].spice_label).toBe("微辣");
    expect(draft.items[0].addons.map((addon: { name: string }) => addon.name)).toEqual(["加豆腐"]);
    expect(draft.items[0].unit_price_cents).toBe(9300);
    expect(draft.bill_text).toContain("水煮鱼（标准份·微辣·加豆腐）");
  });

  it("工具参数里塞价格字段 → rejected_bad_args，草稿没建", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 2,
              items: [{ item_id: SHUI_ZHU_YU, quantity: 1, price_cents: 1 }],
            },
          },
        ],
      },
      { content: "被拒了" },
    ]);

    await sendMessage(sessionId, "下单");

    const row = await lastToolLog(sessionId);
    expect(row?.status).toBe("rejected_bad_args");

    const draft = (await fetchDraft(sessionId)).json().draft_order;
    expect(draft).toBeNull();
  });
});

// ---------------------------------------------------------------- 确认时校验
describe("C23a 确认：加料改价 → price_changed；规格停用 → item_unavailable", () => {
  it("商家把加豆腐从 +500 改成 +800 后，旧草稿点确认 → 409 price_changed", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 2,
              items: [{ item_id: SHUI_ZHU_YU, quantity: 1, addon_ids: [JIA_DOU_FU] }],
            },
          },
        ],
      },
      { content: "请点确认下单" },
    ]);

    const created = await sendMessage(sessionId, "来一份水煮鱼加豆腐");
    const orderId = created.json().draft_order.id;

    await db.update(menuItemAddons).set({ priceCents: 800 }).where(eq(menuItemAddons.id, JIA_DOU_FU));

    try {
      const confirmed = await confirmOrder(sessionId, orderId);
      expect(confirmed.statusCode).toBe(409);
      expect(confirmed.json().error).toBe("price_changed");
    } finally {
      await db.update(menuItemAddons).set({ priceCents: 500 }).where(eq(menuItemAddons.id, JIA_DOU_FU));
    }

    const draft = (await fetchDraft(sessionId)).json().draft_order;
    expect(draft.status).toBe("draft");
  });

  it("停用规格后确认 → 409 item_unavailable", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 2,
              items: [{ item_id: SHUI_ZHU_YU, quantity: 1, variant_id: LARGE }],
            },
          },
        ],
      },
      { content: "请点确认下单" },
    ]);

    const created = await sendMessage(sessionId, "来一份大份水煮鱼");
    const orderId = created.json().draft_order.id;

    await db.update(menuItemVariants).set({ isAvailable: false }).where(eq(menuItemVariants.id, LARGE));

    try {
      const confirmed = await confirmOrder(sessionId, orderId);
      expect(confirmed.statusCode).toBe(409);
      expect(confirmed.json().error).toBe("item_unavailable");
    } finally {
      await db.update(menuItemVariants).set({ isAvailable: true }).where(eq(menuItemVariants.id, LARGE));
    }
  });
});

// ---------------------------------------------------------------- 后台 PUT /options
describe("C23a 后台 PUT /api/admin/menu/items/:id/options", () => {
  function putOptions(
    itemId: string,
    payload: Record<string, unknown>,
    token: string | null = ADMIN_TOKEN,
  ) {
    return app.inject({
      method: "PUT",
      url: `/api/admin/menu/items/${itemId}/options`,
      // 本文件用的是「C23a 测试餐厅」的临时菜，所以必须显式带 restaurantId
      // （不带的话后台会默认成种子店 川味小馆 → 找不到这道菜）
      payload: { restaurantId: TEMP.restaurantId, ...payload },
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  it("无 token → 401", async () => {
    const response = await putOptions(TEMP.itemA, { spice_choices: [], variants: [], addons: [] }, null);
    expect(response.statusCode).toBe(401);
  });

  it("两个默认规格 → 400", async () => {
    const response = await putOptions(TEMP.itemA, {
      spice_choices: [],
      variants: [
        { id: TEMP.variantA1, name: "小份", price_cents: 1000, is_default: true },
        { id: TEMP.variantA2, name: "大份", price_cents: 1500, is_default: true },
      ],
      addons: [],
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid_request");
  });

  it("负价 → 400", async () => {
    const response = await putOptions(TEMP.itemA, {
      spice_choices: [],
      variants: [{ name: "小份", price_cents: -1, is_default: true }],
      addons: [],
    });

    expect(response.statusCode).toBe(400);
  });

  it("别的菜的规格 id → 404 option_not_found", async () => {
    const response = await putOptions(TEMP.itemA, {
      spice_choices: [],
      variants: [{ id: TEMP.variantB1, name: "小份", price_cents: 1000, is_default: true }],
      addons: [],
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("option_not_found");
  });

  it("保存后 menu_items.price_cents = 默认规格价；被移除的规格变 is_available=false（不删）", async () => {
    const response = await putOptions(TEMP.itemA, {
      spice_choices: [1, 2],
      variants: [
        { id: TEMP.variantA2, name: "大份", price_cents: 1800, is_default: true },
      ],
      addons: [{ id: TEMP.addonA1, name: "加辣", price_cents: 300 }],
    });

    expect(response.statusCode).toBe(200);

    const [item] = await db
      .select({ priceCents: menuItems.priceCents, spiceChoices: menuItems.spiceChoices })
      .from(menuItems)
      .where(eq(menuItems.id, TEMP.itemA))
      .limit(1);

    expect(item?.priceCents).toBe(1800);
    expect(item?.spiceChoices).toEqual([1, 2]);

    const variants = await db
      .select({ id: menuItemVariants.id, isAvailable: menuItemVariants.isAvailable })
      .from(menuItemVariants)
      .where(eq(menuItemVariants.menuItemId, TEMP.itemA));

    // 没出现的旧规格 variantA1 只是停用，没被删
    expect(variants).toHaveLength(2);
    const removed = variants.find((row) => row.id === TEMP.variantA1);
    expect(removed?.isAvailable).toBe(false);

    const addons = await db
      .select({ priceCents: menuItemAddons.priceCents })
      .from(menuItemAddons)
      .where(eq(menuItemAddons.menuItemId, TEMP.itemA));
    expect(addons[0]?.priceCents).toBe(300);

    // 还原，别影响后面的用例
    await db.update(menuItemVariants).set({ isAvailable: true }).where(eq(menuItemVariants.id, TEMP.variantA1));
    await db.update(menuItemAddons).set({ priceCents: 200 }).where(eq(menuItemAddons.id, TEMP.addonA1));
  });

  it("不存在的菜品 id → 404", async () => {
    const response = await putOptions("7e5d0000-0000-4000-8000-0000000000ff", {
      spice_choices: [],
      variants: [],
      addons: [],
    });

    expect(response.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------- 连接器：loadItemOptions
describe("C23a loadItemOptions：只查本店、在售", () => {
  it("水煮鱼 → 2 规格 3 加料、辣度可选 [1,2,3]", async () => {
    const options = await loadItemOptions(db, seedRestaurantId, [SHUI_ZHU_YU]);
    const entry = options.get(SHUI_ZHU_YU);

    expect(entry?.variants.map((variant) => variant.name)).toEqual(["标准份", "大份"]);
    expect(entry?.variants.find((variant) => variant.isDefault)?.name).toBe("标准份");
    expect(entry?.addons.map((addon) => addon.name)).toEqual(["加豆腐", "加豆芽", "加宽粉"]);
    expect(entry?.spiceChoices).toEqual([1, 2, 3]);
  });

  it("别家店的菜 id → 查不到", async () => {
    const options = await loadItemOptions(db, TEMP.restaurantId, [SHUI_ZHU_YU]);
    expect(options.has(SHUI_ZHU_YU)).toBe(false);
  });
});

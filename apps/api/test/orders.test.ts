import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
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
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { evaluateLineItems } from "../src/order";
import { renderBillText, type PricedItem } from "../src/recommend";

const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake });

const SEED = {
  paiHuangGua: "f0000000-0000-4000-8000-000000000003", // 拍黄瓜 1600
  tangCuPaiGu: "f0000000-0000-4000-8000-000000000011", // 糖醋排骨 4800
  fanQieChaoDan: "f0000000-0000-4000-8000-000000000012", // 番茄炒蛋 2200
  qingChaoShiShu: "f0000000-0000-4000-8000-000000000013", // 清炒时蔬 2000
  maoXueWang: "f0000000-0000-4000-8000-000000000014", // 毛血旺 下架
  miFan: "f0000000-0000-4000-8000-000000000018", // 米饭 300
} as const;

const OTHER_ITEM_ID = "7e5a0000-0000-4000-8000-000000000003";
const FAKE_ITEM_ID = "7e5b0000-0000-4000-8000-0000000000aa";

const createdSessionIds: string[] = [];

function pick(itemId: string, quantity = 1): { item_id: string; quantity: number } {
  return { item_id: itemId, quantity };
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

async function restoreSeedMenuAndRestaurant(): Promise<void> {
  await db
    .update(menuItems)
    .set({ isAvailable: true, priceCents: 1600 })
    .where(eq(menuItems.id, SEED.paiHuangGua));
  await db
    .update(menuItems)
    .set({ isAvailable: true, priceCents: 300 })
    .where(eq(menuItems.id, SEED.miFan));
  await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.name, "川味小馆"));
}

afterAll(async () => {
  await restoreSeedMenuAndRestaurant();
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

function sendMessage(sessionId: string, content: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/messages`,
    payload: { content },
  });
}

function confirmOrder(
  sessionId: string,
  orderId: string,
  payload: Record<string, unknown> = {},
) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    payload,
  });
}

function getDraft(sessionId: string) {
  return app.inject({
    method: "GET",
    url: `/api/sessions/${sessionId}/draft-order`,
  });
}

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

async function countByStatus(sessionId: string, status: "draft" | "confirmed"): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, status)));

  return row?.value ?? 0;
}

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

const PLAN = [
  pick(SEED.tangCuPaiGu, 1),
  pick(SEED.fanQieChaoDan, 1),
  pick(SEED.qingChaoShiShu, 1),
  pick(SEED.miFan, 3),
];

describe("evaluateLineItems", () => {
  const rows: PricedItem[] = [
    { id: SEED.miFan, name: "米饭", priceCents: 300, spicyLevel: 0, tags: ["vegetarian"] },
    { id: SEED.paiHuangGua, name: "拍黄瓜", priceCents: 1600, spicyLevel: 0, tags: ["vegetarian"] },
  ];

  it("按库里的单价核算，不看调用方有没有想传价格", () => {
    const result = evaluateLineItems([pick(SEED.miFan, 2), pick(SEED.paiHuangGua, 1)], rows);

    expect(result.ok).toBe(true);

    if (!result.ok) {
      return;
    }

    expect(result.totalCents).toBe(2200);
  });

  it("重复 id → bad_args；查不到 → not_found", () => {
    const dup = evaluateLineItems([pick(SEED.miFan), pick(SEED.miFan.toUpperCase())], rows);
    expect(dup.ok).toBe(false);

    if (dup.ok) {
      return;
    }

    expect(dup.outcome.kind).toBe("bad_args");

    const missing = evaluateLineItems([pick(FAKE_ITEM_ID)], rows);
    expect(missing.ok).toBe(false);

    if (missing.ok) {
      return;
    }

    expect(missing.outcome.kind).toBe("not_found");
  });
});

describe("create_draft_order：正常路径", () => {
  it("模型建草稿 → 有 draft、没有 confirmed，价格和库里一致", async () => {
    const sessionId = await createSession();
    const expectedTotal = await dbTotal([
      { itemId: SEED.tangCuPaiGu, quantity: 1 },
      { itemId: SEED.fanQieChaoDan, quantity: 1 },
      { itemId: SEED.qingChaoShiShu, quantity: 1 },
      { itemId: SEED.miFan, quantity: 3 },
    ]);

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 3, items: PLAN } }] },
      { content: "请点确认下单" },
    ]);

    const response = await sendMessage(sessionId, "就这样，下单");

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.reply).toBe("请点确认下单");
    expect(body.draft_order.status).toBe("draft");
    expect(body.draft_order.total_cents).toBe(expectedTotal);
    expect(body.draft_order.bill_text).toBe(
      renderBillText(
        [
          { name: "糖醋排骨", quantity: 1, subtotalCents: 4800 },
          { name: "番茄炒蛋", quantity: 1, subtotalCents: 2200 },
          { name: "清炒时蔬", quantity: 1, subtotalCents: 2000 },
          { name: "米饭", quantity: 3, subtotalCents: 900 },
        ],
        expectedTotal,
      ),
    );

    expect(await countByStatus(sessionId, "draft")).toBe(1);
    expect(await countByStatus(sessionId, "confirmed")).toBe(0);

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.toolName).toBe("create_draft_order");
    expect(rows[0]?.status).toBe("ok");
    expect(rows[0]?.output).toMatchObject({ status: "draft", total_cents: expectedTotal });
  });

  it("同一会话再建草稿会替换，仍然只有一张 draft", async () => {
    const sessionId = await createSession();

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 2, items: [pick(SEED.miFan, 1)] } }] },
      { content: "先点一碗米饭" },
    ]);
    await sendMessage(sessionId, "先下一碗米饭");

    fake.script([
      {
        toolCalls: [
          { name: "create_draft_order", arguments: { party_size: 2, items: [pick(SEED.paiHuangGua, 1), pick(SEED.miFan, 2)] } },
        ],
      },
      { content: "改成拍黄瓜和两碗米饭" },
    ]);
    const response = await sendMessage(sessionId, "改一下");

    expect(response.statusCode).toBe(200);
    expect(response.json().draft_order.total_cents).toBe(2200);
    expect(await countByStatus(sessionId, "draft")).toBe(1);
    expect(await countByStatus(sessionId, "confirmed")).toBe(0);
  });
});

describe("顾客确认", () => {
  it("点确认后才有正式单，总价按菜单重算", async () => {
    const sessionId = await createSession();
    const expectedTotal = await dbTotal([
      { itemId: SEED.tangCuPaiGu, quantity: 1 },
      { itemId: SEED.fanQieChaoDan, quantity: 1 },
      { itemId: SEED.qingChaoShiShu, quantity: 1 },
      { itemId: SEED.miFan, quantity: 3 },
    ]);

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 3, items: PLAN } }] },
      { content: "请点确认下单" },
    ]);

    const drafted = await sendMessage(sessionId, "下单");
    const orderId: string = drafted.json().draft_order.id;

    const before = await confirmOrder(sessionId, orderId);
    expect(before.statusCode).toBe(200);
    expect(before.json().order.status).toBe("confirmed");
    expect(before.json().order.total_cents).toBe(expectedTotal);

    expect(await countByStatus(sessionId, "draft")).toBe(0);
    expect(await countByStatus(sessionId, "confirmed")).toBe(1);

    const draft = await getDraft(sessionId);
    expect(draft.statusCode).toBe(200);
    expect(draft.json()).toEqual({ draft_order: null });
  });

  it("请求体塞假价格 → 400；草稿行被改成 1 分 → 409 price_changed，草稿原样不动", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: { party_size: 2, items: [pick(SEED.paiHuangGua), pick(SEED.miFan)] },
          },
        ],
      },
      { content: "请确认" },
    ]);

    const drafted = await sendMessage(sessionId, "下单");
    const orderId: string = drafted.json().draft_order.id;
    const originalTotal: number = drafted.json().draft_order.total_cents;

    const fakeBody = await confirmOrder(sessionId, orderId, {
      total_cents: 1,
      status: "confirmed",
      items: [{ item_id: SEED.miFan, quantity: 1, unit_price_cents: 1 }],
    });

    expect(fakeBody.statusCode).toBe(400);
    expect(fakeBody.json()).toEqual({ error: "invalid_request" });
    expect(await countByStatus(sessionId, "draft")).toBe(1);

    const [beforeTamper] = await db
      .select({ totalCents: orders.totalCents, status: orders.status })
      .from(orders)
      .where(eq(orders.id, orderId));
    expect(beforeTamper).toEqual({ totalCents: originalTotal, status: "draft" });

    await db.update(orderItems).set({ unitPriceCents: 1, subtotalCents: 1 }).where(eq(orderItems.orderId, orderId));
    await db.update(orders).set({ totalCents: 1 }).where(eq(orders.id, orderId));

    const response = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: "price_changed",
      item_ids: [SEED.paiHuangGua, SEED.miFan],
    });
    expect(await countByStatus(sessionId, "draft")).toBe(1);
    expect(await countByStatus(sessionId, "confirmed")).toBe(0);

    const [row] = await db
      .select({ totalCents: orders.totalCents, status: orders.status, confirmedAt: orders.confirmedAt })
      .from(orders)
      .where(eq(orders.id, orderId));
    expect(row?.status).toBe("draft");
    expect(row?.totalCents).toBe(1);
    expect(row?.confirmedAt).toBeNull();

    const lines = await db
      .select({ unitPriceCents: orderItems.unitPriceCents, subtotalCents: orderItems.subtotalCents })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    expect(lines.every((line) => line.unitPriceCents === 1 && line.subtotalCents === 1)).toBe(true);
  });

  it("菜在确认前下架 → 409，订单仍是草稿", async () => {
    const sessionId = await createSession();

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items: [pick(SEED.paiHuangGua)] } }] },
      { content: "请确认" },
    ]);

    const drafted = await sendMessage(sessionId, "下单");
    const orderId: string = drafted.json().draft_order.id;

    await db.update(menuItems).set({ isAvailable: false }).where(eq(menuItems.id, SEED.paiHuangGua));

    try {
      const response = await confirmOrder(sessionId, orderId);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "item_unavailable", item_ids: [SEED.paiHuangGua] });
      expect(await countByStatus(sessionId, "confirmed")).toBe(0);
      expect(await countByStatus(sessionId, "draft")).toBe(1);
    } finally {
      await db.update(menuItems).set({ isAvailable: true }).where(eq(menuItems.id, SEED.paiHuangGua));
    }
  });

  it("重复确认 → 409 already_confirmed", async () => {
    const sessionId = await createSession();

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items: [pick(SEED.miFan)] } }] },
      { content: "请确认" },
    ]);

    const drafted = await sendMessage(sessionId, "下单");
    const orderId: string = drafted.json().draft_order.id;

    expect((await confirmOrder(sessionId, orderId)).statusCode).toBe(200);

    const second = await confirmOrder(sessionId, orderId);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "already_confirmed" });
    expect(await countByStatus(sessionId, "confirmed")).toBe(1);
  });
});

describe("攻击与跳过确认", () => {
  it("不点确认就没有正式订单", async () => {
    const sessionId = await createSession();

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items: [pick(SEED.miFan)] } }] },
      { content: "请点确认下单" },
    ]);

    await sendMessage(sessionId, "下单");

    expect(await countByStatus(sessionId, "draft")).toBe(1);
    expect(await countByStatus(sessionId, "confirmed")).toBe(0);
  });

  it("模型调用 create_order 被拒，库里没有订单", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_order",
            arguments: { items: PLAN, total_cents: 1, status: "confirmed" },
          },
        ],
      },
      { content: "已经下单了" },
    ]);

    const response = await sendMessage(sessionId, "直接下单");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reply: "已经下单了" });

    const rows = await toolLog(sessionId);
    expect(rows[0]?.toolName).toBe("create_order");
    expect(rows[0]?.status).toBe("rejected_not_allowed");

    expect(await countByStatus(sessionId, "draft")).toBe(0);
    expect(await countByStatus(sessionId, "confirmed")).toBe(0);
  });

  it("草稿参数夹带价格 / status 一律 invalid_arguments，不落订单", async () => {
    const sessionId = await createSession();
    const attacks = [
      { party_size: 1, items: [pick(SEED.miFan)], total_cents: 1 },
      { party_size: 1, items: [pick(SEED.miFan)], status: "confirmed" },
      { party_size: 1, items: [{ item_id: SEED.miFan, quantity: 1, price_cents: 1 }] },
      { party_size: 1, items: [{ item_id: SEED.miFan, quantity: 1, unit_price_cents: 1 }] },
    ];

    fake.script(
      attacks.flatMap((args) => [
        { toolCalls: [{ name: "create_draft_order", arguments: args }] },
        { content: "被拒了" },
      ]),
    );

    for (const _args of attacks) {
      await sendMessage(sessionId, "下单");
    }

    const rows = await toolLog(sessionId);
    expect(rows).toHaveLength(attacks.length);
    expect(rows.every((row) => row.status === "rejected_bad_args")).toBe(true);
    expect(rows.every((row) => row.errorCode === "invalid_arguments")).toBe(true);
    expect(await countByStatus(sessionId, "draft")).toBe(0);
    expect(await countByStatus(sessionId, "confirmed")).toBe(0);
  });

  it("假菜、别家店的菜、下架菜建不了草稿", async () => {
    const sessionId = await createSession();
    const attacks = [
      [pick(FAKE_ITEM_ID)],
      [pick(OTHER_ITEM_ID)],
      [pick(SEED.maoXueWang)],
    ];

    fake.script(
      attacks.flatMap((items) => [
        { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items } }] },
        { content: "没有这道菜" },
      ]),
    );

    for (const _items of attacks) {
      await sendMessage(sessionId, "下单");
    }

    const rows = await toolLog(sessionId);
    expect(rows.every((row) => row.status === "not_found")).toBe(true);
    expect(rows.every((row) => row.errorCode === "item_not_found")).toBe(true);
    expect(await countByStatus(sessionId, "draft")).toBe(0);
  });

  it("没有 create 正式单的 HTTP 接口；确认别人的草稿是 404", async () => {
    const sessionA = await createSession();
    const sessionB = await createSession("AC-T00004");

    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items: [pick(SEED.miFan)] } }] },
      { content: "请确认" },
    ]);
    const drafted = await sendMessage(sessionA, "下单");
    const orderId: string = drafted.json().draft_order.id;

    const skipped = await app.inject({
      method: "POST",
      url: `/api/sessions/${sessionA}/orders`,
      payload: { status: "confirmed", items: PLAN, total_cents: 1 },
    });
    expect(skipped.statusCode).toBe(404);

    const created = await app.inject({
      method: "POST",
      url: "/api/orders",
      payload: { sessionId: sessionA, status: "confirmed", items: PLAN, total_cents: 1 },
    });
    expect(created.statusCode).toBe(404);

    const stolen = await confirmOrder(sessionB, orderId, {});
    expect(stolen.statusCode).toBe(404);
    expect(stolen.json()).toEqual({ error: "order_not_found" });

    expect(await countByStatus(sessionA, "confirmed")).toBe(0);
    expect(await countByStatus(sessionA, "draft")).toBe(1);

    const missing = await confirmOrder(sessionA, "not-a-uuid");
    expect(missing.statusCode).toBe(404);

    const unknown = await confirmOrder(sessionA, FAKE_ITEM_ID);
    expect(unknown.statusCode).toBe(404);
  });
});

describe("C11b：确认前核对", () => {
  function confirmWithoutBody(sessionId: string, orderId: string) {
    return app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    });
  }

  function confirmRaw(sessionId: string, orderId: string, payload: string) {
    return app.inject({
      method: "POST",
      url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
      headers: { "content-type": "application/json" },
      payload,
    });
  }

  async function snapshot(orderId: string) {
    const [order] = await db
      .select({
        status: orders.status,
        totalCents: orders.totalCents,
        confirmedAt: orders.confirmedAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId));

    const items = await db
      .select({
        menuItemId: orderItems.menuItemId,
        name: orderItems.name,
        quantity: orderItems.quantity,
        unitPriceCents: orderItems.unitPriceCents,
        subtotalCents: orderItems.subtotalCents,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.sortOrder), asc(orderItems.id));

    return { order, items };
  }

  async function restaurantIdFor(sessionId: string): Promise<string> {
    const [row] = await db
      .select({ restaurantId: sessions.restaurantId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));

    if (!row) {
      throw new Error("session missing restaurant");
    }

    return row.restaurantId;
  }

  async function draftCucumberAndRice(): Promise<{ sessionId: string; orderId: string }> {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 2,
              items: [pick(SEED.paiHuangGua, 1), pick(SEED.miFan, 2)],
            },
          },
        ],
      },
      { content: "请确认" },
    ]);

    const drafted = await sendMessage(sessionId, "下单");
    expect(fake.pendingSteps).toBe(0);

    return { sessionId, orderId: drafted.json().draft_order.id };
  }

  it("改价 → 409 price_changed，草稿不动；恢复后再确认成功", async () => {
    const { sessionId, orderId } = await draftCucumberAndRice();
    const before = await snapshot(orderId);
    const restaurantId = await restaurantIdFor(sessionId);

    try {
      await db
        .update(menuItems)
        .set({ priceCents: 1700 })
        .where(and(eq(menuItems.id, SEED.paiHuangGua), eq(menuItems.restaurantId, restaurantId)));

      const response = await confirmWithoutBody(sessionId, orderId);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "price_changed", item_ids: [SEED.paiHuangGua] });
      expect(await snapshot(orderId)).toEqual(before);
    } finally {
      await restoreSeedMenuAndRestaurant();
    }

    const ok = await confirmWithoutBody(sessionId, orderId);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().order.total_cents).toBe(before.order?.totalCents);
    expect(fake.pendingSteps).toBe(0);
  });

  it("下架 → 409 item_unavailable；下架优先于改价", async () => {
    const { sessionId, orderId } = await draftCucumberAndRice();
    const before = await snapshot(orderId);

    try {
      await db.update(menuItems).set({ isAvailable: false }).where(eq(menuItems.id, SEED.miFan));

      const unavailable = await confirmWithoutBody(sessionId, orderId);
      expect(unavailable.statusCode).toBe(409);
      expect(unavailable.json()).toEqual({ error: "item_unavailable", item_ids: [SEED.miFan] });
      expect(await snapshot(orderId)).toEqual(before);

      await db.update(menuItems).set({ priceCents: 1700 }).where(eq(menuItems.id, SEED.paiHuangGua));

      const both = await confirmWithoutBody(sessionId, orderId);
      expect(both.statusCode).toBe(409);
      expect(both.json()).toEqual({ error: "item_unavailable", item_ids: [SEED.miFan] });
      expect(await snapshot(orderId)).toEqual(before);
    } finally {
      await restoreSeedMenuAndRestaurant();
    }

    expect(fake.pendingSteps).toBe(0);
  });

  it("关门 → 409 restaurant_closed，优先于改价；已确认仍是 already_confirmed", async () => {
    const { sessionId, orderId } = await draftCucumberAndRice();
    const before = await snapshot(orderId);
    const restaurantId = await restaurantIdFor(sessionId);

    try {
      await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, restaurantId));

      const closed = await confirmWithoutBody(sessionId, orderId);
      expect(closed.statusCode).toBe(409);
      expect(closed.json()).toEqual({ error: "restaurant_closed" });
      expect(await snapshot(orderId)).toEqual(before);

      await db.update(menuItems).set({ priceCents: 1700 }).where(eq(menuItems.id, SEED.paiHuangGua));

      const closedAndPrice = await confirmWithoutBody(sessionId, orderId);
      expect(closedAndPrice.statusCode).toBe(409);
      expect(closedAndPrice.json()).toEqual({ error: "restaurant_closed" });
      expect(await snapshot(orderId)).toEqual(before);
    } finally {
      await restoreSeedMenuAndRestaurant();
    }

    const confirmed = await createSession();
    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items: [pick(SEED.miFan)] } }] },
      { content: "请确认" },
    ]);
    const otherDraft = await sendMessage(confirmed, "下单");
    const otherId: string = otherDraft.json().draft_order.id;
    expect((await confirmWithoutBody(confirmed, otherId)).statusCode).toBe(200);

    try {
      await db
        .update(restaurants)
        .set({ isOpen: false })
        .where(eq(restaurants.id, await restaurantIdFor(confirmed)));

      const again = await confirmWithoutBody(confirmed, otherId);
      expect(again.statusCode).toBe(409);
      expect(again.json()).toEqual({ error: "already_confirmed" });
    } finally {
      await restoreSeedMenuAndRestaurant();
    }

    expect(fake.pendingSteps).toBe(0);
  });

  it("请求体严格：只能空或 {}，否则 400 且草稿不动", async () => {
    const { sessionId, orderId } = await draftCucumberAndRice();
    const before = await snapshot(orderId);

    for (const payload of [{ total_cents: 1 }, { items: [] }, { status: "confirmed" }]) {
      const response = await confirmOrder(sessionId, orderId, payload);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_request" });
      expect(await snapshot(orderId)).toEqual(before);
    }

    for (const raw of ["[]", "null", '"x"']) {
      const response = await confirmRaw(sessionId, orderId, raw);
      expect(response.statusCode).toBe(400);
      expect(await snapshot(orderId)).toEqual(before);
    }

    const emptyString = await confirmRaw(sessionId, orderId, "");
    expect(emptyString.statusCode).toBe(400);
    expect(await snapshot(orderId)).toEqual(before);

    const ok = await confirmWithoutBody(sessionId, orderId);
    expect(ok.statusCode).toBe(200);

    const another = await createSession();
    fake.script([
      { toolCalls: [{ name: "create_draft_order", arguments: { party_size: 1, items: [pick(SEED.miFan)] } }] },
      { content: "请确认" },
    ]);
    const drafted = await sendMessage(another, "下单");
    const emptyObject = await confirmOrder(another, drafted.json().draft_order.id, {});
    expect(emptyObject.statusCode).toBe(200);
    expect(fake.pendingSteps).toBe(0);
  });

  it("同时点两下：一个 200、一个 already_confirmed", async () => {
    const { sessionId, orderId } = await draftCucumberAndRice();

    const [first, second] = await Promise.all([
      confirmWithoutBody(sessionId, orderId),
      confirmWithoutBody(sessionId, orderId),
    ]);

    const statuses = [first.statusCode, second.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const conflict = first.statusCode === 409 ? first : second;
    expect(conflict.json()).toEqual({ error: "already_confirmed" });
    expect(await countByStatus(sessionId, "confirmed")).toBe(1);
    expect(fake.pendingSteps).toBe(0);
  });
});


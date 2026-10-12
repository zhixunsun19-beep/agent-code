import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  menuCategories,
  menuItemDailyStock,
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
import { addBeijingDays, beijingYmd } from "../src/beijing-time";
import type { ExternalSkillContext } from "../src/external-skills";
import { handleGetMenu } from "../src/external-skills-builtin";
import { loadRecommendCandidates } from "../src/external-recommend";
import { getRestaurantMenu } from "../src/menu";
import { stockBusinessDate } from "../src/menu-stock";
import {
  cancelDraftOrder,
  cancelOrderByCustomer,
  createDraftOrder,
  updateDraftOrder,
  type OrderView,
} from "../src/order";

const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

const ADMIN_TOKEN = "c23b-admin-token";

const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake, adminToken: ADMIN_TOKEN });

/** 水煮鱼 88 元（热菜）；麻婆豆腐 28 元（热菜） */
const SHUI_ZHU_YU = "f0000000-0000-4000-8000-000000000005";
const MA_PO_DOU_FU = "f0000000-0000-4000-8000-000000000006";

const TEMP = {
  restaurantId: "7e5e0000-0000-4000-8000-000000000001",
  categoryId: "7e5e0000-0000-4000-8000-000000000002",
  itemId: "7e5e0000-0000-4000-8000-000000000003",
} as const;

const createdSessionIds: string[] = [];
let seedRestaurantId = "";

const today = beijingYmd();
const tomorrow = addBeijingDays(today, 1);

/** 本文件碰过的菜品 id —— 收尾把它们当天的库存行全删掉，别影响别的测试 */
const TOUCHED_ITEM_IDS = [SHUI_ZHU_YU, MA_PO_DOU_FU, TEMP.itemId];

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

async function stockOf(itemId: string, businessDate = today) {
  const [row] = await db
    .select({
      quota: menuItemDailyStock.quota,
      sold: menuItemDailyStock.sold,
      soldOut: menuItemDailyStock.soldOut,
    })
    .from(menuItemDailyStock)
    .where(
      and(
        eq(menuItemDailyStock.menuItemId, itemId),
        eq(menuItemDailyStock.businessDate, businessDate),
      ),
    )
    .limit(1);

  return row ?? null;
}

async function setStock(itemId: string, input: { sold?: number; quota?: number | null; soldOut?: boolean }) {
  await db
    .delete(menuItemDailyStock)
    .where(
      and(
        eq(menuItemDailyStock.menuItemId, itemId),
        eq(menuItemDailyStock.businessDate, today),
      ),
    );

  await db.insert(menuItemDailyStock).values({
    menuItemId: itemId,
    businessDate: today,
    quota: input.quota ?? null,
    sold: input.sold ?? 0,
    soldOut: input.soldOut ?? false,
  });
}

async function clearStock(itemId: string) {
  await db
    .delete(menuItemDailyStock)
    .where(eq(menuItemDailyStock.menuItemId, itemId));
}

async function cleanupTemp(): Promise<void> {
  await clearStock(TEMP.itemId);
  await db.delete(menuItems).where(eq(menuItems.id, TEMP.itemId));
  await db.delete(menuCategories).where(eq(menuCategories.id, TEMP.categoryId));
  await db.delete(restaurants).where(eq(restaurants.id, TEMP.restaurantId));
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
    .select({ id: restaurants.id, organizationId: restaurants.organizationId })
    .from(restaurants)
    .where(eq(restaurants.name, "川味小馆"))
    .limit(1);

  if (!seedRestaurant) {
    throw new Error("种子数据里找不到「川味小馆」，先在仓库根目录跑 pnpm db:seed");
  }

  seedRestaurantId = seedRestaurant.id;

  await cleanupTemp();

  await db.insert(restaurants).values({
    id: TEMP.restaurantId,
    organizationId: seedRestaurant.organizationId,
    name: "C23b 测试餐厅",
    address: "上海市黄浦区测试路 24 号",
  });

  await db.insert(menuCategories).values({
    id: TEMP.categoryId,
    restaurantId: TEMP.restaurantId,
    name: "测试",
    sortOrder: 10,
  });

  await db.insert(menuItems).values({
    id: TEMP.itemId,
    restaurantId: TEMP.restaurantId,
    categoryId: TEMP.categoryId,
    name: "C23b测试菜",
    description: "c23b 临时菜",
    priceCents: 1000,
    spicyLevel: 0,
    tags: [],
    isAvailable: true,
    sortOrder: 10,
  });
});

afterAll(async () => {
  await deleteSessions(createdSessionIds);
  // 把本文件写过的库存行全清掉（别的测试文件期望「今天没有库存行」）
  await db.delete(menuItemDailyStock).where(inArray(menuItemDailyStock.menuItemId, TOUCHED_ITEM_IDS));
  await cleanupTemp();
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

/** 直接建一张草稿，返回订单 id */
async function draftOrder(sessionId: string, items: Array<{ item_id: string; quantity: number }>) {
  const context = await toolContext(sessionId);
  const outcome = await createDraftOrder(db, context, { party_size: 2, items });

  if (outcome.kind !== "ok") {
    throw new Error(`建草稿失败：${outcome.kind} ${JSON.stringify(outcome)}`);
  }

  return (outcome.data as OrderView).id;
}

function confirm(sessionId: string, orderId: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    payload: {},
  });
}

function menuItemByName(menu: Awaited<ReturnType<typeof getRestaurantMenu>>, name: string) {
  return menu?.categories.flatMap((section) => section.items).find((item) => item.name === name);
}

// ------------------------------------------------------------------ 售罄的可见性
describe("C23b 今日售罄：各处都能看出来", () => {
  it("顾客菜单包含售罄菜（soldOut=true、remainingToday）；外部 get_menu 带 sold_out", async () => {
    await setStock(SHUI_ZHU_YU, { soldOut: true });

    try {
      const menu = await getRestaurantMenu(db, seedRestaurantId, { soldOut: "include" });
      const fish = menuItemByName(menu, "水煮鱼");

      expect(fish).toBeDefined();
      expect(fish?.soldOut).toBe(true);
      expect(fish?.remainingToday).toBeNull();

      const external = await handleGetMenu({}, {
        db,
        businessType: "restaurant",
        restaurantId: seedRestaurantId,
      } as unknown as ExternalSkillContext);

      expect(external.status).toBe(200);
      const externalItems = (
        external.body.categories as Array<{ items: Array<{ name: string; sold_out: boolean }> }>
      ).flatMap((category) => category.items);
      expect(externalItems.find((item) => item.name === "水煮鱼")?.sold_out).toBe(true);
    } finally {
      await clearStock(SHUI_ZHU_YU);
    }
  });

  it("聊天 get_menu：售罄菜不出现，但 sold_out_today 有它的名字", async () => {
    await setStock(SHUI_ZHU_YU, { soldOut: true });

    try {
      const sessionId = await createSession();
      fake.script([{ toolCalls: [{ name: "get_menu" }] }, { content: "水煮鱼今天卖完了" }]);
      await sendMessage(sessionId, "有什么菜");

      const row = await lastToolLog(sessionId);
      expect(row?.status).toBe("ok");

      const output = row?.output as {
        categories: Array<{ items: Array<{ name: string }> }>;
        sold_out_today: string[];
      };

      const names = output.categories.flatMap((category) => category.items.map((item) => item.name));
      expect(names).not.toContain("水煮鱼");
      expect(output.sold_out_today).toContain("水煮鱼");
    } finally {
      await clearStock(SHUI_ZHU_YU);
    }
  });

  it("推荐（外部配菜 + 店内 recommend_items）都不会给出售罄菜", async () => {
    await setStock(SHUI_ZHU_YU, { soldOut: true });

    try {
      const candidates = await loadRecommendCandidates(db, seedRestaurantId);
      expect(candidates.map((item) => item.name)).not.toContain("水煮鱼");

      const sessionId = await createSession();
      fake.script([
        {
          toolCalls: [
            {
              name: "recommend_items",
              arguments: { party_size: 2, items: [{ item_id: SHUI_ZHU_YU, quantity: 1 }] },
            },
          ],
        },
        { content: "这道菜今天卖完了" },
      ]);
      await sendMessage(sessionId, "来一份水煮鱼");

      const row = await lastToolLog(sessionId);
      expect(row?.status).toBe("rejected_rule");
      expect(row?.errorCode).toBe("sold_out");
    } finally {
      await clearStock(SHUI_ZHU_YU);
    }
  });

  it("售罄菜建草稿 → sold_out + 服务器挑的替代菜，草稿没建", async () => {
    await setStock(SHUI_ZHU_YU, { soldOut: true });

    try {
      const sessionId = await createSession();
      fake.script([
        {
          toolCalls: [
            {
              name: "create_draft_order",
              arguments: {
                party_size: 2,
                items: [{ item_id: SHUI_ZHU_YU, quantity: 1 }],
              },
            },
          ],
        },
        { content: "这道菜今天卖完了，要不要换一个" },
      ]);
      await sendMessage(sessionId, "来一份水煮鱼");

      const row = await lastToolLog(sessionId);
      expect(row?.status).toBe("rejected_rule");
      expect(row?.errorCode).toBe("sold_out");

      const details = row?.output as {
        items: Array<{ item_id: string; name: string }>;
        alternatives: Array<{ item_id: string; name: string; price_cents: number }>;
      };
      expect(details.items.map((item) => item.name)).toEqual(["水煮鱼"]);
      expect(details.alternatives.length).toBeGreaterThan(0);
      expect(details.alternatives.map((item) => item.name)).not.toContain("水煮鱼");

      // 替代菜都是同分类（热菜）、在售、今天没售罄
      const menu = await getRestaurantMenu(db, seedRestaurantId, { soldOut: "include" });
      const hot = menu?.categories.find((section) => section.name === "热菜");
      const hotIds = new Set(hot?.items.map((item) => item.id));

      for (const alternative of details.alternatives) {
        expect(hotIds.has(alternative.item_id)).toBe(true);
      }

      const draft = await db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.sessionId, sessionId), eq(orders.status, "draft")));
      expect(draft).toHaveLength(0);
    } finally {
      await clearStock(SHUI_ZHU_YU);
    }
  });
});

// ------------------------------------------------------------------ 份数与并发
describe("C23b 当天份数：确认时扣减、防超卖", () => {
  it("剩 2 份：三个会话各有 1 份草稿，前两单成功、第三单 409 sold_out", async () => {
    await setStock(MA_PO_DOU_FU, { quota: 2 });

    try {
      const sessions = [await createSession(), await createSession(), await createSession()];
      const orderIds: string[] = [];

      for (const sessionId of sessions) {
        orderIds.push(await draftOrder(sessionId, [{ item_id: MA_PO_DOU_FU, quantity: 1 }]));
      }

      const first = await confirm(sessions[0]!, orderIds[0]!);
      const second = await confirm(sessions[1]!, orderIds[1]!);
      const third = await confirm(sessions[2]!, orderIds[2]!);

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(third.statusCode).toBe(409);
      expect(third.json().error).toBe("sold_out");

      const stock = await stockOf(MA_PO_DOU_FU);
      expect(stock?.sold).toBe(2);
      expect(stock?.quota).toBe(2);
    } finally {
      await clearStock(MA_PO_DOU_FU);
    }
  });

  it("并发抢最后一份：两个独立连接同时确认，恰好一个成功（跑 5 次）", async () => {
    const db2 = createDb(databaseUrl);
    const fake2 = createFakeChatModel();
    const app2 = buildApp({ logger: false, db: db2, chatModel: fake2 });

    try {
      for (let round = 0; round < 5; round += 1) {
        await setStock(MA_PO_DOU_FU, { quota: 1 });

        const sessionA = await createSession();
        const sessionB = await createSession();
        const orderA = await draftOrder(sessionA, [{ item_id: MA_PO_DOU_FU, quantity: 1 }]);
        const orderB = await draftOrder(sessionB, [{ item_id: MA_PO_DOU_FU, quantity: 1 }]);

        const [resultA, resultB] = await Promise.all([
          confirm(sessionA, orderA),
          app2.inject({
            method: "POST",
            url: `/api/sessions/${sessionB}/orders/${orderB}/confirm`,
            payload: {},
          }),
        ]);

        const codes = [resultA.statusCode, resultB.statusCode].sort((a, b) => a - b);
        expect(codes).toEqual([200, 409]);

        const stock = await stockOf(MA_PO_DOU_FU);
        expect(stock?.sold).toBe(1);
        expect(stock?.quota).toBe(1);
      }
    } finally {
      await app2.close();
      await db2.$client.end();
      await clearStock(MA_PO_DOU_FU);
    }
  });

  it("一单两道限量菜、第二道确认时不够 → 整单 409，第一道的 sold 没变（事务回滚）", async () => {
    await setStock(SHUI_ZHU_YU, { quota: 10 });
    await setStock(MA_PO_DOU_FU, { quota: 5 });

    try {
      const sessionId = await createSession();
      const orderId = await draftOrder(sessionId, [
        { item_id: SHUI_ZHU_YU, quantity: 1 },
        { item_id: MA_PO_DOU_FU, quantity: 2 },
      ]);

      // 建完草稿后，把麻婆豆腐的份数压到不够
      await db
        .update(menuItemDailyStock)
        .set({ quota: 1 })
        .where(
          and(
            eq(menuItemDailyStock.menuItemId, MA_PO_DOU_FU),
            eq(menuItemDailyStock.businessDate, today),
          ),
        );

      const response = await confirm(sessionId, orderId);
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe("sold_out");

      // 水煮鱼已经扣过的那 1 份必须被回滚
      expect((await stockOf(SHUI_ZHU_YU))?.sold).toBe(0);
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(0);
    } finally {
      await clearStock(SHUI_ZHU_YU);
      await clearStock(MA_PO_DOU_FU);
    }
  });

  it("重复确认同一单（先后 / 同时）→ 份数只扣一次", async () => {
    await setStock(MA_PO_DOU_FU, { quota: 5 });

    try {
      const sessionId = await createSession();
      const orderId = await draftOrder(sessionId, [{ item_id: MA_PO_DOU_FU, quantity: 1 }]);

      expect((await confirm(sessionId, orderId)).statusCode).toBe(200);
      expect((await confirm(sessionId, orderId)).statusCode).toBe(409);
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(1);

      // 同时再点两次
      const [a, b] = await Promise.all([confirm(sessionId, orderId), confirm(sessionId, orderId)]);
      expect([a.statusCode, b.statusCode].sort((x, y) => x - y)).toEqual([409, 409]);
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(1);
    } finally {
      await clearStock(MA_PO_DOU_FU);
    }
  });
});

// ------------------------------------------------------------------ 退份数 / 第二天
describe("C23b 退份数与跨天", () => {
  it("窗内取消已确认单 → 份数退回", async () => {
    await setStock(MA_PO_DOU_FU, { quota: 3 });

    try {
      const sessionId = await createSession();
      const orderId = await draftOrder(sessionId, [{ item_id: MA_PO_DOU_FU, quantity: 2 }]);
      expect((await confirm(sessionId, orderId)).statusCode).toBe(200);
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(2);

      // C23d：AI 的 cancel_draft_order 只是发起请求、不退份数；顾客点「确认取消」才退
      const context = await toolContext(sessionId);
      const requested = await cancelDraftOrder(db, context, new Date());
      expect(requested.kind).toBe("ok");
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(2);

      const cancelled = await cancelOrderByCustomer(db, sessionId, orderId, new Date());
      expect(cancelled.status).toBe("ok");

      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(0);
    } finally {
      await clearStock(MA_PO_DOU_FU);
    }
  });

  it("窗内改单：加份数超过剩余 → sold_out 且原单不变；减份数 → 退回差额", async () => {
    await setStock(MA_PO_DOU_FU, { quota: 3 });

    try {
      const sessionId = await createSession();
      const orderId = await draftOrder(sessionId, [{ item_id: MA_PO_DOU_FU, quantity: 2 }]);
      expect((await confirm(sessionId, orderId)).statusCode).toBe(200);
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(2);

      const context = await toolContext(sessionId);

      // 加份数到 5（剩 1）→ 提前检查不过，原单不变、份数不变
      const tooMany = await updateDraftOrder(
        db,
        context,
        { items: [{ item_id: MA_PO_DOU_FU, quantity: 5 }] },
        new Date(),
      );
      expect(tooMany.kind).toBe("rejected_rule");

      if (tooMany.kind !== "rejected_rule") {
        throw new Error("expected rejected_rule");
      }

      expect(tooMany.errorCode).toBe("not_enough_left");
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(2);

      // 减到 1 份 → 退回差额（2 → 0，再占 1？不：C23b 里改窗内已确认单是先全退、等再次确认才重新扣）
      const fewer = await updateDraftOrder(
        db,
        context,
        { items: [{ item_id: MA_PO_DOU_FU, quantity: 1 }] },
        new Date(),
      );
      expect(fewer.kind).toBe("ok");
      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(0);
    } finally {
      await clearStock(MA_PO_DOU_FU);
    }
  });

  it("第二天（注入 now）自动不限量", async () => {
    await setStock(SHUI_ZHU_YU, { soldOut: true });

    try {
      const sessionId = await createSession();
      const context = await toolContext(sessionId);

      // 今天：建草稿被拒
      const blocked = await createDraftOrder(db, context, {
        party_size: 2,
        items: [{ item_id: SHUI_ZHU_YU, quantity: 1 }],
      });
      expect(blocked.kind).toBe("rejected_rule");

      if (blocked.kind !== "rejected_rule") {
        throw new Error("expected rejected_rule");
      }

      expect(blocked.errorCode).toBe("sold_out");

      // 第二天：菜单里不再是售罄
      const menuTomorrow = await getRestaurantMenu(db, seedRestaurantId, {
        soldOut: "include",
        now: new Date(`${tomorrow}T04:00:00.000Z`),
      });
      expect(menuItemByName(menuTomorrow, "水煮鱼")?.soldOut).toBe(false);

      // 第二天建的草稿也行了
      const created = await createDraftOrder(
        db,
        context,
        { party_size: 2, items: [{ item_id: SHUI_ZHU_YU, quantity: 1 }] },
        new Date(`${tomorrow}T04:00:00.000Z`),
      );
      expect(created.kind).toBe("ok");
    } finally {
      await clearStock(SHUI_ZHU_YU);
    }
  });
});

// ------------------------------------------------------------------ 数据库兜底
describe("C23b 数据库兜底", () => {
  it("直接 UPDATE sold = quota + 1 会被 CHECK 拒绝", async () => {
    await setStock(MA_PO_DOU_FU, { quota: 2, sold: 1 });

    try {
      await expect(
        db
          .update(menuItemDailyStock)
          .set({ sold: sql`${menuItemDailyStock.quota} + 1` })
          .where(
            and(
              eq(menuItemDailyStock.menuItemId, MA_PO_DOU_FU),
              eq(menuItemDailyStock.businessDate, today),
            ),
          ),
      ).rejects.toThrow();

      expect((await stockOf(MA_PO_DOU_FU))?.sold).toBe(1);
    } finally {
      await clearStock(MA_PO_DOU_FU);
    }
  });
});

// ------------------------------------------------------------------ 后台接口
describe("C23b 后台 PUT /api/admin/menu/items/:id/stock", () => {
  function putStock(
    itemId: string,
    payload: Record<string, unknown>,
    token: string | null = ADMIN_TOKEN,
  ) {
    return app.inject({
      method: "PUT",
      url: `/api/admin/menu/items/${itemId}/stock`,
      payload: { restaurantId: TEMP.restaurantId, ...payload },
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  it("无 token → 401", async () => {
    const response = await putStock(TEMP.itemId, { sold_out: true }, null);
    expect(response.statusCode).toBe(401);
  });

  it("小数 / 负数 / 超 9999 / 字符串 → 400", async () => {
    const samples: unknown[] = [-1, 1.5, 10000, "2"];

    for (const sample of samples) {
      const response = await putStock(TEMP.itemId, { remaining_today: sample });
      expect(response.statusCode).toBe(400);
    }
  });

  it("remaining_today: 2 → quota = sold + 2，后台能看到 sold / 剩余", async () => {
    try {
      const response = await putStock(TEMP.itemId, { remaining_today: 2 });
      expect(response.statusCode).toBe(200);

      const stock = await stockOf(TEMP.itemId);
      expect(stock?.quota).toBe(2);
      expect(stock?.sold).toBe(0);

      // 后台列表带上 sold_today / remaining_today / sold_out_today
      const list = await app.inject({
        method: "GET",
        url: `/api/admin/menu?restaurantId=${TEMP.restaurantId}`,
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(list.statusCode).toBe(200);

      const item = (
        list.json().items as Array<{
          id: string;
          sold_today: number;
          remaining_today: number | null;
          sold_out_today: boolean;
        }>
      ).find((row) => row.id === TEMP.itemId);

      expect(item?.sold_today).toBe(0);
      expect(item?.remaining_today).toBe(2);
      expect(item?.sold_out_today).toBe(false);
    } finally {
      await clearStock(TEMP.itemId);
    }
  });

  it("remaining_today: null → 不限量；sold_out: true → 今天卖完", async () => {
    try {
      expect((await putStock(TEMP.itemId, { remaining_today: 3 })).statusCode).toBe(200);
      expect((await stockOf(TEMP.itemId))?.quota).toBe(3);

      expect((await putStock(TEMP.itemId, { remaining_today: null })).statusCode).toBe(200);
      expect((await stockOf(TEMP.itemId))?.quota).toBeNull();

      expect((await putStock(TEMP.itemId, { sold_out: true })).statusCode).toBe(200);
      expect((await stockOf(TEMP.itemId))?.soldOut).toBe(true);
    } finally {
      await clearStock(TEMP.itemId);
    }
  });

  it("空请求体（一项都不传）→ 400", async () => {
    const response = await putStock(TEMP.itemId, {});
    expect(response.statusCode).toBe(400);
  });
});

// ------------------------------------------------------------------ 工具函数
describe("C23b 日期工具", () => {
  it("stockBusinessDate 用北京日期", () => {
    expect(stockBusinessDate(new Date("2026-10-11T15:59:00.000Z"))).toBe("2026-10-11");
    expect(stockBusinessDate(new Date("2026-10-11T16:00:00.000Z"))).toBe("2026-10-12");
  });
});

// ------------------------------------------------------------------ C23f：跨午夜改单退份数
describe("C23f 跨午夜改单：前一天占的份数也要退得回去", () => {
  it("stock_date 是昨天时，AI 改单把昨天那行 sold 退回 0；今天那行不受影响", async () => {
    const yesterday = addBeijingDays(today, -1);
    const sessionId = await createSession();

    await clearStock(MA_PO_DOU_FU);

    // 昨天占了 2 份（不限量）；今天另建一行 0 份，用来验证「今天那行不受影响」
    await db.insert(menuItemDailyStock).values([
      { menuItemId: MA_PO_DOU_FU, businessDate: yesterday, quota: null, sold: 2, soldOut: false },
      { menuItemId: MA_PO_DOU_FU, businessDate: today, quota: null, sold: 0, soldOut: false },
    ]);

    try {
      const orderId = await draftOrder(sessionId, [{ item_id: MA_PO_DOU_FU, quantity: 2 }]);

      // 造出「23:59 确认、00:01 改单」：已确认、占的是昨天、仍在 3 分钟可改窗内
      await db
        .update(orders)
        .set({
          status: "confirmed",
          confirmedAt: new Date(Date.now() - 60_000),
          stockDate: yesterday,
        })
        .where(eq(orders.id, orderId));

      expect((await stockOf(MA_PO_DOU_FU, yesterday))?.sold).toBe(2);

      const context = await toolContext(sessionId);
      const outcome = await updateDraftOrder(
        db,
        context,
        { items: [{ item_id: MA_PO_DOU_FU, quantity: 1 }] },
        new Date(),
      );

      expect(outcome.kind).toBe("ok");

      // 昨天那行全退；今天那行一个字段都没动
      expect((await stockOf(MA_PO_DOU_FU, yesterday))?.sold).toBe(0);
      expect((await stockOf(MA_PO_DOU_FU, today))?.sold).toBe(0);

      const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(row?.status).toBe("draft");
      expect(row?.confirmedAt).toBeNull();
      expect(row?.stockDate).toBeNull();
    } finally {
      await clearStock(MA_PO_DOU_FU);
    }
  });
});

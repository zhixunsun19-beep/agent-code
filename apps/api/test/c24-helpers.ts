/**
 * C24（Phase 10）测试共用的小工具：建 app、建会话、清理会话下的订单。
 * 测试库是共享的 —— 谁改了种子菜 / 分类 / 店铺配置，谁在 afterEach/afterAll 里恢复。
 */
import path from "node:path";

import { createFakeChatModel, type FakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  menuCategories,
  menuItems,
  messages,
  orderItems,
  orders,
  restaurants,
  sessions,
  staffRequests,
  toolCalls,
  type Db,
} from "@agent-code/db";
import { config } from "dotenv";
import { eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

export const SEED = {
  restaurantId: "a0000000-0000-4000-8000-000000000002",
  sushiRestaurantId: "a0000000-0000-4000-8000-000000000003",
  shuiZhuYu: "f0000000-0000-4000-8000-000000000005", // 水煮鱼 8800（热菜）
  maPoDouFu: "f0000000-0000-4000-8000-000000000006", // 麻婆豆腐 2800（热菜）
  paiHuangGua: "f0000000-0000-4000-8000-000000000003", // 拍黄瓜 1600（凉菜）
  miFan: "f0000000-0000-4000-8000-000000000018", // 米饭 300（主食）
} as const;

export const RANDOM_UUID = "11111111-2222-4333-8444-555555555555";

export type TestKit = {
  db: Db;
  app: FastifyInstance;
  fake: FakeChatModel;
  adminToken: string;
  createSession: (codeId?: string) => Promise<string>;
  admin: (
    method: "GET" | "POST" | "PUT" | "PATCH",
    url: string,
    payload?: unknown,
  ) => Promise<Awaited<ReturnType<FastifyInstance["inject"]>>>;
  cleanup: () => Promise<void>;
};

export function createTestKit(): TestKit {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("缺少 DATABASE_URL");
  }

  // token 运行时随机生成，不写死
  const adminToken = `c24-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const db = createDb(databaseUrl);
  const fake = createFakeChatModel();
  const app = buildApp({
    logger: false,
    db,
    chatModel: fake,
    adminToken,
    externalRateLimiter: createRateLimiter({ limit: 1000 }),
  });
  const sessionIds: string[] = [];

  async function createSession(codeId = "AC-T00003"): Promise<string> {
    const response = await app.inject({ method: "POST", url: "/api/sessions", payload: { codeId } });
    if (response.statusCode !== 201) {
      throw new Error(`建会话失败：${response.statusCode} ${response.payload}`);
    }
    const sessionId: string = response.json().sessionId;
    sessionIds.push(sessionId);
    return sessionId;
  }

  async function admin(method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${adminToken}` },
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
    });
  }

  async function cleanup(): Promise<void> {
    for (const id of sessionIds) {
      const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, id));
      const orderIds = orderRows.map((row) => row.id);
      if (orderIds.length > 0) {
        await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
      }
      await db.delete(orders).where(eq(orders.sessionId, id));
      await db.delete(toolCalls).where(eq(toolCalls.sessionId, id));
      await db.delete(messages).where(eq(messages.sessionId, id));
      await db.delete(staffRequests).where(eq(staffRequests.sessionId, id));
      await db.delete(sessions).where(eq(sessions.id, id));
    }
    await app.close();
    await db.$client.end();
  }

  return { db, app, fake, adminToken, createSession, admin, cleanup };
}

/** 读一道菜的发布状态 / 排序，测完恢复用 */
export async function snapshotMenuItem(db: Db, itemId: string) {
  const [row] = await db
    .select({
      isPublished: menuItems.isPublished,
      sortOrder: menuItems.sortOrder,
      priceCents: menuItems.priceCents,
      image: menuItems.image,
      imageColor: menuItems.imageColor,
    })
    .from(menuItems)
    .where(eq(menuItems.id, itemId));
  if (!row) throw new Error(`找不到菜 ${itemId}`);
  return row;
}

export async function restoreMenuItem(
  db: Db,
  itemId: string,
  snapshot: Awaited<ReturnType<typeof snapshotMenuItem>>,
): Promise<void> {
  await db.update(menuItems).set(snapshot).where(eq(menuItems.id, itemId));
}

/** 把店铺的电话 / 头图 / 税率 / 服务费恢复成种子值 */
export async function restoreRestaurant(db: Db): Promise<void> {
  await db
    .update(restaurants)
    .set({ phone: "028-8888-0000", coverImage: null, taxRateBp: 0, serviceFeeBp: 0 })
    .where(eq(restaurants.id, SEED.restaurantId));
}

/** 把川味小馆所有分类恢复成「已发布、全天供应」 */
export async function restoreCategories(db: Db): Promise<void> {
  await db
    .update(menuCategories)
    .set({ isPublished: true, availableFrom: null, availableTo: null })
    .where(eq(menuCategories.restaurantId, SEED.restaurantId));
}

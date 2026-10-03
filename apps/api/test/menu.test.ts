import { randomUUID } from "node:crypto";
import path from "node:path";

import { MENU_TAGS, createDb, menuCategories, menuItems, restaurants } from "@agent-code/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

// 故意不传 adminToken：菜单是公开接口
const app = buildApp({ logger: false, db });

/** 一个格式合法但库里不存在的 uuid，用来冒充「别家餐厅」 */
const MISSING_RESTAURANT_ID = "99999999-9999-4999-8999-999999999999";

type MenuEntry = {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  spicyLevel: number;
  tags: string[];
};

type MenuSection = {
  id: string;
  name: string;
  items: MenuEntry[];
};

let restaurantId = "";

beforeAll(async () => {
  const [row] = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(eq(restaurants.name, "川味小馆"))
    .limit(1);

  if (!row) {
    throw new Error("种子数据里找不到「川味小馆」，先在仓库根目录跑 pnpm db:seed");
  }

  restaurantId = row.id;
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

// 这个文件只读不写：绝不改任何菜的上下架。中途失败才不会把种子数据弄脏
// （onConflictDoNothing 不会把改过的行改回来）。
function getMenu() {
  return app.inject({ method: "GET", url: `/api/restaurants/${restaurantId}/menu` });
}

function getMenuItem(itemId: string) {
  return app.inject({
    method: "GET",
    url: `/api/restaurants/${restaurantId}/menu-items/${itemId}`,
  });
}

function collectItems(body: { categories: MenuSection[] }): MenuEntry[] {
  return body.categories.flatMap((category) => category.items);
}

async function findItemId(name: string): Promise<string> {
  const [row] = await db
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(eq(menuItems.name, name))
    .limit(1);

  if (!row) {
    throw new Error(`种子数据里找不到「${name}」`);
  }

  return row.id;
}

describe("GET /api/restaurants/:restaurantId/menu", () => {
  it("200：餐厅、币种、五个分类都对，每个分类都有菜", async () => {
    const response = await getMenu();

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.restaurant).toEqual({ id: restaurantId, name: "川味小馆" });
    expect(body.currency).toBe("CNY");
    expect(body.categories.map((category: MenuSection) => category.name)).toEqual([
      "凉菜",
      "热菜",
      "汤品",
      "主食",
      "饮品",
    ]);

    for (const category of body.categories as MenuSection[]) {
      expect(category.items.length).toBeGreaterThan(0);
    }
  });

  it("下架的菜一条都不出现", async () => {
    const response = await getMenu();
    expect(response.statusCode).toBe(200);

    const body = response.json();
    const returnedIds = collectItems(body).map((item) => item.id);

    const [available] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .where(and(eq(menuItems.restaurantId, restaurantId), eq(menuItems.isAvailable, true)));

    // 返回的菜数正好等于库里在售的菜数
    expect(returnedIds).toHaveLength(available?.value ?? 0);

    const unavailable = await db
      .select({ id: menuItems.id })
      .from(menuItems)
      .where(and(eq(menuItems.restaurantId, restaurantId), eq(menuItems.isAvailable, false)));

    expect(unavailable).toHaveLength(2);

    for (const row of unavailable) {
      expect(returnedIds).not.toContain(row.id);
    }

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("毛血旺");
    expect(raw).not.toContain("老鸭汤");
  });

  it("每道菜：价格是整数分、辣度 0–3、标签都在 MENU_TAGS 里", async () => {
    const response = await getMenu();
    const items = collectItems(response.json());

    expect(items.length).toBeGreaterThan(0);

    for (const item of items) {
      expect(Number.isInteger(item.priceCents)).toBe(true);
      expect(item.priceCents).toBeGreaterThan(0);

      expect(Number.isInteger(item.spicyLevel)).toBe(true);
      expect(item.spicyLevel).toBeGreaterThanOrEqual(0);
      expect(item.spicyLevel).toBeLessThanOrEqual(3);

      expect(Array.isArray(item.tags)).toBe(true);
      for (const tag of item.tags) {
        expect(MENU_TAGS).toContain(tag);
      }
    }

    // 显式标注元组，避免 TS 把 [name, item] 推成 (string | MenuEntry)[]
    const byName = new Map<string, MenuEntry>(
      items.map((item): [string, MenuEntry] => [item.name, item]),
    );
    expect(byName.get("米饭")?.priceCents).toBe(300);
    expect(byName.get("水煮鱼")?.priceCents).toBe(8800);
  });

  it("菜品字段正好 6 个，响应里没有内部字段", async () => {
    const response = await getMenu();
    const body = response.json();

    for (const item of collectItems(body)) {
      expect(Object.keys(item).sort()).toEqual([
        "description",
        "id",
        "name",
        "priceCents",
        "spicyLevel",
        "tags",
      ]);
    }

    const raw = JSON.stringify(body);
    for (const forbidden of [
      "isAvailable",
      "sortOrder",
      "createdAt",
      "updatedAt",
      "categoryId",
      "restaurantId",
    ]) {
      expect(raw).not.toContain(forbidden);
    }
  });

  it("分类里的菜按数据库的 sort_order, name 顺序返回", async () => {
    const response = await getMenu();
    const body = response.json();

    const hot = (body.categories as MenuSection[]).find((category) => category.name === "热菜");

    if (!hot) {
      throw new Error("菜单里没有「热菜」分类");
    }

    const expected = await db
      .select({ id: menuItems.id })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(and(eq(menuItems.categoryId, hot.id), eq(menuItems.isAvailable, true)))
      .orderBy(asc(menuItems.sortOrder), asc(menuItems.name));

    expect(hot.items.map((item) => item.id)).toEqual(expected.map((row) => row.id));
  });

  it("标签和辣度覆盖齐全", async () => {
    const response = await getMenu();
    const items = collectItems(response.json());

    const countTag = (tag: string) => items.filter((item) => item.tags.includes(tag)).length;

    expect(countTag("contains_cilantro")).toBeGreaterThanOrEqual(1);
    expect(countTag("vegetarian")).toBeGreaterThanOrEqual(1);
    expect(items.filter((item) => item.spicyLevel === 0).length).toBeGreaterThanOrEqual(6);
    expect(items.filter((item) => item.spicyLevel === 3).length).toBeGreaterThanOrEqual(1);
  });

  it("restaurantId 不是 uuid → 400 invalid_request", async () => {
    const response = await app.inject({ method: "GET", url: "/api/restaurants/not-a-uuid/menu" });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "invalid_request" });
  });

  it("餐厅不存在 → 404 restaurant_not_found", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/restaurants/${MISSING_RESTAURANT_ID}/menu`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "restaurant_not_found" });
  });

  it("带乱写的 Authorization 头照样 200（公开接口）", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/restaurants/${restaurantId}/menu`,
      headers: { authorization: "Bearer totally-wrong-token" },
    });

    expect(response.statusCode).toBe(200);
  });
});

describe("GET /api/restaurants/:restaurantId/menu-items/:itemId", () => {
  it("麻婆豆腐 → 200，价格、辣度、分类都对", async () => {
    const response = await getMenuItem(await findItemId("麻婆豆腐"));

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.name).toBe("麻婆豆腐");
    expect(body.priceCents).toBe(2800);
    expect(body.spicyLevel).toBe(2);
    expect(body.category.name).toBe("热菜");
  });

  it("下架的毛血旺 → 404 menu_item_not_found", async () => {
    const response = await getMenuItem(await findItemId("毛血旺"));

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "menu_item_not_found" });
  });

  it("拿本店菜品的 id 去问别家餐厅 → 404（不区分「不是你的菜」）", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/restaurants/${MISSING_RESTAURANT_ID}/menu-items/${await findItemId("麻婆豆腐")}`,
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "menu_item_not_found" });
  });

  it("随机合法 uuid → 404；不是 uuid → 400", async () => {
    const missing = await getMenuItem(randomUUID());

    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: "menu_item_not_found" });

    const malformed = await getMenuItem("abc");

    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: "invalid_request" });
  });
});

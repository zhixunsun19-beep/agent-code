import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  MENU_TAGS,
  agentCodes,
  agents,
  createDb,
  menuCategories,
  menuItems,
  restaurants,
} from "@agent-code/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { getMenuItem, getRestaurantMenu } from "../src/menu";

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

/**
 * 本文件专用的一次性数据，uuid 写死方便清理，也不会和种子撞车。
 * 第二家店存在的意义：证明「川味小馆的菜单里不会混进别家的菜」是真的在比对数据，
 * 而不是因为库里根本没有第二家店而空过。
 */
const TEMP = {
  restaurantId: "7e570000-0000-4000-8000-000000000001",
  categoryId: "7e570000-0000-4000-8000-000000000002",
  itemId: "7e570000-0000-4000-8000-000000000003",
  agentId: "7e570000-0000-4000-8000-000000000004",
  codeRowId: "7e570000-0000-4000-8000-000000000005",
} as const;

const TEMP_CODE_ID = "AC-TESTMN1";
const OTHER_ITEM_NAME = "C07b测试店专属菜";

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

/** 按外键顺序删干净，只碰这几个写死的 id，种子数据一条都不动 */
async function cleanupTemp(): Promise<void> {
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

  // 第二家店。分类名**故意也叫「凉菜」**：验证分组不会按名字把两家店混到一起。
  await db.insert(restaurants).values({
    id: TEMP.restaurantId,
    organizationId: seedRestaurant.organizationId,
    name: "C07b 测试餐厅",
    address: "上海市黄浦区测试路 1 号",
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
    priceCents: 1000,
    spicyLevel: 0,
    tags: ["vegetarian"],
    isAvailable: true,
    sortOrder: 10,
  });
});

afterAll(async () => {
  await cleanupTemp();
  await app.close();
  await db.$client.end();
});

/** code 段必须是已经编码好的（调用方负责 encodeURIComponent） */
function requestMenuByCode(code: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url: `/api/codes/${code}/menu`, headers });
}

function collectItems(body: { categories: MenuSection[] }): MenuEntry[] {
  return body.categories.flatMap((category) => category.items);
}

/** 按菜名查种子菜的 id —— 一定同时限定是川味小馆的，因为库里还有第二家店 */
async function findSeedItemId(name: string): Promise<string> {
  const [row] = await db
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(and(eq(menuItems.restaurantId, restaurantId), eq(menuItems.name, name)))
    .limit(1);

  if (!row) {
    throw new Error(`种子数据里找不到「${name}」`);
  }

  return row.id;
}

async function findSeedCategoryId(name: string): Promise<string> {
  const [row] = await db
    .select({ id: menuCategories.id })
    .from(menuCategories)
    .where(and(eq(menuCategories.restaurantId, restaurantId), eq(menuCategories.name, name)))
    .limit(1);

  if (!row) {
    throw new Error(`种子数据里找不到分类「${name}」`);
  }

  return row.id;
}

describe("GET /api/codes/:codeId/menu", () => {
  it("AC-T00001 → 200，餐厅、币种、五个分类都对，每个分类都有菜", async () => {
    const response = await requestMenuByCode("AC-T00001");

    expect(response.statusCode).toBe(200);

    const body = response.json();
    // C24a：店铺信息新增 address / phone / coverImage（字段白名单改成新的精确列表）
    expect(body.restaurant).toEqual({
      id: restaurantId,
      name: "川味小馆",
      address: "上海市徐汇区示例路 88 号",
      phone: "028-8888-0000",
      coverImage: null,
    });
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
    const response = await requestMenuByCode("AC-T00001");
    expect(response.statusCode).toBe(200);

    const body = response.json();
    const returnedIds = collectItems(body).map((item) => item.id);

    const [available] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .where(and(eq(menuItems.restaurantId, restaurantId), eq(menuItems.isAvailable, true)));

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
    const response = await requestMenuByCode("AC-T00001");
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

  it("菜品字段正好 13 个（C23a 规格/加料/辣度 + C23b 售罄/剩余 + C24a 图片/主色），响应里没有内部字段", async () => {
    const response = await requestMenuByCode("AC-T00001");
    const body = response.json();

    for (const item of collectItems(body)) {
      expect(Object.keys(item).sort()).toEqual([
        "addons",
        "description",
        "id",
        "image",
        "imageColor",
        "name",
        "priceCents",
        "remainingToday",
        "soldOut",
        "spiceChoices",
        "spicyLevel",
        "tags",
        "variants",
      ]);
    }

    const raw = JSON.stringify(body);
    for (const forbidden of [
      "isAvailable",
      "sortOrder",
      "sort_order",
      "createdAt",
      "updatedAt",
      "categoryId",
      "restaurantId",
      "menuItemId",
    ]) {
      expect(raw).not.toContain(forbidden);
    }
  });

  it("分类里的菜按数据库的 sort_order, name 顺序返回", async () => {
    const response = await requestMenuByCode("AC-T00001");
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
    const response = await requestMenuByCode("AC-T00001");
    const items = collectItems(response.json());

    const countTag = (tag: string) => items.filter((item) => item.tags.includes(tag)).length;

    expect(countTag("contains_cilantro")).toBeGreaterThanOrEqual(1);
    expect(countTag("vegetarian")).toBeGreaterThanOrEqual(1);
    expect(items.filter((item) => item.spicyLevel === 0).length).toBeGreaterThanOrEqual(6);
    expect(items.filter((item) => item.spicyLevel === 3).length).toBeGreaterThanOrEqual(1);
  });

  it("跨餐厅不串：第二家店的菜不出现在川味小馆的菜单里", async () => {
    const response = await requestMenuByCode("AC-T00001");
    expect(response.statusCode).toBe(200);

    const body = response.json();
    const items = collectItems(body);

    for (const item of items) {
      expect(item.id).not.toBe(TEMP.itemId);
    }

    const raw = JSON.stringify(body);
    expect(raw).not.toContain(OTHER_ITEM_NAME);
    expect(raw).not.toContain(TEMP.restaurantId);
    expect(raw).not.toContain(TEMP.categoryId);

    // 两家店都有叫「凉菜」的分类，川味小馆这边仍然是它自己的 4 道
    const cold = (body.categories as MenuSection[]).find((category) => category.name === "凉菜");

    expect(cold?.id).toBe(await findSeedCategoryId("凉菜"));
    expect(cold?.items).toHaveLength(4);
  });

  it("AC-DISABLED（码已停用）→ 410 code_disabled", async () => {
    const response = await requestMenuByCode("AC-DISABLED");

    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual({ error: "code_disabled" });
  });

  it("码可用时能查；只把助手停用后同一个码也变 410", async () => {
    // 助手挂在川味小馆下，不挂桌
    await db.insert(agents).values({
      id: TEMP.agentId,
      restaurantId,
      name: "C07b 临时助手",
      kind: "venue",
      businessType: "restaurant",
      status: "active",
    });

    await db.insert(agentCodes).values({
      id: TEMP.codeRowId,
      codeId: TEMP_CODE_ID,
      agentId: TEMP.agentId,
      status: "active",
    });

    // 先证明这个码本身是好的（此时助手还是 active）
    const before = await requestMenuByCode(TEMP_CODE_ID);
    expect(before.statusCode).toBe(200);
    // C24a：店铺信息多了 address / phone / coverImage（新的精确字段列表）
    expect(before.json().restaurant).toEqual({
      id: restaurantId,
      name: "川味小馆",
      address: "上海市徐汇区示例路 88 号",
      phone: "028-8888-0000",
      coverImage: null,
    });

    // 只停用助手，码保持 active
    await db.update(agents).set({ status: "disabled" }).where(eq(agents.id, TEMP.agentId));

    const after = await requestMenuByCode(TEMP_CODE_ID);
    expect(after.statusCode).toBe(410);
    expect(after.json()).toEqual({ error: "code_disabled" });
  });

  it("码不存在 / 格式不对 → 404 code_not_found（不是 400，也不是 500）", async () => {
    const samples = [
      "AC-NOPE0000",
      encodeURIComponent("ac-t00001"),
      encodeURIComponent("' OR 1=1"),
      encodeURIComponent("A".repeat(500)),
    ];

    for (const sample of samples) {
      const response = await requestMenuByCode(sample);

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "code_not_found" });
    }
  });

  it("带乱写的 Authorization 头照样 200（公开接口）", async () => {
    const response = await requestMenuByCode("AC-T00001", {
      authorization: "Bearer totally-wrong-token",
    });

    expect(response.statusCode).toBe(200);
  });

  it("按餐厅 id 的两个旧公开路由已经删掉（404）", async () => {
    const menuByRestaurant = await app.inject({
      method: "GET",
      url: `/api/restaurants/${restaurantId}/menu`,
    });
    expect(menuByRestaurant.statusCode).toBe(404);

    const itemByRestaurant = await app.inject({
      method: "GET",
      url: `/api/restaurants/${restaurantId}/menu-items/${await findSeedItemId("麻婆豆腐")}`,
    });
    expect(itemByRestaurant.statusCode).toBe(404);
  });
});

describe("查询函数直接调用（不走 HTTP，C09 的工具会这样用）", () => {
  it("getRestaurantMenu(川味小馆) 和接口返回的 body 完全一致", async () => {
    const response = await requestMenuByCode("AC-T00001");
    expect(response.statusCode).toBe(200);

    await expect(getRestaurantMenu(db, restaurantId)).resolves.toEqual(response.json());
  });

  it("getRestaurantMenu(第二家店) 只有它自己那个分类和那 1 道菜", async () => {
    const menu = await getRestaurantMenu(db, TEMP.restaurantId);

    expect(menu).not.toBeNull();
    expect(menu?.categories).toHaveLength(1);
    expect(menu?.categories[0]?.name).toBe("凉菜");
    expect(menu?.categories[0]?.items).toHaveLength(1);
    expect(menu?.categories[0]?.items[0]?.name).toBe(OTHER_ITEM_NAME);
  });

  it("getRestaurantMenu：餐厅不存在或 id 不是 uuid → null（不抛错）", async () => {
    await expect(getRestaurantMenu(db, MISSING_RESTAURANT_ID)).resolves.toBeNull();
    await expect(getRestaurantMenu(db, "not-a-uuid")).resolves.toBeNull();
  });

  it("getMenuItem(麻婆豆腐) 内容对，字段正好 7 个", async () => {
    const item = await getMenuItem(db, restaurantId, await findSeedItemId("麻婆豆腐"));

    expect(item).not.toBeNull();
    expect(item?.priceCents).toBe(2800);
    expect(item?.spicyLevel).toBe(2);
    expect(item?.category.name).toBe("热菜");

    expect(Object.keys(item ?? {}).sort()).toEqual([
      "category",
      "description",
      "id",
      "name",
      "priceCents",
      "spicyLevel",
      "tags",
    ]);
  });

  it("getMenuItem(下架的毛血旺) → null", async () => {
    await expect(getMenuItem(db, restaurantId, await findSeedItemId("毛血旺"))).resolves.toBeNull();
  });

  it("getMenuItem：别家店的菜返回 null，但问对餐厅就查得到", async () => {
    await expect(getMenuItem(db, restaurantId, TEMP.itemId)).resolves.toBeNull();

    const own = await getMenuItem(db, TEMP.restaurantId, TEMP.itemId);

    expect(own).not.toBeNull();
    expect(own?.name).toBe(OTHER_ITEM_NAME);
  });

  it("getMenuItem：餐厅不存在 / 菜不存在 / id 不是 uuid → null（不抛错）", async () => {
    await expect(
      getMenuItem(db, MISSING_RESTAURANT_ID, await findSeedItemId("麻婆豆腐")),
    ).resolves.toBeNull();
    await expect(getMenuItem(db, restaurantId, randomUUID())).resolves.toBeNull();
    await expect(getMenuItem(db, restaurantId, "abc")).resolves.toBeNull();
  });
});

import { execFileSync } from "node:child_process";
import path from "node:path";

import { config } from "dotenv";
import { and, arrayContains, eq, ne, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, it } from "vitest";

import {
  agentCodes,
  agents,
  cinemas,
  createDb,
  films,
  halls,
  genericMerchants,
  malls,
  menuCategories,
  menuItemAddons,
  menuItems,
  menuItemVariants,
  restaurants,
  showtimes,
  tables,
  type MenuTag,
} from "../src/index";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
// 这里故意不用 import.meta.url：本仓库 tsconfig 是 NodeNext + CJS，typecheck 会拒绝 import.meta。
const repoRoot = path.resolve(process.cwd(), "../..");

// 本地没设 DATABASE_URL 时回落到仓库根目录的 .env；
// 已存在的环境变量不会被覆盖，所以 CI 里直接用 CI 注入的值。
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

const expectedCounts = {
  malls: 1,
  genericMerchants: 2,
  restaurants: 2,
  cinemas: 1,
  films: 3,
  halls: 2,
  // 44 天 × 2 厅 × 4 场（窗口从「30 天前」起，见 database/seeds/seed.ts）
  showtimes: 352,
  tables: 14,
  agents: 20,
  agentCodes: 15,
  activeCodes: 14,
  disabledCodes: 1,
  menuCategories: 7,
  menuItems: 25,
  availableMenuItems: 23,
  unavailableMenuItems: 2,
  // C23a：水煮鱼/米饭/酸梅汤 各 2 个规格 = 6；水煮鱼 3 + 麻婆豆腐 1 + 担担面 1 = 5
  menuItemVariants: 6,
  menuItemAddons: 5,
};

async function countRows(table: PgTable): Promise<number> {
  const [row] = await db.select({ value: sql<number>`count(*)::int` }).from(table);
  return row?.value ?? 0;
}

async function countCodes(status: "active" | "disabled"): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(agentCodes)
    .where(eq(agentCodes.status, status));
  return row?.value ?? 0;
}

async function countAvailableMenuItems(): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(menuItems)
    .where(eq(menuItems.isAvailable, true));
  return row?.value ?? 0;
}

async function countUnavailableMenuItems(): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(menuItems)
    .where(eq(menuItems.isAvailable, false));
  return row?.value ?? 0;
}

/** 在售菜里带某个标签的条数。参数收窄成 MenuTag，`[tag]` 才推得成 MenuTag[] */
async function countAvailableTagged(tag: MenuTag): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(menuItems)
    .where(and(eq(menuItems.isAvailable, true), arrayContains(menuItems.tags, [tag])));
  return row?.value ?? 0;
}

async function readCounts() {
  return {
    malls: await countRows(malls),
    genericMerchants: await countRows(genericMerchants),
    restaurants: await countRows(restaurants),
    cinemas: await countRows(cinemas),
    films: await countRows(films),
    halls: await countRows(halls),
    showtimes: await countRows(showtimes),
    tables: await countRows(tables),
    agents: await countRows(agents),
    agentCodes: await countRows(agentCodes),
    activeCodes: await countCodes("active"),
    disabledCodes: await countCodes("disabled"),
    menuCategories: await countRows(menuCategories),
    menuItems: await countRows(menuItems),
    availableMenuItems: await countAvailableMenuItems(),
    unavailableMenuItems: await countUnavailableMenuItems(),
    menuItemVariants: await countRows(menuItemVariants),
    menuItemAddons: await countRows(menuItemAddons),
  };
}

afterAll(async () => {
  // 关闭连接，避免进程挂住
  await db.$client.end();
});

describe("种子数据", () => {
  it("各表条数、active / disabled 码数量都正确", async () => {
    await expect(readCounts()).resolves.toEqual(expectedCounts);
  });

  it("在仓库根目录重跑一次 db:seed，条数完全不变", async () => {
    execFileSync("pnpm", ["db:seed"], { cwd: repoRoot, stdio: "inherit" });

    await expect(readCounts()).resolves.toEqual(expectedCounts);
  });

  it("C24a：川味小馆有演示电话；种子菜和分类默认全部已发布、全天供应、没图", async () => {
    const [restaurant] = await db
      .select({ phone: restaurants.phone, coverImage: restaurants.coverImage })
      .from(restaurants)
      .where(eq(restaurants.id, "a0000000-0000-4000-8000-000000000002"));
    expect(restaurant).toEqual({ phone: "028-8888-0000", coverImage: null });

    const [unpublishedItems] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .where(eq(menuItems.isPublished, false));
    expect(unpublishedItems?.value ?? -1).toBe(0);

    const [withImage] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .where(sql`${menuItems.image} IS NOT NULL`);
    expect(withImage?.value ?? -1).toBe(0);

    const [limitedCategories] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuCategories)
      .where(sql`${menuCategories.isPublished} = false OR ${menuCategories.availableFrom} IS NOT NULL`);
    expect(limitedCategories?.value ?? -1).toBe(0);
  });

  it("每道菜的 restaurant_id 都等于它所属分类的 restaurant_id", async () => {
    const [row] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(ne(menuItems.restaurantId, menuCategories.restaurantId));

    expect(row?.value ?? 0).toBe(0);
  });

  it("下架的菜里至少一道不辣", async () => {
    const [row] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .where(and(eq(menuItems.isAvailable, false), eq(menuItems.spicyLevel, 0)));

    // 老鸭汤是下架的辣度 0；「不吃辣」的场景不能只剩辣菜可选
    expect(row?.value ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("在售菜的标签数量够用", async () => {
    // 用 >=，不要写死成等于当前值 —— 以后加菜不该让这条误报
    expect(await countAvailableTagged("contains_cilantro")).toBeGreaterThanOrEqual(4);
    expect(await countAvailableTagged("contains_peanut")).toBeGreaterThanOrEqual(2);
    expect(await countAvailableTagged("vegetarian")).toBeGreaterThanOrEqual(4);
  });
});

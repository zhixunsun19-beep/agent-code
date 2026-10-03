import { execFileSync } from "node:child_process";
import path from "node:path";

import { config } from "dotenv";
import { eq, ne, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, it } from "vitest";

import {
  agentCodes,
  agents,
  createDb,
  menuCategories,
  menuItems,
  restaurants,
  tables,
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
  restaurants: 1,
  tables: 10,
  agents: 10,
  agentCodes: 11,
  activeCodes: 10,
  disabledCodes: 1,
  menuCategories: 5,
  menuItems: 22,
  availableMenuItems: 20,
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

async function readCounts() {
  return {
    restaurants: await countRows(restaurants),
    tables: await countRows(tables),
    agents: await countRows(agents),
    agentCodes: await countRows(agentCodes),
    activeCodes: await countCodes("active"),
    disabledCodes: await countCodes("disabled"),
    menuCategories: await countRows(menuCategories),
    menuItems: await countRows(menuItems),
    availableMenuItems: await countAvailableMenuItems(),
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

  it("每道菜的 restaurant_id 都等于它所属分类的 restaurant_id", async () => {
    const [row] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(ne(menuItems.restaurantId, menuCategories.restaurantId));

    expect(row?.value ?? 0).toBe(0);
  });
});

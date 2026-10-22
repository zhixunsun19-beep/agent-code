import { execFileSync } from "node:child_process";
import path from "node:path";

import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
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
  restaurants,
  showtimes,
  tables,
} from "../src/index";

const repoRoot = path.resolve(process.cwd(), "../..");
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
  showtimes: 352,
  tables: 14,
  agents: 20,
  agentCodes: 15,
  activeCodes: 14,
  disabledCodes: 1,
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
  };
}

afterAll(async () => {
  await db.$client.end();
});

describe("种子数据", () => {
  it("各表条数、active / [REDACTED] 码数量都正确", async () => {
    await expect(readCounts()).resolves.toEqual(expectedCounts);
  });

  it("在仓库根目录重跑一次 db:seed，条数完全不变", async () => {
    execFileSync("pnpm", ["db:seed"], { cwd: repoRoot, stdio: "inherit" });
    await expect(readCounts()).resolves.toEqual(expectedCounts);
  });

  it("C24a：川味小馆仍有演示电话（点餐菜单不再灌种子）", async () => {
    const [restaurant] = await db
      .select({ phone: restaurants.phone, coverImage: restaurants.coverImage })
      .from(restaurants)
      .where(eq(restaurants.id, "a0000000-0000-4000-8000-000000000002"));
    expect(restaurant).toEqual({ phone: "028-8888-0000", coverImage: null });
  });
});

import { execFileSync } from "node:child_process";
import path from "node:path";

import { config } from "dotenv";
import { eq, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, it } from "vitest";

import {
  agentCodes,
  agentStatusEnum,
  agents,
  cinemas,
  createDb,
  genericMerchants,
  malls,
  restaurants,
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
  malls: 2,
  genericMerchants: 73,
  restaurants: 2,
  cinemas: 1,
  tables: 14,
  agents: 92,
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

  it("C37b：华新演示店已从启用商场撤到归档，发现列表不含华新川菜", async () => {
    const activeId = "a2000000-0000-4000-8000-000000000001";
    const archiveId = "a2000000-0000-4000-8000-00000000ae01";
    const rows = await db
      .select({
        name: genericMerchants.name,
        published: genericMerchants.isPublished,
        address: genericMerchants.address,
        mallId: agents.mallId,
        discoverable: agents.discoverableInMall,
      })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id));
    const inActive = rows.filter((row) => row.mallId === activeId);
    expect(inActive.some((row) => row.name.includes("华新"))).toBe(false);
    expect(inActive.some((row) => row.address.includes("华新商场·重庆"))).toBe(false);
    const archived = rows.filter((row) => row.mallId === archiveId && row.address.includes("华新商场·重庆"));
    expect(archived.length).toBeGreaterThanOrEqual(36);
    expect(archived.every((row) => row.published === false)).toBe(true);
    expect(archived.every((row) => row.discoverable === false)).toBe(true);
    expect(inActive.some((row) => row.name === "试点占位店")).toBe(false);
    expect(inActive.filter((row) => row.published).length).toBeGreaterThanOrEqual(34);
    const [archiveAgent] = await db
      .select({ status: agents.status })
      .from(agents)
      .where(eq(agents.id, "c2000000-0000-4000-8000-00000000ae01"));
    expect(archiveAgent?.status).toBe(agentStatusEnum.enumValues[1]);
    expect(inActive.some((row) => row.name.includes("优衣库"))).toBe(true);
    expect(inActive.some((row) => row.name.includes("Apple"))).toBe(true);
  });
});

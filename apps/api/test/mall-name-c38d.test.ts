/**
 * C38d：0046 占位名清理。启用商场默认名是龙湖·北城天街；迁移只改占位，不覆盖自定义名。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { createDb, malls } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const ACTIVE = "a2000000-0000-4000-8000-000000000001";

afterAll(async () => {
  await db.$client.end();
});

describe("C38d：占位商场名", () => {
  it("种子启用商场名不是占位", async () => {
    const [row] = await db.select({ name: malls.name }).from(malls).where(eq(malls.id, ACTIVE));
    expect(row?.name).toBe("龙湖·北城天街");
    expect(row?.name).not.toMatch(/试点商场（重庆）|华新商场/);
  });

  it("0049 只 WHERE 占位名；0046 注释指向 Phase24 清理", () => {
    const cleanup = readFileSync(path.join(repoRoot, "database/migrations/0049_pilot_mall_name_cleanup.sql"), "utf8");
    expect(cleanup).toContain("Phase24 清理");
    expect(cleanup).toContain("试点商场（重庆）");
    expect(cleanup).toContain("华新商场");
    expect(cleanup).toContain("AND \"name\" IN");
    const legacy = readFileSync(path.join(repoRoot, "database/migrations/0046_pilot_mall_profile.sql"), "utf8");
    expect(legacy).toContain("0049_pilot_mall_name_cleanup");
  });
});

/**
 * C33a：generic_merchants 新列 —— faq / category / is_published / published_at。
 */
import path from "node:path";

import { createDb, genericMerchants } from "@agent-code/db";
import { config } from "dotenv";
import { inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");
const db = createDb(databaseUrl);

const CLOTHING_GENERIC_ID = "a4000000-0000-4000-8000-000000000001";
const JEWELRY_GENERIC_ID = "a4000000-0000-4000-8000-000000000002";

afterAll(async () => {
  await db.$client.end();
});

describe("C33a：建表", () => {
  it("种子里的服装 / 首饰店是已上架，类别分别是服装 / 首饰，faq 默认空数组", async () => {
    const rows = await db
      .select()
      .from(genericMerchants)
      .where(inArray(genericMerchants.id, [CLOTHING_GENERIC_ID, JEWELRY_GENERIC_ID]));
    expect(rows).toHaveLength(2);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(CLOTHING_GENERIC_ID)?.category).toBe("服装");
    expect(byId.get(JEWELRY_GENERIC_ID)?.category).toBe("首饰");
    for (const r of rows) {
      expect(r.isPublished).toBe(true);
      expect(r.publishedAt).not.toBeNull();
      expect(Array.isArray(r.faq)).toBe(true);
    }
  });

  it("类别不在六类里时数据库拒绝", async () => {
    await expect(
      db.execute(
        sql`UPDATE generic_merchants SET category = ${"餐厅"} WHERE id = ${CLOTHING_GENERIC_ID}`,
      ),
    ).rejects.toThrow();
  });
});

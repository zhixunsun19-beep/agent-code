/**
 * C37b：龙湖·北城天街 34 家种子。楼层未核写入 unit_number；无核实 URL。
 */
import path from "node:path";

import { agents, createDb, genericMerchants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { BEICHENG_SHOPS, beichengAgentId } from "../../../database/seeds/beicheng-merchants";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ACTIVE = "a2000000-0000-4000-8000-000000000001";
const db = createDb(databaseUrl);

afterAll(async () => {
  await db.$client.end();
});

describe("C37b：北城天街 34 家", () => {
  it("清单 34 家都在启用商场且已上架；无华新；无编造 url", async () => {
    expect(BEICHENG_SHOPS).toHaveLength(34);
    const rows = await db
      .select({
        name: genericMerchants.name,
        published: genericMerchants.isPublished,
        entries: genericMerchants.mobileEntries,
        mallId: agents.mallId,
        floor: agents.floor,
        unit: agents.unitNumber,
      })
      .from(genericMerchants)
      .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
      .where(eq(agents.id, beichengAgentId(1)));
    expect(rows[0]?.mallId).toBe(ACTIVE);
    expect(rows[0]?.published).toBe(true);
    expect(rows[0]?.floor).toBe(1);

    for (const shop of BEICHENG_SHOPS) {
      const [row] = await db
        .select({
          name: genericMerchants.name,
          published: genericMerchants.isPublished,
          entries: genericMerchants.mobileEntries,
          mallId: agents.mallId,
          floor: agents.floor,
          unit: agents.unitNumber,
          url: genericMerchants.externalUrl,
        })
        .from(genericMerchants)
        .innerJoin(agents, eq(agents.genericMerchantId, genericMerchants.id))
        .where(eq(agents.id, beichengAgentId(shop.n)));
      expect(row?.name).toBe(shop.name);
      expect(row?.mallId).toBe(ACTIVE);
      expect(row?.published).toBe(true);
      expect(row?.url).toBeNull();
      expect(row?.unit).toBe(shop.unitNumber);
      expect(row?.floor ?? null).toBe(shop.floor);
      for (const entry of row?.entries ?? []) {
        expect(entry.url).toBeFalsy();
        expect(entry.search_hint.length).toBeGreaterThan(0);
      }
    }
  });
});

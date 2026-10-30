/**
 * C37b / C38b / C41b：龙湖·北城天街 34 家种子。楼层未核写入 unit_number；仅补核表 6 条 https 可核验；Phase27 再核 3 家楼层、0 条新 verified。
 */
import path from "node:path";

import { agents, createDb, genericMerchants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  BEICHENG_SHOPS,
  FLOOR_UNVERIFIED_SOURCE,
  beichengAgentId,
} from "../../../database/seeds/beicheng-merchants";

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
      expect(row?.unit).toBe(shop.unitNumber);
      expect(row?.floor ?? null).toBe(shop.floor);
      const urls = (row?.entries ?? []).map((entry) => entry.url).filter(Boolean);
      if (shop.verifiedUrl) {
        expect(urls).toContain(shop.verifiedUrl);
        expect(row?.entries?.some((entry) => entry.url === shop.verifiedUrl && entry.verified === true)).toBe(true);
        expect(row?.url).toBe(shop.verifiedUrl);
      } else {
        expect(urls).toEqual([]);
        expect(row?.url).toBeNull();
      }
      for (const entry of row?.entries ?? []) {
        expect(entry.search_hint.length).toBeGreaterThan(0);
      }
    }
  });

  it("C38a/C41b：星巴克保持未核；Phase27 后约 22 家楼层仍未核", () => {
    const wang = BEICHENG_SHOPS.find((shop) => shop.n === 8);
    const vintage = BEICHENG_SHOPS.find((shop) => shop.n === 27);
    const starbucks = BEICHENG_SHOPS.find((shop) => shop.n === 25);
    expect(wang?.unitNumber).toBe("X馆 LG-016、LG-017");
    expect(wang?.floor).toBe(-1);
    expect(wang?.floorUnverified).toBe(false);
    expect(vintage?.unitNumber).toBe("X馆 LG-015");
    expect(vintage?.floor).toBe(-1);
    expect(starbucks?.floorUnverified).toBe(true);
    expect(starbucks?.unitNumber).toContain("不以单源定层");
    const stillOpen = BEICHENG_SHOPS.filter((shop) =>
      [6, 7, 9, 11, 12, 14, 15, 16, 17, 19, 20, 21, 22, 24, 25, 26, 28, 29, 30, 31, 33, 34].includes(shop.n),
    );
    expect(stillOpen).toHaveLength(22);
    expect(stillOpen.every((shop) => shop.floorUnverified && shop.unitNumber.includes("未核"))).toBe(true);
    expect(BEICHENG_SHOPS.some((shop) => shop.unitNumber.includes(FLOOR_UNVERIFIED_SOURCE))).toBe(true);
  });

  it("C41b：本轮新核 3 家楼层；adidas mapdoor 不进 verified", () => {
    const adidas = BEICHENG_SHOPS.find((shop) => shop.n === 10);
    const keen = BEICHENG_SHOPS.find((shop) => shop.n === 13);
    const diandude = BEICHENG_SHOPS.find((shop) => shop.n === 32);
    expect(adidas?.unitNumber).toBe("新馆 LG层11号");
    expect(adidas?.floor).toBe(-1);
    expect(adidas?.floorUnverified).toBe(false);
    expect(adidas?.verifiedUrl).toBeUndefined();
    expect(keen?.unitNumber).toBe("B2馆-LG016");
    expect(keen?.floor).toBe(-1);
    expect(keen?.floorUnverified).toBe(false);
    expect(keen?.verifiedUrl).toBeUndefined();
    expect(diandude?.unitNumber).toBe("X馆 4F");
    expect(diandude?.floor).toBe(4);
    expect(diandude?.floorUnverified).toBe(false);
    expect(diandude?.verifiedUrl).toBeUndefined();
    expect(JSON.stringify(BEICHENG_SHOPS)).not.toMatch(/mapdoor\.com/i);
  });
});

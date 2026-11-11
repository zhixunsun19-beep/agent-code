/**
 * C47b：咖啡未点名发现跟种子覆盖一致；当前已发布种子仅星巴克一家。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { listDiscoverableMerchants, UNNAMED_DISCOVERY_GUIDE } from "../src/mall-skills";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const mallId = "a2000000-0000-4000-8000-000000000001";
const apiBaseUrl = "http://localhost:4000";
const ask = createDefaultAsk({ db, mallId, apiBaseUrl });

afterAll(async () => {
  await db.$client.end();
});

describe("C47b 咖啡未点名发现覆盖核对", () => {
  it("已发布种子中咖啡标签当前仅匹配星巴克", async () => {
    const published = await listDiscoverableMerchants(db, mallId, apiBaseUrl, new Date());
    const coffeeStores = published.filter((merchant) => merchant.tags.includes("咖啡"));

    expect(coffeeStores.map((merchant) => merchant.name)).toEqual([
      "星巴克（北城天街跨层概念店）",
    ]);
  });

  for (const question of ["有什么咖啡", "想喝咖啡"]) {
    it(`「${question}」返回实际匹配店且不编链`, async () => {
      const result = await ask({
        question,
        sessionId: `c47b-${question}`,
        script: [{ content: "还可以去 https://evil.test/coffee" }],
        onToolCall() {},
      });

      expect(result.merchants.map((merchant) => merchant.name)).toEqual([
        "星巴克（北城天街跨层概念店）",
      ]);
      expect(result.reply).toContain("星巴克");
      expect(result.reply).toContain("楼层待确认");
      expect(result.reply).toContain(UNNAMED_DISCOVERY_GUIDE);
      expect(result.reply).not.toMatch(/https?:\/\//i);
      expect(JSON.stringify(result)).not.toContain("evil.test");
      const first = result.merchants[0];
      const entryUrls = (first?.mobile_entries ?? [])
        .map((entry) => entry.url)
        .filter((url): url is string => Boolean(url));
      if (first?.external_url) {
        expect(first.external_url).toMatch(/^https:\/\//i);
        expect(entryUrls).toContain(first.external_url);
      } else {
        expect(entryUrls).toEqual([]);
      }
    });
  }
});

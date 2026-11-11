/**
 * C49b：发现列表卡可带本店已核验入口；无链只搜索引导；未点名怎么买不发任意购买链。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { clickableEntryUrl } from "../src/mobile-entries";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const ask = createDefaultAsk({
  db,
  mallId: "a2000000-0000-4000-8000-000000000001",
  apiBaseUrl: "http://localhost:4000",
});

afterAll(async () => {
  await db.$client.end();
});

describe("C49b 店卡跳转与无链降级", () => {
  it("想买衣服：回复正文无 http，店卡只带本店已核验链或搜索引导", async () => {
    const result = await ask({
      question: "想买衣服",
      sessionId: "c49b-clothes-cards",
      script: [{ content: "去 https://mapdoor.com/cn/fake 和 https://evil.test/x 买" }],
      onToolCall() {},
    });
    expect(result.merchants.length).toBeGreaterThan(0);
    expect(result.reply).not.toMatch(/https?:\/\//i);
    expect(JSON.stringify(result)).not.toMatch(/mapdoor|evil\.test/i);
    const verifiedCards = result.merchants.filter((merchant) => merchant.external_url);
    expect(verifiedCards.length).toBeGreaterThan(0);
    for (const merchant of result.merchants) {
      const clickable = (merchant.mobile_entries ?? []).filter((entry) => clickableEntryUrl(entry));
      if (merchant.external_url) {
        expect(merchant.external_url).toMatch(/^https:\/\//i);
        expect(clickable.some((entry) => entry.url === merchant.external_url)).toBe(true);
      } else {
        expect(clickable).toEqual([]);
        expect(merchant.mobile_entries.some((entry) => entry.label.includes("搜"))).toBe(true);
      }
    }
  });

  it("未点名怎么买：不发任意购买链，只请先点一家", async () => {
    const result = await ask({
      question: "怎么买",
      sessionId: "c49b-how-to-buy-unnamed",
      script: [{ content: "入口 https://www.apple.com.cn/retail/paradisewalkchongqing" }],
      onToolCall() {},
    });
    expect(result.reply).not.toMatch(/https?:\/\//i);
    expect(JSON.stringify(result.merchants)).not.toMatch(/https?:\/\//i);
  });
});

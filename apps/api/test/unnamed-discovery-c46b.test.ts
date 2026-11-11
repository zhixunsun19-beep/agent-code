/**
 * C46b / C49b：未点名品类发现保留店名 / 已核楼层；回复正文不贴链接。
 * 店卡可带本店已核验入口，不得带未核或他店链接；未点名「怎么买」仍不发任意购买链。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { UNNAMED_DISCOVERY_GUIDE, type MallAskResult } from "../src/mall-skills";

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

function expectSafeDiscovery(result: MallAskResult, bannedSubstrings: string[] = []): void {
  expect(result.reply).toContain(UNNAMED_DISCOVERY_GUIDE);
  expect(result.merchants.length).toBeGreaterThan(0);
  expect(result.reply).not.toMatch(/https?:\/\//i);
  expect(result.reply).not.toMatch(/mapdoor/i);
  const payload = JSON.stringify(result.merchants);
  for (const banned of bannedSubstrings) {
    expect(payload, banned).not.toContain(banned);
  }
  for (const merchant of result.merchants) {
    expect(merchant.name.length).toBeGreaterThan(0);
    const entryUrls = (merchant.mobile_entries ?? [])
      .map((entry) => entry.url)
      .filter((url): url is string => Boolean(url));
    if (merchant.external_url) {
      expect(merchant.external_url).toMatch(/^https:\/\//i);
      expect(merchant.external_url).not.toMatch(/mapdoor|javascript:/i);
      expect(entryUrls).toContain(merchant.external_url);
    } else {
      expect(entryUrls).toEqual([]);
    }
  }
}

describe("C46b 未点名品类发现", () => {
  it("「有什么运动鞋」列店但剥离 verified URL，并引导点名怎么买", async () => {
    const result = await ask({
      question: "有什么运动鞋",
      sessionId: "c46b-sneakers",
      script: [{ content: "推荐 https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk" }],
      onToolCall() {},
    });

    expectSafeDiscovery(result, ["alexanderwang.com", "evil.test"]);
    expect(result.merchants.some((merchant) => merchant.name.includes("HEAD"))).toBe(true);
  });

  it("「想喝咖啡」保留星巴克店名，全文无 http(s)", async () => {
    const result = await ask({
      question: "想喝咖啡",
      sessionId: "c46b-coffee",
      script: [{ content: "入口 https://www.apple.com.cn/retail/paradisewalkchongqing" }],
      onToolCall() {},
    });

    expectSafeDiscovery(result, ["apple.com.cn"]);
    expect(result.merchants.some((merchant) => merchant.name.includes("星巴克"))).toBe(true);
  });

  it("未点名「帮我下单」仍硬拒且不返回店或链接", async () => {
    const result = await ask({
      question: "帮我下单",
      sessionId: "c46b-write-refusal",
      onToolCall() {},
    });

    expect(result.reply).toContain("这个我这边不办理");
    expect(result.merchants).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/https?:\/\//i);
  });
});

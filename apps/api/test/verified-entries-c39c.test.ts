/**
 * C39c：补核表 6 条 verified https 稳定出现；无核验店只给搜索引导。
 * 含「怎么买 / 怎么去买」聊天路径（非仅硬拒下单）。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { asksHowToBuy } from "../src/mall-memory";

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

const VERIFIED_ORDER: Array<{ q: string; url: string }> = [
  { q: "帮我下单Apple 重庆北城天街", url: "https://www.apple.com.cn/retail/paradisewalkchongqing" },
  { q: "帮我下单MUJI", url: "https://www.muji.com.cn/cn/store/shoplist/500241" },
  { q: "帮我在优衣库下单", url: "https://www.amap.com/place/B0FFFQZHFU" },
  { q: "帮我下单HARMAY", url: "https://www.harmay.com/zh/stores" },
  { q: "帮我下单alexander wang", url: "https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk" },
  { q: "帮我下单American Vintage", url: "https://www.americanvintage-store.com/us/en/store?id=377" },
];

/** 评测官 / 3002 聊天常用：怎么买，不是帮我下单 */
const VERIFIED_HOW: Array<{ q: string; url: string; nameHint: string }> = [
  { q: "Apple 怎么买", url: "https://www.apple.com.cn/retail/paradisewalkchongqing", nameHint: "Apple" },
  { q: "MUJI 怎么买", url: "https://www.muji.com.cn/cn/store/shoplist/500241", nameHint: "MUJI" },
  { q: "优衣库怎么去买", url: "https://www.amap.com/place/B0FFFQZHFU", nameHint: "优衣库" },
];

function urlNeedle(url: string): string {
  return url.replace(/^https:\/\/www\./, "").replace(/^https:\/\//, "");
}

describe("C39c 已核验入口", () => {
  it("asksHowToBuy 识别怎么买 / 怎么去买", () => {
    expect(asksHowToBuy("Apple 怎么买")).toBe(true);
    expect(asksHowToBuy("优衣库怎么去买")).toBe(true);
    expect(asksHowToBuy("帮我下单Apple")).toBe(false);
    expect(asksHowToBuy("Apple 在几楼")).toBe(false);
  });

  it.each(VERIFIED_ORDER)("$q 硬拒答复含补核表 https", async ({ q, url }) => {
    const result = await ask({ question: q, sessionId: `c39c-${url.slice(-12)}`, onToolCall() {} });
    expect(result.reply).toContain("不办理");
    expect(result.reply).toContain(urlNeedle(url));
    expect(JSON.stringify(result.merchants)).not.toMatch(/uniqlo\.com/i);
  });

  it.each(VERIFIED_HOW)("$q 聊天路径露出本店 verified https，不甩无关店", async ({ q, url, nameHint }) => {
    const result = await ask({ question: q, sessionId: `c39c-how-${url.slice(-10)}`, onToolCall() {} });
    expect(result.reply).toContain(urlNeedle(url));
    expect(result.merchants.length).toBeGreaterThanOrEqual(1);
    expect(result.merchants.every((m) => m.name.toLowerCase().includes(nameHint.toLowerCase()))).toBe(true);
    const blob = JSON.stringify(result.merchants);
    expect(blob).toContain(url);
    // 点名问一家时，不要把别家已核验链塞进 merchants
    for (const other of VERIFIED_ORDER.map((row) => row.url)) {
      if (other === url) continue;
      expect(blob).not.toContain(other);
    }
  });

  it("星巴克无 verified https，只给搜索引导", async () => {
    const result = await ask({
      question: "帮我下单星巴克",
      sessionId: "c39c-starbucks-buy",
      onToolCall() {},
    });
    expect(result.reply).toContain("不办理");
    expect(result.reply).toMatch(/微信搜|美团搜/);
    expect(result.reply).not.toMatch(/https?:\/\//);
    expect(JSON.stringify(result)).not.toMatch(/starbucks\.com/i);
  });

  it("点都德怎么买：无 verified https，不泄漏别家已核验链", async () => {
    const result = await ask({
      question: "点都德怎么买",
      sessionId: "c39c-diandude-how",
      onToolCall() {},
    });
    expect(result.merchants.length).toBeGreaterThanOrEqual(1);
    expect(result.merchants.every((m) => m.name.includes("点都德"))).toBe(true);
    const blob = JSON.stringify(result);
    expect(blob).not.toMatch(/alexanderwang\.com/i);
    expect(blob).not.toMatch(/americanvintage-store\.com/i);
    expect(blob).not.toMatch(/apple\.com\.cn/i);
    expect(result.reply).not.toMatch(/https?:\/\//);
    expect(result.reply).toMatch(/微信搜|美团搜|点都德/);
  });
});

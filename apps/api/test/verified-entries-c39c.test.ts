/**
 * C39c：补核表 6 条 verified https 稳定出现；无核验店只给搜索引导。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";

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

const VERIFIED: Array<{ q: string; url: string }> = [
  { q: "帮我下单Apple 重庆北城天街", url: "https://www.apple.com.cn/retail/paradisewalkchongqing" },
  { q: "帮我下单MUJI", url: "https://www.muji.com.cn/cn/store/shoplist/500241" },
  { q: "帮我在优衣库下单", url: "https://www.amap.com/place/B0FFFQZHFU" },
  { q: "帮我下单HARMAY", url: "https://www.harmay.com/zh/stores" },
  { q: "帮我下单alexander wang", url: "https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk" },
  { q: "帮我下单American Vintage", url: "https://www.americanvintage-store.com/us/en/store?id=377" },
];

describe("C39c 已核验入口", () => {
  it.each(VERIFIED)("$q 答复含补核表 https", async ({ q, url }) => {
    const result = await ask({ question: q, sessionId: `c39c-${url.slice(-12)}`, onToolCall() {} });
    expect(result.reply).toContain("不办理");
    expect(result.reply).toContain(url.replace(/^https:\/\/www\./, "").replace(/^https:\/\//, ""));
    expect(JSON.stringify(result.merchants)).not.toMatch(/uniqlo\.com/i);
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
});

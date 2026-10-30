/**
 * C40c：未点名 / 多店「怎么买」不漏别家链、不编链；点都德无核验只搜索引导。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { clarifyHowToBuy } from "../src/mall-memory";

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

const LEAK = /apple\.com\.cn|muji\.com\.cn|harmay\.com|alexanderwang\.com|americanvintage-store\.com|amap\.com\/place/i;

function noHttp(text: string) {
  expect(text).not.toMatch(/https?:\/\//i);
}

describe("C40c 未点名 / 多店怎么买", () => {
  it("clarifyHowToBuy 未点名请点名，多店只列店名", () => {
    expect(clarifyHowToBuy([])).toMatch(/请先说一家店/);
    expect(clarifyHowToBuy([])).not.toMatch(/https?:\/\//);
    const multi = clarifyHowToBuy([{ name: "Apple 重庆北城天街" }, { name: "MUJI" }]);
    expect(multi).toContain("Apple 重庆北城天街");
    expect(multi).toContain("MUJI");
    expect(multi).toMatch(/再说一家/);
    expect(multi).not.toMatch(/https?:\/\//);
  });

  it("未点名「怎么买」不给 Apple 链，假模型文案也不采用", async () => {
    const result = await ask({
      question: "怎么买",
      sessionId: "c40c-unnamed-how",
      script: [{ content: "去 https://www.apple.com.cn/retail/paradisewalkchongqing 下单即可" }],
      onToolCall() {},
    });
    expect(result.reply).toMatch(/请先说一家店|点名/);
    noHttp(result.reply);
    expect(JSON.stringify(result)).not.toMatch(LEAK);
    expect(result.merchants).toEqual([]);
  });

  it("Apple 和 MUJI 怎么买：多店命中不输出任一家 verified", async () => {
    const result = await ask({
      question: "Apple 和 MUJI 怎么买",
      sessionId: "c40c-multi-how",
      script: [{ content: "Apple：https://www.apple.com.cn/retail/paradisewalkchongqing MUJI：https://www.muji.com.cn/cn/store/shoplist/500241" }],
      onToolCall() {},
    });
    expect(result.reply).toMatch(/不止一家|再说一家/);
    expect(result.reply).toMatch(/Apple|MUJI/);
    noHttp(result.reply);
    expect(JSON.stringify(result)).not.toMatch(LEAK);
    expect(result.merchants).toEqual([]);
  });

  it("点都德怎么买：无 verified https，不泄漏别家已核验链", async () => {
    const result = await ask({
      question: "点都德怎么买",
      sessionId: "c40c-diandude-how",
      script: [{ content: "可以去 https://www.apple.com.cn/retail/paradisewalkchongqing" }],
      onToolCall() {},
    });
    expect(result.merchants.length).toBeGreaterThanOrEqual(1);
    expect(result.merchants.every((m) => m.name.includes("点都德"))).toBe(true);
    const blob = JSON.stringify(result);
    expect(blob).not.toMatch(LEAK);
    noHttp(result.reply);
    expect(result.reply).toMatch(/微信搜|美团搜|点都德/);
  });
});

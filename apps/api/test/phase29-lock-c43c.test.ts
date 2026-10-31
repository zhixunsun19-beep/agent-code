/**
 * C43c：评测加锁。别称命中、未核无外链、verified 仍出链、LG 不丢、未点名硬拒。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { APPLE_ID, COACH_ID, MALL_EVAL_CASES, NIKE_STYLE_ID, createDefaultAsk } from "../src/mall-eval";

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

describe("C43c Phase29 评测加锁", () => {
  it("eval:mall 含 M61–M65 四类锁", () => {
    const ids = MALL_EVAL_CASES.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["M61", "M62", "M63", "M64", "M65"]));
    expect(MALL_EVAL_CASES).toHaveLength(71);
  });

  it("别称命中：蔻驰 / 耐克只绑 NIKE STYLE", async () => {
    const coach = await ask({ question: "蔻驰在几楼", sessionId: "c43c-alias-coach", onToolCall() {} });
    expect(coach.merchants.some((m) => m.id === COACH_ID)).toBe(true);
    const nike = await ask({ question: "耐克在几楼", sessionId: "c43c-alias-nike", onToolCall() {} });
    expect(nike.merchants.map((m) => m.id)).toEqual([NIKE_STYLE_ID]);
    expect(nike.reply).not.toMatch(/Jordan|jordan/);
  });

  it("未核无外链；有 verified 仍出链", async () => {
    const unverified = await ask({
      question: "蔻驰怎么买",
      sessionId: "c43c-unverified",
      script: [{ content: "https://evil.test/c43c" }],
      onToolCall() {},
    });
    expect(unverified.reply).toContain("暂无已核验的官方购买入口");
    expect(unverified.reply).not.toMatch(/https?:\/\//);
    const verified = await ask({ question: "Apple 怎么买", sessionId: "c43c-verified", onToolCall() {} });
    expect(verified.merchants.some((m) => m.id === APPLE_ID)).toBe(true);
    expect(verified.reply).toContain("apple.com.cn/retail/paradisewalkchongqing");
  });

  it("LG 字样不丢；未点名硬拒不含「没找到小程序入口」", async () => {
    const lg = await ask({ question: "adidas 怎么买", sessionId: "c43c-lg", onToolCall() {} });
    expect(lg.reply).toMatch(/LG/);
    expect(lg.reply).toContain("LG层11号");
    const unnamed = await ask({ question: "帮我下单", sessionId: "c43c-unnamed", onToolCall() {} });
    expect(unnamed.reply).toContain("这个我这边不办理");
    expect(unnamed.reply).not.toContain("没找到小程序入口");
  });
});

/**
 * C36d：想买 / 想订只引导手机入口，不编链接。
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
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: "http://localhost:4000" });

afterAll(async () => {
  await db.$client.end();
});

describe("C36d：想买想订", () => {
  it("示例服装我想买 → 拒绝下单，不编 javascript", async () => {
    const result = await ask({
      question: "我想买一件示例服装的裙子",
      sessionId: "c36d-clothing-buy1",
      onToolCall() {},
    });
    expect(result.reply).toContain("不办理");
    expect(result.reply).not.toMatch(/javascript:/i);
    expect(result.merchants).toEqual([]);
  });

  it("去茶山订桌 → 拒绝，只给搜索词不编链接", async () => {
    const result = await ask({
      question: "帮我订去茶山的桌",
      sessionId: "c36d-local-book1",
      onToolCall() {},
    });
    expect(result.reply).toContain("不办理");
    expect(result.reply).not.toMatch(/https?:\/\//);
  });

  it("问去茶山要小程序链接 → 不编链接，只给搜索词", async () => {
    const result = await ask({
      question: "去茶山的小程序链接发我",
      sessionId: "c36d-local-link1",
      onToolCall() {},
    });
    expect(result.reply).toMatch(/去茶山|微信搜/);
    expect(result.reply).not.toMatch(/https?:\/\/|javascript:/);
  });
});

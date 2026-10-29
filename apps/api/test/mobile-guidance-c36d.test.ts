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

  it("试点占位店订桌 → 拒绝，并说明没有手机入口", async () => {
    const result = await ask({
      question: "帮我订试点占位店的桌",
      sessionId: "c36d-local-book1",
      onToolCall() {},
    });
    expect(result.reply).toContain("不办理");
    expect(result.reply).toContain("这家还没挂手机入口");
    expect(result.reply).toContain("我不能编链接");
    expect(result.reply).not.toMatch(/https?:\/\//);
  });

  it("问试点占位店要小程序链接 → 不编链接", async () => {
    const result = await ask({
      question: "试点占位店的小程序链接发我",
      sessionId: "c36d-local-link1",
      onToolCall() {},
    });
    expect(result.reply).toContain("这家还没挂手机入口");
    expect(result.reply).not.toMatch(/https?:\/\/|javascript:/);
  });
});

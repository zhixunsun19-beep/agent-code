/**
 * C45b：「在哪里买 / 哪里能买」走购买入口；纯「在哪 / 在几楼」仍走楼层发现。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { asksFloor, asksHowToBuy } from "../src/mall-memory";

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

describe("C45b 购买入口与楼层问边界", () => {
  it("意图函数把在哪里买 / 哪里能买归购买，不归楼层", () => {
    for (const question of ["Apple 在哪里买", "Aesop 哪里能买"]) {
      expect(asksHowToBuy(question)).toBe(true);
      expect(asksFloor(question)).toBe(false);
    }
    expect(asksHowToBuy("Apple 在哪")).toBe(false);
    expect(asksFloor("Apple 在哪")).toBe(true);
  });

  it("Apple 在哪里买：回复已核验入口", async () => {
    const result = await ask({
      question: "Apple 在哪里买",
      sessionId: "c45b-apple-buy",
      onToolCall() {},
    });
    expect(result.reply).toContain("apple.com.cn/retail/paradisewalkchongqing");
  });

  it("Aesop 哪里能买：走统一未核话术且不编链接", async () => {
    const result = await ask({
      question: "Aesop 哪里能买",
      sessionId: "c45b-aesop-buy",
      onToolCall() {},
    });
    expect(result.reply).toContain("暂无已核验的官方购买入口");
    expect(result.reply).not.toMatch(/https?:\/\//i);
  });

  it("Apple 在哪：仍回答种子楼层，不混入购买入口", async () => {
    const result = await ask({
      question: "Apple 在哪",
      sessionId: "c45b-apple-floor",
      onToolCall() {},
    });
    expect(result.reply).toContain("L1（一层）");
    expect(result.reply).not.toContain("apple.com.cn");
  });
});

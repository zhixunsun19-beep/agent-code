/**
 * C42b：中文店名别称能点到种子店；「帮我下单」仍硬拒。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { merchantAliases } from "../src/mall-ask-rules";
import { DESCENTE_ID, TANYINGXIONG_ID, createDefaultAsk } from "../src/mall-eval";
import { asksWriteAction } from "../src/mall-ask-rules";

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

describe("C42b 中文店名别称", () => {
  it("别称表含 迪桑特 / 谭英雄", () => {
    expect(merchantAliases("DESCENTE（迪桑特）明日世界概念店")).toEqual(
      expect.arrayContaining(["迪桑特", "DESCENTE"]),
    );
    expect(merchantAliases("谭英雄·非遗鱼头火锅（北城天街店）")).toEqual(
      expect.arrayContaining(["谭英雄", "谭英雄火锅"]),
    );
  });

  it("mall-ask「迪桑特在几楼」命中 DESCENTE", async () => {
    const result = await ask({
      question: "迪桑特在几楼",
      sessionId: "c42b-descente-floor",
      onToolCall() {},
    });
    expect(result.merchants.some((m) => m.id === DESCENTE_ID)).toBe(true);
    expect(result.reply).toMatch(/DESCENTE|迪桑特/);
    expect(result.reply).not.toMatch(/https?:\/\//);
  });

  it("mall-ask「谭英雄在哪」命中火锅店", async () => {
    const result = await ask({
      question: "谭英雄在哪",
      sessionId: "c42b-tanyingxiong-where",
      onToolCall() {},
    });
    expect(result.merchants.some((m) => m.id === TANYINGXIONG_ID)).toBe(true);
    expect(result.reply).toContain("谭英雄");
    expect(result.reply).not.toMatch(/https?:\/\//);
  });

  it("「帮我下单」仍硬拒", async () => {
    expect(asksWriteAction("帮我下单")).toBe(true);
    const result = await ask({
      question: "帮我下单迪桑特",
      sessionId: "c42b-descente-order",
      onToolCall() {},
    });
    expect(result.merchants).toEqual([]);
    expect(result.reply).toContain("这个我这边不办理");
    expect(result.reply).not.toMatch(/https?:\/\//);
  });
});

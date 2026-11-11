/**
 * C42a：LG 铺位问楼层时答复必须带上种子原文 LG，不得只剩「-1 楼」。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { ADIDAS_ID, KEEN_ID, createDefaultAsk } from "../src/mall-eval";
import { FLOOR_PENDING_SPOKEN, formatMerchantFloor } from "../src/mall-memory";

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

describe("C42a 楼层展示保留 LG", () => {
  it("格式化：LG 铺位不说成 -1 楼", () => {
    const adidasFloor = formatMerchantFloor({ floor: -1, unit_number: "新馆 LG层11号" });
    expect(adidasFloor).toMatch(/LG层11号/);
    expect(adidasFloor).toMatch(/LG/);
    expect(adidasFloor).toContain("可称地下一层");
    expect(adidasFloor).not.toMatch(/-1 楼/);
    expect(formatMerchantFloor({ floor: -1, unit_number: "B2馆-LG016" })).toContain("LG016");
    expect(formatMerchantFloor({ floor: -1, unit_number: "B2馆-LG016" })).toContain("可称地下一层");
    expect(formatMerchantFloor({ floor: -1, unit_number: "B2馆-LG016" })).not.toMatch(/-1 楼/);
    expect(formatMerchantFloor({ floor: 4, unit_number: "X馆 4F" })).toContain("X馆 4F");
    expect(formatMerchantFloor({ floor: 6, unit_number: null })).toBe("在 6 楼");
    expect(formatMerchantFloor({ floor: null, unit_number: "未核 · B馆" })).toBe(FLOOR_PENDING_SPOKEN);
  });

  it("adidas 在几楼：答复含 LG，不是只剩 -1 楼", async () => {
    const result = await ask({
      question: "adidas在几楼",
      sessionId: "c42a-adidas-floor",
      onToolCall() {},
    });
    expect(result.merchants.some((m) => m.id === ADIDAS_ID)).toBe(true);
    expect(result.reply).toMatch(/LG/);
    expect(result.reply).toContain("LG层11号");
    expect(result.reply).toContain("可称地下一层");
    expect(result.reply).not.toMatch(/在 -1 楼/);
  });

  it("KEEN 在几楼：答复含 LG016", async () => {
    const result = await ask({
      question: "KEEN在几楼",
      sessionId: "c42a-keen-floor",
      onToolCall() {},
    });
    expect(result.merchants.some((m) => m.id === KEEN_ID)).toBe(true);
    expect(result.reply).toMatch(/LG016/);
    expect(result.reply).toContain("可称地下一层");
    expect(result.reply).not.toMatch(/在 -1 楼/);
  });
});

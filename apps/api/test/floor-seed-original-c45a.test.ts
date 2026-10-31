/**
 * C45a：已核楼层优先按种子 unit_number 原文展示，不用整数楼层替换馆层/铺位。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { formatMerchantFloor } from "../src/mall-memory";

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

describe("C45a 非 LG 馆层优先种子原文", () => {
  it("格式化保留 A馆 3F 与跨层铺位原文", () => {
    expect(formatMerchantFloor({ floor: 3, unit_number: "A馆 3F" })).toBe("在 A馆 3F（3 楼）");
    expect(formatMerchantFloor({ floor: 1, unit_number: "X馆 L1-023E & L2-023A" })).toBe(
      "在 X馆 L1-023E & L2-023A",
    );
  });

  it("优衣库在几楼：答复保留种子 A馆 3F", async () => {
    const result = await ask({
      question: "优衣库在几楼",
      sessionId: "c45a-uniqlo-floor",
      onToolCall() {},
    });
    expect(result.merchants.some((merchant) => merchant.name.includes("优衣库"))).toBe(true);
    expect(result.reply).toContain("A馆 3F");
  });

  it("HARMAY 在哪：答复保留种子 X馆 L1/L2 铺位", async () => {
    const result = await ask({
      question: "HARMAY 在哪",
      sessionId: "c45a-harmay-floor",
      onToolCall() {},
    });
    expect(result.merchants.some((merchant) => merchant.name.includes("HARMAY"))).toBe(true);
    expect(result.reply).toContain("X馆 L1-023E & L2-023A");
  });
});

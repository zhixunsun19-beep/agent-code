/**
 * C49c：店卡带楼层与业态；有官方 Logo 时用本地 /logos/ 路径，否则为 null，不外链、不编造。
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

const INTERNAL = /楼层未核|薄名片|Phase\d+/;

describe("C49c：发现店卡带楼层与业态，不编造 Logo", () => {
  it("想买衣服的店卡含 floor_label / shop_category，Logo 只用本地路径", async () => {
    const result = await ask({
      question: "想买衣服",
      sessionId: "c49c-clothes-01",
      onToolCall() {},
    });
    expect(result.reply).not.toMatch(INTERNAL);
    expect(result.merchants.length).toBeGreaterThan(0);
    for (const merchant of result.merchants) {
      expect(merchant.floor_label.length).toBeGreaterThan(0);
      expect(merchant.floor_label).not.toMatch(/未核|Phase/);
      if (merchant.logo_url !== null) {
        expect(merchant.logo_url).toMatch(/^\/logos\/[a-z0-9][a-z0-9._-]*\.(png|svg|webp|jpe?g)$/i);
        expect(merchant.logo_url).not.toMatch(/^https?:/i);
      }
    }
    expect(result.merchants.some((merchant) => merchant.logo_url !== null)).toBe(true);
    const clothing = result.merchants.find(
      (merchant) => merchant.shop_category === "服装" || merchant.tags.includes("服装"),
    );
    expect(clothing).toBeTruthy();
  });
});

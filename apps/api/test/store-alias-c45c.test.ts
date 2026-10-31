/**
 * C45c：只给北城种子已有店补少量明确别称；禁止猛犸象误绑 mont-bell。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { EXTRA_STORE_ALIASES, findNamedMerchants } from "../src/mall-ask-rules";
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

const SHOPS = [
  { id: "pop-mart", name: "POP MART 泡泡玛特（北城天街购物广场店）" },
  { id: "harmay", name: "HARMAY 话梅（重庆龙湖北城天街店）" },
  { id: "aesop", name: "Aesop 伊索（重庆北城天街店）" },
  { id: "adidas", name: "adidas Originals" },
  { id: "echolac", name: "ECHOLAC 爱可乐" },
  { id: "mont-bell", name: "mont-bell" },
];

describe("C45c 明确别称小步扩容", () => {
  it.each([
    ["泡泡玛特在哪", "pop-mart"],
    ["话梅怎么买", "harmay"],
    ["伊索在几楼", "aesop"],
    ["阿迪在哪", "adidas"],
    ["阿迪达斯在哪", "adidas"],
    ["三叶草在哪", "adidas"],
    ["爱可乐在哪", "echolac"],
  ])("%s 只点到对应种子店", (question, expectedId) => {
    expect(findNamedMerchants(question, SHOPS).map((shop) => shop.id)).toEqual([expectedId]);
  });

  it("只新增五组明确映射，且不加入猛犸象", () => {
    const added = EXTRA_STORE_ALIASES.filter((row) =>
      ["POP MART", "HARMAY", "Aesop", "adidas Originals", "ECHOLAC"].includes(row.includes),
    );
    expect(added).toHaveLength(5);
    expect(added.flatMap((row) => row.aliases)).toEqual(
      expect.arrayContaining(["泡泡玛特", "话梅", "伊索", "阿迪", "阿迪达斯", "三叶草", "爱可乐"]),
    );
    expect(EXTRA_STORE_ALIASES.flatMap((row) => row.aliases)).not.toContain("猛犸象");
  });

  it("mall-ask 五组别称命中对应店", async () => {
    const cases = [
      ["泡泡玛特在哪", "POP MART"],
      ["话梅怎么买", "HARMAY"],
      ["伊索在几楼", "Aesop"],
      ["三叶草在哪", "adidas Originals"],
      ["爱可乐在哪", "ECHOLAC"],
    ] as const;
    for (const [question, name] of cases) {
      const result = await ask({
        question,
        sessionId: `c45c-${name}`,
        onToolCall() {},
      });
      expect(result.merchants.some((merchant) => merchant.name.includes(name))).toBe(true);
    }
  });

  it("猛犸象仍不命中 mont-bell，也不产生链接", async () => {
    expect(findNamedMerchants("猛犸象在哪里买", SHOPS)).toEqual([]);
    const result = await ask({
      question: "猛犸象在哪里买",
      sessionId: "c45c-no-mammoth",
      onToolCall() {},
    });
    expect(result.merchants).toEqual([]);
    expect(result.reply).not.toMatch(/mont-bell|https?:\/\//i);
  });
});

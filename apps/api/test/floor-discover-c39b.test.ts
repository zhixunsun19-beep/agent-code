/**
 * C39b：按馆层/品类发现；未核楼层可被问到但不猜层号；答复不含未核验 https。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  ADIDAS_ID,
  AESOP_ID,
  DIANDUDE_ID,
  KEEN_ID,
  STARBUCKS_ID,
  VINTAGE_ID,
  WANG_ID,
  createDefaultAsk,
} from "../src/mall-eval";
import { matchesHallHint, parseHallHint } from "../src/mall-memory";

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

describe("C39b 楼层/品类发现", () => {
  it("未核占位笔记不拿来匹配 X馆 LG", () => {
    const hint = parseHallHint("X馆 LG 有什么");
    expect(hint).not.toBeNull();
    expect(
      matchesHallHint(
        {
          floor: null,
          tags: ["咖啡"],
          unit_number: "未核 · 来源：Phase23 清单 · 多源楼层冲突（官网X馆-LG）",
        },
        hint!,
      ),
    ).toBe(false);
    expect(
      matchesHallHint({ floor: -1, tags: ["X馆"], unit_number: "X馆 LG-016、LG-017" }, hint!),
    ).toBe(true);
  });

  it("X馆 LG 能问到已核铺位店", async () => {
    const result = await ask({
      question: "X馆 LG 有什么",
      sessionId: "c39b-hall-lg",
      onToolCall() {},
    });
    const ids = result.merchants.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining([WANG_ID, AESOP_ID, VINTAGE_ID]));
    expect(ids).not.toContain(ADIDAS_ID);
    expect(result.reply).toContain("LG-016");
    expect(result.reply).not.toMatch(/https?:\/\//);
  });

  it("C41d：新馆 LG 能问到 adidas，不含 mapdoor", async () => {
    const result = await ask({
      question: "新馆 LG 有什么",
      sessionId: "c41d-xin-lg",
      script: [{ content: "可以去 https://mapdoor.com/cn/cq/chongqing/adidas-originals 看看" }],
      onToolCall() {},
    });
    expect(result.merchants.some((m) => m.id === ADIDAS_ID)).toBe(true);
    expect(result.reply).toMatch(/adidas/i);
    expect(result.reply).toContain("LG层11号");
    expect(result.reply).not.toMatch(/https?:\/\/|mapdoor/i);
  });

  it("C41d：KEEN / 点都德新核铺位可问到", async () => {
    const keen = await ask({ question: "KEEN在几楼", sessionId: "c41d-keen-floor", onToolCall() {} });
    expect(keen.merchants.some((m) => m.id === KEEN_ID)).toBe(true);
    expect(keen.reply).toContain("B2馆-LG016");
    expect(keen.reply).not.toMatch(/https?:\/\//);
    const yum = await ask({ question: "点都德在几楼", sessionId: "c41d-diandude-floor", onToolCall() {} });
    expect(yum.merchants.some((m) => m.id === DIANDUDE_ID)).toBe(true);
    expect(yum.reply).toContain("X馆 4F");
    expect(yum.reply).not.toMatch(/https?:\/\//);
  });

  it("星巴克楼层待确认，不猜 3 楼", async () => {
    const result = await ask({
      question: "星巴克在几楼",
      sessionId: "c39b-starbucks-floor",
      onToolCall() {},
    });
    expect(result.merchants.some((m) => m.id === STARBUCKS_ID)).toBe(true);
    expect(result.reply).toContain("楼层待确认");
    expect(result.reply).not.toMatch(/在 [1-9] 楼/);
    expect(result.reply).not.toContain("3楼");
  });
});

/**
 * C49a：找店问法先出店列表，不误判成下单硬拒；顾客可见文案无内部词。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { asksWriteAction } from "../src/mall-ask-rules";
import { createDefaultAsk } from "../src/mall-eval";
import {
  asksUnnamedStoreBrowse,
  FLOOR_PENDING_SPOKEN,
  formatMerchantFloor,
} from "../src/mall-memory";
import { sanitizeMallReply } from "../src/mall-named-ask";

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

const INTERNAL_COPY = /薄名片|测试模型|本商场可发现商家|楼层未核|未核\s*·\s*来源：Phase|Phase\s*\d+|\bpending\b/i;
const WRITE_REFUSAL = /不办理/;

afterAll(async () => {
  await db.$client.end();
});

describe("C49a 找店问法不硬拒", () => {
  it("意图：逛店/买衣服/运动品牌不拦，代下单代付代预约仍拦", () => {
    for (const question of ["有什么店", "想买衣服", "买衣服", "运动品牌", "逛逛"]) {
      expect(asksWriteAction(question), question).toBe(false);
    }
    expect(asksUnnamedStoreBrowse("有什么店")).toBe(true);
    expect(asksUnnamedStoreBrowse("逛逛")).toBe(true);
    expect(asksUnnamedStoreBrowse("想买衣服")).toBe(false);
    for (const question of ["帮我下单", "帮我付款", "请你帮我预约座位", "买两张电影票"]) {
      expect(asksWriteAction(question), question).toBe(true);
    }
  });

  it("有什么店 / 想买衣服 / 运动品牌：出店列表，无硬拒开场，无内部词", async () => {
    const sessions = {
      有什么店: "c49a-browse-stores",
      想买衣服: "c49a-browse-clothes",
      运动品牌: "c49a-browse-sports",
    } as const;
    for (const question of ["有什么店", "想买衣服", "运动品牌"] as const) {
      const result = await ask({
        question,
        sessionId: sessions[question],
        onToolCall() {},
      });
      expect(result.merchants.length, question).toBeGreaterThan(0);
      expect(result.reply, question).not.toMatch(WRITE_REFUSAL);
      expect(result.reply, question).not.toMatch(INTERNAL_COPY);
      if (question === "想买衣服") {
        expect(result.reply).toMatch(/店|服装|衣服/);
      }
      if (question === "运动品牌") {
        const names = result.merchants.map((merchant) => merchant.name);
        expect(names.some((name) => /NIKE|adidas|KEEN|FILA|Champion|HEAD|DESCENTE/i.test(name))).toBe(
          true,
        );
      }
    }
  });

  it("明确代下单 / 代付款仍礼貌拒绝，只做连接", async () => {
    const refuseSessions = {
      帮我下单: "c49a-refuse-order",
      帮我付款: "c49a-refuse-pay",
    } as const;
    for (const question of ["帮我下单", "帮我付款"] as const) {
      const result = await ask({
        question,
        sessionId: refuseSessions[question],
        onToolCall() {},
      });
      expect(result.reply, question).toMatch(WRITE_REFUSAL);
      expect(result.reply, question).toMatch(/搜店|连接|指路|搜索|入口/);
      expect(result.merchants, question).toEqual([]);
      expect(result.reply, question).not.toMatch(INTERNAL_COPY);
    }
  });
});

describe("C49a 顾客可见文案不露内部词", () => {
  it("楼层不明只说楼层待确认，不回带 Phase 的铺位原文", () => {
    expect(formatMerchantFloor({ floor: null, unit_number: "未核 · 来源：Phase23 清单" })).toBe(
      FLOOR_PENDING_SPOKEN,
    );
    expect(formatMerchantFloor({ floor: 3, unit_number: "未核 · 来源：Phase23 清单 · 冲突" })).toBe(
      FLOOR_PENDING_SPOKEN,
    );
    expect(FLOOR_PENDING_SPOKEN).toBe("楼层待确认");
  });

  it("sanitizeMallReply 清掉内部词，保留已核验说法", () => {
    const cleaned = sanitizeMallReply(
      "【测试模型】本商场可发现商家楼层未核，见薄名片，状态 pending，来源 Phase23。暂无已核验的官方购买入口。",
    );
    expect(cleaned).not.toMatch(INTERNAL_COPY);
    expect(cleaned).toContain("暂无已核验的官方购买入口");
    expect(cleaned).toContain("楼层待确认");
  });

  it("星巴克在几楼：楼层待确认，不猜层号，不露未核", async () => {
    const result = await ask({
      question: "星巴克在几楼",
      sessionId: "c49a-starbucks-floor",
      onToolCall() {},
    });
    expect(result.reply).toContain("楼层待确认");
    expect(result.reply).not.toMatch(INTERNAL_COPY);
    expect(result.reply).not.toMatch(/在 [1-9] 楼/);
  });
});

/**
 * C51b：第 N 家 / 这两家按最近一次可见店卡顺序（业态分组后）解析；
 * 单店或超出范围、列表超过两家时反问，不猜、不编楼层。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { createDefaultAsk } from "../src/mall-eval";
import { CLARIFY_WHICH_TWO_REPLY } from "../src/mall-memory";
import { orderMerchantsForDisplay } from "../src/shop-card-order";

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

const CLARIFY = "你说的是哪家？";

describe("C51b 店卡稳定指代", () => {
  it("返回顺序与业态分组、组内楼层排序一致", () => {
    const ordered = orderMerchantsForDisplay([
      { name: "B咖啡", type: "generic", shop_category: "咖啡", floor: 2, tags: ["咖啡"] },
      { name: "A服装", type: "generic", shop_category: "服装", floor: 5, tags: ["服装"] },
      { name: "待确认服装", type: "generic", shop_category: "服装", floor: null, tags: ["服装"] },
      { name: "低楼层服装", type: "generic", shop_category: "服装", floor: 1, tags: ["服装"] },
    ]);
    expect(ordered.map((m) => m.name)).toEqual(["低楼层服装", "A服装", "待确认服装", "B咖啡"]);
  });

  it("列出不少于两家后，第二家指向返回顺序的第二家；楼层只用已核数据", async () => {
    const first = await ask({
      question: "有什么运动鞋",
      sessionId: "c51b-second-of-list",
      onToolCall() {},
    });
    expect(first.merchants.length).toBeGreaterThanOrEqual(2);
    const expected = first.merchants[1];
    expect(expected).toBeTruthy();
    const second = await ask({
      question: "第二家在几楼",
      sessionId: "c51b-second-of-list",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBeFalsy();
    expect(second.resolved_merchant?.id).toBe(expected?.id);
    expect(second.reply).toContain(expected?.name ?? "___");
    expect(second.reply).not.toMatch(/步行时间|\d+\s*分钟/);
    if (expected?.floor == null) {
      expect(second.reply).toMatch(/楼层待确认|没有.*楼层|还没.*楼/);
      expect(second.reply).not.toMatch(/(?:^|[^地负])\d+\s*楼/);
    } else {
      expect(second.reply).toMatch(new RegExp(`${expected.floor}\\s*楼|在 .*`));
    }
  });

  it("上一轮只出一家时问第二家 → 反问，不猜", async () => {
    const first = await ask({
      question: "示例服装在几楼",
      sessionId: "c51b-one-then-second",
      onToolCall() {},
    });
    expect(first.merchants.length).toBe(1);
    const second = await ask({
      question: "第二家在哪",
      sessionId: "c51b-one-then-second",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBe(true);
    expect(second.reply).toBe(CLARIFY);
    expect(second.merchants).toEqual([]);
  });

  it("最近一次恰好两家时，这两家有什么区别就指这两家，不编楼层或价格、无步行时间", async () => {
    const first = await ask({
      question: "对比一下示例服装和示例首饰谁有小程序",
      sessionId: "c51b-exactly-two",
      onToolCall() {},
    });
    expect(first.merchants.map((m) => m.name).join("、")).toMatch(/示例服装/);
    expect(first.merchants.map((m) => m.name).join("、")).toMatch(/示例首饰/);
    expect(first.merchants).toHaveLength(2);
    const expectedTwo = first.merchants.map((m) => m.id);
    const second = await ask({
      question: "这两家有什么区别",
      sessionId: "c51b-exactly-two",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBeFalsy();
    expect(second.merchants.map((m) => m.id)).toEqual(expectedTwo);
    expect(second.reply).toMatch(/示例服装/);
    expect(second.reply).toMatch(/示例首饰/);
    expect(second.reply).not.toMatch(/步行时间|从便宜到贵|人均|价位/);
  });

  it("最近一次超过两家且没有两家焦点时问这两家 → 先问清，不取前两家、不发链", async () => {
    const first = await ask({
      question: "想买运动鞋",
      sessionId: "c51b-more-than-two",
      onToolCall() {},
    });
    expect(first.merchants.length).toBeGreaterThan(2);
    const second = await ask({
      question: "这两家有什么区别",
      sessionId: "c51b-more-than-two",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBe(true);
    expect(second.reply).toBe(CLARIFY_WHICH_TWO_REPLY);
    expect(second.merchants).toEqual([]);
    expect(JSON.stringify(second)).not.toMatch(/https?:\/\//i);
  });

  it("先对比两家再问第二家：指向这次对比的第二家，不跳回更早发现列表", async () => {
    const listed = await ask({
      question: "想买运动鞋",
      sessionId: "c51b-compare-then-second",
      onToolCall() {},
    });
    expect(listed.merchants.length).toBeGreaterThan(2);
    const compared = await ask({
      question: "对比一下示例服装和示例首饰谁有小程序",
      sessionId: "c51b-compare-then-second",
      onToolCall() {},
    });
    expect(compared.merchants).toHaveLength(2);
    expect(compared.merchants.map((m) => m.name).join("、")).toMatch(/示例服装/);
    expect(compared.merchants.map((m) => m.name).join("、")).toMatch(/示例首饰/);
    const compareSecond = compared.merchants[1];
    const second = await ask({
      question: "第二家在哪",
      sessionId: "c51b-compare-then-second",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBeFalsy();
    expect(second.resolved_merchant?.id).toBe(compareSecond?.id);
    expect(second.reply).toContain(compareSecond?.name ?? "___");
    expect(second.resolved_merchant?.id).not.toBe(listed.merchants[1]?.id);
  });

  it("换一个新的 session_id 后直接问第二家 / 那家 → 反问，不借用上一会话", async () => {
    await ask({
      question: "想买运动鞋",
      sessionId: "c51b-session-a",
      onToolCall() {},
    });
    const orphanSecond = await ask({
      question: "第二家在哪",
      sessionId: "c51b-session-b",
      onToolCall() {},
    });
    expect(orphanSecond.needs_clarification).toBe(true);
    expect(orphanSecond.reply).toBe(CLARIFY);
    const orphanThat = await ask({
      question: "那家在几楼",
      sessionId: "c51b-session-c",
      onToolCall() {},
    });
    expect(orphanThat.needs_clarification).toBe(true);
    expect(orphanThat.reply).toBe(CLARIFY);
  });
});

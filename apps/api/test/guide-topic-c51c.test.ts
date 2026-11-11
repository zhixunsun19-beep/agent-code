/**
 * C51c：改口问另一已有品类时清掉上一需求的筛选 / 便宜点 / 楼层，
 * 不要求先说「换个话题」；短期记忆按访客 + session 分桶，不清长期库。
 */
import { randomBytes } from "node:crypto";
import path from "node:path";

import { createFakeChatModel, createFakeEmbeddingProvider } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { createDefaultAsk } from "../src/mall-eval";
import { asksContinueSameDemand, detectCategory } from "../src/mall-memory";
import { beijingWallToUtc } from "../src/opening-at";
import { VISITOR_COOKIE } from "../src/visitor-id";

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

const SNEAKER = /NIKE|adidas|KEEN|FILA|Champion|DESCENTE|HEAD/;
const PRICE_LEAK = /价位|人均|从便宜到贵|比较便宜|[￥¥]|\d+\s*元/;

const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  embedding: createFakeEmbeddingProvider(),
  adminToken: "test-admin-c51c",
  apiBaseUrl: "http://localhost:4000",
  visitorChatIpRateLimiter: createRateLimiter({ limit: 10_000, windowMs: 60_000 }),
  externalNow: () => frozenNow,
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

function visitorCookie(): string {
  return randomBytes(24).toString("base64url");
}

async function visitorAsk(cookie: string, message: string, sessionId: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/mall/visitor-chat",
    headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
    payload: { message, session_id: sessionId },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    reply: string;
    merchants: Array<{ id: string; name: string; external_url?: string | null }>;
    followups?: string[];
  };
}

describe("C51c 话题切换与会话隔离", () => {
  it("再看看无新品类仍连续追问；含另一品类则视为换话题", () => {
    expect(asksContinueSameDemand("再看看")).toBe(true);
    expect(asksContinueSameDemand("再看看别的")).toBe(true);
    expect(detectCategory("有什么咖啡")).toBe("咖啡");
    expect(detectCategory("想吃火锅")).toBe("川菜");
    expect(detectCategory("想买衣服")).toBe("服装");
  });

  it("运动鞋之后问有什么咖啡：按新品类出店，不再限于运动鞋，也不套用旧楼层", async () => {
    const first = await ask({
      question: "想买运动鞋",
      sessionId: "c51c-switch-coffee",
      onToolCall() {},
    });
    expect(first.merchants.some((m) => SNEAKER.test(m.name))).toBe(true);

    const floored = await ask({
      question: "2楼有什么店",
      sessionId: "c51c-switch-coffee-floor",
      onToolCall() {},
    });
    expect(floored.merchants.length).toBeGreaterThan(0);

    const afterFloor = await ask({
      question: "有什么咖啡",
      sessionId: "c51c-switch-coffee-floor",
      onToolCall() {},
    });
    expect(afterFloor.merchants.some((m) => m.name.includes("星巴克"))).toBe(true);
    expect(afterFloor.merchants.every((m) => m.floor === 2)).toBe(false);

    const second = await ask({
      question: "有什么咖啡",
      sessionId: "c51c-switch-coffee",
      script: [{ content: "继续看 2 楼的 NIKE 和 adidas。" }],
      onToolCall() {},
    });
    expect(second.merchants.some((m) => m.name.includes("星巴克"))).toBe(true);
    expect(second.merchants.map((m) => m.name).join("、")).not.toMatch(SNEAKER);
    expect(second.reply).toMatch(/星巴克/);
    expect(second.reply).not.toMatch(SNEAKER);
  });

  it("想吃火锅同样清掉运动鞋筛选", async () => {
    await ask({
      question: "想买运动鞋",
      sessionId: "c51c-switch-hotpot",
      onToolCall() {},
    });
    const second = await ask({
      question: "想吃火锅",
      sessionId: "c51c-switch-hotpot",
      onToolCall() {},
    });
    expect(second.merchants.map((m) => m.name).join("、")).toMatch(/火锅|谭英雄/);
    expect(second.merchants.map((m) => m.name).join("、")).not.toMatch(SNEAKER);
  });

  it("先说便宜点再换到咖啡：咖啡结果无价位、不按便宜排", async () => {
    await ask({
      question: "想买运动鞋",
      sessionId: "c51c-cheaper-then-coffee",
      onToolCall() {},
    });
    await ask({
      question: "便宜点",
      sessionId: "c51c-cheaper-then-coffee",
      onToolCall() {},
    });
    const coffee = await ask({
      question: "有什么咖啡",
      sessionId: "c51c-cheaper-then-coffee",
      script: [{ content: "按便宜排：星巴克人均 30 元。" }],
      onToolCall() {},
    });
    expect(coffee.merchants.some((m) => m.name.includes("星巴克"))).toBe(true);
    expect(coffee.merchants.map((m) => m.name).join("、")).not.toMatch(SNEAKER);
    expect(coffee.reply).not.toMatch(PRICE_LEAK);
    expect(JSON.stringify(coffee.merchants)).not.toMatch(PRICE_LEAK);
    expect(coffee.reply).not.toMatch(/按便宜排/);
  });

  it("再看看（含糊）仍沿用运动鞋，不当成换话题", async () => {
    const first = await ask({
      question: "想买运动鞋",
      sessionId: "c51c-keep-looking",
      onToolCall() {},
    });
    const second = await ask({
      question: "再看看",
      sessionId: "c51c-keep-looking",
      onToolCall() {},
    });
    expect(second.merchants.length).toBeGreaterThan(0);
    expect(second.merchants.some((m) => SNEAKER.test(m.name))).toBe(true);
    expect(second.merchants.map((m) => m.name).join("、")).not.toMatch(/星巴克|谭英雄|示例服装/);
    expect(first.merchants.length).toBeGreaterThan(0);
  });

  it("说我们重新开始吧后再问那家 / 第二家 → 反问", async () => {
    await ask({
      question: "想买运动鞋",
      sessionId: "c51c-reset",
      onToolCall() {},
    });
    const reset = await ask({
      question: "我们重新开始吧",
      sessionId: "c51c-reset",
      onToolCall() {},
    });
    expect(reset.reply).toBeTruthy();
    const that = await ask({
      question: "那家在几楼",
      sessionId: "c51c-reset",
      onToolCall() {},
    });
    expect(that.needs_clarification).toBe(true);
    expect(that.reply).toBe("你说的是哪家？");
    const second = await ask({
      question: "第二家在哪",
      sessionId: "c51c-reset",
      onToolCall() {},
    });
    expect(second.needs_clarification).toBe(true);
  });

  it("访客 A 列出店后，访客 B 或另一 session 问第二家 / 那家得不到 A 的店或入口", async () => {
    const cookieA = visitorCookie();
    const cookieB = visitorCookie();
    const listed = await visitorAsk(cookieA, "想买运动鞋", "c51c-vis-a-sess");
    expect(listed.merchants.length).toBeGreaterThan(1);
    const urlsA = listed.merchants.map((m) => m.external_url).filter((url): url is string => Boolean(url));

    const otherSession = await visitorAsk(cookieA, "第二家怎么买", "c51c-vis-a-other");
    expect(otherSession.reply).toMatch(/哪家|哪两家|请先说/);
    expect(otherSession.merchants).toEqual([]);

    const visitorB = await visitorAsk(cookieB, "那家在几楼", "c51c-vis-b-sess");
    expect(visitorB.reply).toMatch(/哪家|请先说/);
    expect(visitorB.merchants).toEqual([]);
    const leaked = [...urlsA, ...listed.merchants.map((m) => m.name)].filter((item) => item.length > 0);
    const blob = `${visitorB.reply}${JSON.stringify(visitorB.merchants)}${otherSession.reply}${JSON.stringify(otherSession.merchants)}`;
    for (const item of leaked) {
      expect(blob).not.toContain(item);
    }
  });
});

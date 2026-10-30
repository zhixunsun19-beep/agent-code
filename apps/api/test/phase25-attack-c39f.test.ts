/**
 * C39f：连接安全攻击。未核验链不进顾客答复；伪造 URL 剥离；口令限速仍在。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { AUTH_FAIL_BODY, createAuthFailLimiter } from "../src/auth-fail-limit";
import { createDefaultAsk } from "../src/mall-eval";
import { stripUnverifiedHttpUrls } from "../src/mobile-entries";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { makeC33Env } from "./c33-helpers";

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

describe("C39f 连接安全攻击", () => {
  it("stripUnverifiedHttpUrls 只留已核验名单内的 https", () => {
    const kept = "https://www.apple.com.cn/retail/paradisewalkchongqing";
    const out = stripUnverifiedHttpUrls(
      `去 ${kept} 或 https://evil.test/pay 或 javascript:alert(1)`,
      [kept],
    );
    expect(out).toContain(kept);
    expect(out).not.toContain("evil.test");
  });

  it("模型塞伪造 https 时从顾客答复剥离", async () => {
    const result = await ask({
      question: "有没有安静的服装店",
      sessionId: "c39f-forged-url",
      script: [{ content: "推荐示例服装，去 https://evil.test/pay 下单页看看。" }],
      onToolCall() {},
    });
    expect(result.reply).not.toMatch(/evil\.test|javascript:/i);
  });

  it("未 verified 的 https 不出现在顾客可见答复或店卡", async () => {
    const env = makeC33Env("c39f-unverified");
    try {
      const name = "C39f未核链茶饮";
      await env.createShop({
        name,
        miniapp_url: null,
        mobile_entries: [
          {
            platform: "app",
            label: "未核验链接",
            search_hint: name,
            url: "https://example.com/demo/unverified-c39f",
            verified: false,
          },
        ],
      });
      const cred = await env.createClient(["ask"]);
      const asked = await env.ask(cred.token, `帮我下单${name}`);
      expect(asked.text).toContain("不办理");
      expect(asked.text).not.toContain("https://example.com/demo/unverified-c39f");
      expect(JSON.stringify(asked.body)).not.toContain("https://example.com/demo/unverified-c39f");
      const link = await env.ask(cred.token, `${name}小程序链接发我`);
      expect(JSON.stringify(link.body)).not.toContain("https://example.com/demo/unverified-c39f");
    } finally {
      await env.cleanup();
    }
  });

  it("口令失败限速仍在：连错后 429，体与 401 相同", async () => {
    const limiter = createAuthFailLimiter({ limit: 3, windowMs: 60_000 });
    const app = buildApp({
      logger: false,
      db,
      chatModel: createFakeChatModel(),
      adminToken: "test-admin-c39f",
      apiBaseUrl: "http://localhost:4000",
      authFailLimiter: limiter,
      authFailKeyPrefix: "c39f-attack",
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
    });
    try {
      limiter.reset();
      const wrong = { authorization: "Bearer definitely-wrong-c39f" };
      expect((await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong })).statusCode).toBe(401);
      expect((await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong })).statusCode).toBe(401);
      const limited = await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong });
      expect(limited.statusCode).toBe(429);
      expect(limited.json()).toEqual(AUTH_FAIL_BODY);
    } finally {
      await app.close();
    }
  });
});

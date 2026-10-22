import { randomBytes } from "node:crypto";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { VISITOR_COOKIE } from "../src/visitor-id";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const fake = createFakeChatModel();
const ipLimiter = createRateLimiter({ limit: 3, windowMs: 60_000 });
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: "test-admin-c34h",
  apiBaseUrl: "http://localhost:4000",
  visitorChatIpRateLimiter: ipLimiter,
  externalNow: () => frozenNow,
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

function visitorCookie(): string {
  return randomBytes(32).toString("base64url");
}

describe("C34h：匿名商场对话转发", () => {
  it("cookie 编号可问店；帮我下单不会生成订单", async () => {
    ipLimiter.reset();
    const cookie = visitorCookie();
    fake.script([{ content: "服装店在 2 楼。" }]);
    const ok = await app.inject({
      method: "POST",
      url: "/api/mall/visitor-chat",
      headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
      payload: { message: "服装店在几楼" },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as { reply: string };
    expect(body.reply.length).toBeGreaterThan(0);

    fake.script([]);
    const order = await app.inject({
      method: "POST",
      url: "/api/mall/visitor-chat",
      headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
      payload: { message: "帮我下单" },
    });
    expect(order.statusCode).toBe(200);
    expect((order.json() as { reply: string }).reply).toContain("不办理");
  });

  it("没有 cookie 被拒；请求体里的编号无效", async () => {
    ipLimiter.reset();
    const missing = await app.inject({
      method: "POST",
      url: "/api/mall/visitor-chat",
      payload: { message: "你好", visitor_id: visitorCookie() },
    });
    expect(missing.statusCode).toBe(400);

    const headerSpoof = await app.inject({
      method: "POST",
      url: "/api/mall/visitor-chat",
      headers: { "x-visitor-id": visitorCookie() },
      payload: { message: "你好" },
    });
    expect(headerSpoof.statusCode).toBe(400);
  });

  it("同一 IP 超过限流次数被拦", async () => {
    ipLimiter.reset();
    const cookie = visitorCookie();
    fake.script([{ content: "好" }, { content: "好" }, { content: "好" }, { content: "好" }]);
    for (let i = 0; i < 3; i++) {
      const ok = await app.inject({
        method: "POST",
        url: "/api/mall/visitor-chat",
        headers: {
          cookie: `${VISITOR_COOKIE}=${cookie}`,
          "x-forwarded-for": "203.0.113.9",
        },
        remoteAddress: "127.0.0.1",
        payload: { message: `问${i}` },
      });
      expect(ok.statusCode).toBe(200);
    }
    const limited = await app.inject({
      method: "POST",
      url: "/api/mall/visitor-chat",
      headers: {
        cookie: `${VISITOR_COOKIE}=${cookie}`,
        "x-forwarded-for": "203.0.113.9",
      },
      remoteAddress: "127.0.0.1",
      payload: { message: "再问一次" },
    });
    expect(limited.statusCode).toBe(429);
  });
});

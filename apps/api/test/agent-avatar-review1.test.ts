/**
 * 审查修复 1：状态接口限速按真实客户端 IP 分桶；伪造 X-Forwarded-For 在未信任时无效。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

config({ path: path.join(path.resolve(process.cwd(), "../.."), ".env") });
const databaseUrl = process.env.DATABASE_URL!;
const db = createDb(databaseUrl);
const ID = "c0000000-0000-4000-8000-000000000098";

function make(trustProxy?: boolean | string | string[]) {
  return buildApp({
    logger: false,
    db,
    chatModel: createFakeChatModel(),
    adminToken: "t",
    agentStatusRateLimiter: createRateLimiter({ limit: 3, windowMs: 60_000, now: () => 1 }),
    trustProxy,
  });
}

const apps: Array<ReturnType<typeof make>> = [];
afterAll(async () => {
  for (const a of apps) await a.close();
  await db.$client.end();
});

function hit(app: ReturnType<typeof make>, remoteAddress: string, xff?: string) {
  return app.inject({
    method: "GET",
    url: `/api/agents/status?ids=${ID}`,
    remoteAddress,
    headers: xff ? { "x-forwarded-for": xff } : {},
  });
}

describe("限速按真实 IP 分桶", () => {
  it("信任本机转发：两个不同客户端 IP 额度互不挤占", async () => {
    const app = make("loopback");
    apps.push(app);
    for (let i = 0; i < 3; i++) expect((await hit(app, "127.0.0.1", "1.1.1.1")).statusCode).toBe(200);
    expect((await hit(app, "127.0.0.1", "1.1.1.1")).statusCode).toBe(429);
    // 另一个用户不受影响，且有自己完整的 3 次
    for (let i = 0; i < 3; i++) expect((await hit(app, "127.0.0.1", "2.2.2.2")).statusCode).toBe(200);
    expect((await hit(app, "127.0.0.1", "2.2.2.2")).statusCode).toBe(429);
  });

  it("信任本机转发时，请求自带的伪造前缀没用（取右边第一个不受信地址）", async () => {
    const app = make("loopback");
    apps.push(app);
    for (let i = 0; i < 3; i++) {
      expect((await hit(app, "127.0.0.1", `9.9.9.${i}, 3.3.3.3`)).statusCode).toBe(200);
    }
    expect((await hit(app, "127.0.0.1", "9.9.9.200, 3.3.3.3")).statusCode).toBe(429);
  });

  it("信任本机转发时，非回环的直连对端带 X-Forwarded-For 也无效", async () => {
    const app = make("loopback");
    apps.push(app);
    for (let i = 0; i < 3; i++) {
      expect((await hit(app, "203.0.113.7", `8.8.8.${i}`)).statusCode).toBe(200);
    }
    expect((await hit(app, "203.0.113.7", "8.8.8.99")).statusCode).toBe(429);
  });

  it("攻击用例：默认（未开信任）伪造 X-Forwarded-For 绕不过限速", async () => {
    const app = make();
    apps.push(app);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await hit(app, "203.0.113.9", `7.7.7.${i}`)).statusCode);
    expect(codes).toEqual([200, 200, 200, 429, 429, 429]);
    // 不同真实对端仍各有各的额度
    expect((await hit(app, "203.0.113.10", "7.7.7.1")).statusCode).toBe(200);
  });
});

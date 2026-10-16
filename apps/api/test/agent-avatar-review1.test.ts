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

function hit(app: ReturnType<typeof make>, remoteAddress: string, xff?: string | string[]) {
  return app.inject({
    method: "GET",
    url: `/api/agents/status?ids=${ID}`,
    remoteAddress,
    headers: xff !== undefined ? { "x-forwarded-for": xff } : {},
  });
}

/** 连打 n 次，返回状态码列表 */
async function burst(app: ReturnType<typeof make>, n: number, remote: string, xff: () => string | string[] | undefined) {
  const codes: number[] = [];
  for (let i = 0; i < n; i++) codes.push((await hit(app, remote, xff())).statusCode);
  return codes;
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

describe("边界：对端写法、头的各种形态", () => {
  for (const peer of ["::ffff:127.0.0.1", "::1", "127.0.0.1"]) {
    it(`对端 ${peer} 都算回环：采用 X-Forwarded-For，两个 IP 互不挤占`, async () => {
      const app = make("loopback");
      apps.push(app);
      expect(await burst(app, 4, peer, () => "1.1.1.1")).toEqual([200, 200, 200, 429]);
      expect(await burst(app, 4, peer, () => "2.2.2.2")).toEqual([200, 200, 200, 429]);
    });
  }

  it("空的 X-Forwarded-For：退回用对端地址，不崩，也不能借此换桶", async () => {
    const app = make("loopback");
    apps.push(app);
    expect(await burst(app, 4, "127.0.0.1", () => "")).toEqual([200, 200, 200, 429]);
    // 对端地址相同、头为空 / 不带头，是同一个桶
    expect((await hit(app, "127.0.0.1")).statusCode).toBe(429);
  });

  it("多个 X-Forwarded-For 头：合并成一条链，仍取右边第一个不受信地址", async () => {
    const app = make("loopback");
    apps.push(app);
    // 伪造头在左，真实地址在右
    const codes = await burst(app, 5, "127.0.0.1", (() => {
      let i = 0;
      return () => [`9.9.9.${i++}`, "4.4.4.4"];
    })());
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  it("带空格 / 空项：照样取右边第一个不受信地址", async () => {
    const app = make("loopback");
    apps.push(app);
    const forms = ["  5.5.5.5  ", "9.9.9.9 ,   5.5.5.5", "9.9.9.9,,5.5.5.5 ", "8.8.8.8 , 5.5.5.5 , ::1"];
    let i = 0;
    const codes = await burst(app, 5, "127.0.0.1", () => forms[i++ % forms.length]);
    expect(codes.filter((c) => c === 200).length).toBe(3);
    expect(codes.filter((c) => c === 429).length).toBe(2);
  });

  it("全是受信地址的链：不会因此产生无限多个新桶（只会落到固定的几个桶）", async () => {
    const app = make("loopback");
    apps.push(app);
    const chains = ["127.0.0.1, ::1", "::1, 127.0.0.1", "127.0.0.1, 127.0.0.1", "::ffff:127.0.0.1, ::1"];
    let i = 0;
    const codes = await burst(app, 40, "127.0.0.1", () => chains[i++ % chains.length]);
    // 最多 4 种写法 ×3 次额度；绝不是 40 次全过
    expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(12);
    expect(codes.at(-1)).toBe(429);
  });

  it("没开信任：空头、多个头、带空格都只看对端", async () => {
    const app = make();
    apps.push(app);
    let i = 0;
    const variants: Array<string | string[]> = ["", ["1.1.1.1", "2.2.2.2"], "  3.3.3.3  ", "::1"];
    const codes = await burst(app, 5, "203.0.113.50", () => variants[i++ % variants.length]);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });
});

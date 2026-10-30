/**
 * C38c：口令连错限速；成功清零；429 不泄露店是否存在。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { AUTH_FAIL_BODY, createAuthFailLimiter } from "../src/auth-fail-limit";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c38c-ok";
const db = createDb(databaseUrl);
let nowMs = 1_000_000;
const limiter = createAuthFailLimiter({ limit: 3, windowMs: 1_000, now: () => nowMs });
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN,
  mallOpsToken: "ops-c38c",
  apiBaseUrl: "http://localhost:4000",
  authFailLimiter: limiter,
  authFailKeyPrefix: "c38c-attack",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
});

afterAll(async () => {
  await db.$client.end();
  await app.close();
});

describe("C38c：口令失败限速", () => {
  it("运营口令连错 3 次后第 4 次 429，成功一次后可再试", async () => {
    limiter.reset();
    const wrong = { authorization: "Bearer definitely-wrong-c38c" };
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual(AUTH_FAIL_BODY);
    }
    const fourth = await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong });
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json()).toEqual(AUTH_FAIL_BODY);

    nowMs += 1_000;
    const ok = await app.inject({
      method: "GET",
      url: "/api/admin/mall",
      headers: { authorization: `Bearer ${ADMIN}` },
    });
    expect(ok.statusCode).toBe(200);

    const afterClear = await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong });
    expect(afterClear.statusCode).toBe(401);
  });

  it("店主口令连错同样 429，且不因路径不同而说出店是否存在", async () => {
    limiter.reset();
    const missingShop = "00000000-0000-4000-8000-00000000c38c";
    const wrong = { authorization: "Bearer shp_notarealtoken000000000000" };
    const url = `/api/admin/mall/shop-onboard/${missingShop}`;
    expect((await app.inject({ method: "GET", url, headers: wrong })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url, headers: wrong })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url, headers: wrong })).statusCode).toBe(401);
    const limited = await app.inject({ method: "GET", url, headers: wrong });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual(AUTH_FAIL_BODY);
  });
});

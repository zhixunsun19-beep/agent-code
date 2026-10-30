/**
 * C38g 攻击：口令限速、伪造 verified、改他店、脏 url / http / 白名单外、未发布进发现、假核验。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, genericMerchants } from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { AUTH_FAIL_BODY, createAuthFailLimiter } from "../src/auth-fail-limit";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN = "test-admin-c38g";
const db = createDb(databaseUrl);
const limiter = createAuthFailLimiter({ limit: 3, windowMs: 60_000 });
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN,
  apiBaseUrl: "http://localhost:4000",
  authFailLimiter: limiter,
  authFailKeyPrefix: "c38g-attack",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  messageRateLimiter: createRateLimiter({ limit: 2000 }),
});
const ops = { authorization: `Bearer ${ADMIN}` };
const created: string[] = [];
const MALL_AGENT = "c2000000-0000-4000-8000-000000000099";

afterAll(async () => {
  if (created.length) {
    const rows = await db
      .select({ gid: agents.genericMerchantId })
      .from(agents)
      .where(inArray(agents.id, created));
    const gids = rows.map((r) => r.gid).filter((id): id is string => Boolean(id));
    await db.delete(agents).where(inArray(agents.id, created));
    if (gids.length) await db.delete(genericMerchants).where(inArray(genericMerchants.id, gids));
  }
  await db.$client.end();
  await app.close();
});

async function createShop(name: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/admin/mall/shop-onboard",
    headers: ops,
    payload: {
      name,
      category: "茶饮",
      floor: 2,
      opening_hours: "10:00-22:00",
      description: "C38g",
      faq: [],
      miniapp_url: null,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as { agent_id: string; shop_token: string };
  created.push(body.agent_id);
  return body;
}

describe("C38g 攻击", () => {
  beforeEach(() => {
    limiter.reset();
  });

  it("运营口令连错 3 次后第 4 次 429，体与 401 相同", async () => {
    const wrong = { authorization: "Bearer definitely-wrong-c38g" };
    expect((await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong })).statusCode).toBe(401);
    const limited = await app.inject({ method: "GET", url: "/api/admin/mall", headers: wrong });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual(AUTH_FAIL_BODY);
  });

  it("越权改店：A 口令改不了 B", async () => {
    const a = await createShop("C38g店A");
    const b = await createShop("C38g店B");
    const steal = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${b.agent_id}`,
      headers: { authorization: `Bearer ${a.shop_token}` },
      payload: { description: "不该改" },
    });
    expect(steal.statusCode).toBe(403);
  });

  it("店主伪造 verified 被拒；运营脏 http / 白名单外 / 假核验被拒", async () => {
    const a = await createShop("C38g核验店");
    const forge = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${a.agent_id}`,
      headers: { authorization: `Bearer ${a.shop_token}` },
      payload: {
        mobile_entries: [
          {
            platform: "app",
            label: "演示链接，非真实下单",
            search_hint: "C38g核验店",
            url: "https://example.com/demo/c38g",
            verified: true,
          },
        ],
      },
    });
    expect(forge.statusCode).toBe(400);

    const http = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${a.agent_id}`,
      headers: ops,
      payload: {
        mobile_entries: [
          {
            platform: "app",
            label: "演示链接，非真实下单",
            search_hint: "C38g核验店",
            url: "http://example.com/demo/c38g",
            verified: true,
          },
        ],
      },
    });
    expect(http.statusCode).toBe(400);

    const off = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${a.agent_id}`,
      headers: ops,
      payload: {
        mobile_entries: [
          {
            platform: "app",
            label: "假核验",
            search_hint: "C38g核验店",
            url: "https://evil.test/fake",
            verified: true,
          },
        ],
      },
    });
    expect(off.statusCode).toBe(400);

    const js = await app.inject({
      method: "POST",
      url: "/api/admin/mall/shop-onboard",
      headers: ops,
      payload: {
        name: "C38g脏链店",
        category: "其他",
        floor: 1,
        opening_hours: "10:00-22:00",
        miniapp_url: "javascript:alert(1)",
      },
    });
    expect(js.statusCode).toBe(400);
  });

  it("未发布店进不了发现", async () => {
    const a = await createShop("C38g未上架幽灵店");
    const client = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: ops,
      payload: { name: "c38g-client" },
    });
    const token = (client.json() as { token: string }).token;
    const ask = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT}/message:send`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        message: { role: "ROLE_USER", parts: [{ text: "问问C38g未上架幽灵店营业到几点" }] },
      },
    });
    expect(ask.body).toContain("没找到这家店");
    const [row] = await db.select({ gid: agents.genericMerchantId }).from(agents).where(eq(agents.id, a.agent_id));
    expect(row?.gid).toBeTruthy();
  });
});

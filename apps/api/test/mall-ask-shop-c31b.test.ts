/**
 * C31b：对比意图对最多 3 家 generic 各调 ask_shop_agent；买订硬拒。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { asksCompareShops } from "../src/mall-memory";
import { ASK_SHOP_MAX_PER_TURN, pickCompareGenericMerchants } from "../src/mall-skills";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c31b";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const SEND = `/api/agents/${MALL_AGENT_ID}/message:send`;

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  messageRateLimiter: createRateLimiter({ limit: 5000 }),
  messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills: string[] = ["ask"]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c31b-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

function send(token: string, text: string, contextId: string) {
  return app.inject({
    method: "POST",
    url: SEND,
    headers: { authorization: `Bearer ${token}` },
    payload: { message: { role: "ROLE_USER", parts: [{ text }], contextId } },
  });
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C31b：对比意图问多家薄店", () => {
  it("词表命中对比 / 哪家更 / 谁有小程序 / 这两家 / 服装和首饰", () => {
    expect(asksCompareShops("对比一下示例服装和示例首饰谁有小程序")).toBe(true);
    expect(asksCompareShops("比较这两家")).toBe(true);
    expect(asksCompareShops("哪家更安静")).toBe(true);
    expect(asksCompareShops("哪个更热闹")).toBe(true);
    expect(asksCompareShops("谁有小程序")).toBe(true);
    expect(asksCompareShops("这几家环境怎么样")).toBe(true);
    expect(asksCompareShops("对比一下服装和首饰")).toBe(true);
    expect(asksCompareShops("服装和首饰")).toBe(false);
    expect(asksCompareShops("有没有服装和首饰店")).toBe(false);
    expect(asksCompareShops("有没有安静的服装店")).toBe(false);
    expect(asksCompareShops("那家简介是什么")).toBe(false);
  });

  it("注入 >3 家候选只取 3 家 generic", () => {
    const fakeList = [
      { id: "g1", type: "generic" },
      { id: "r1", type: "restaurant" },
      { id: "g2", type: "generic" },
      { id: "c1", type: "cinema" },
      { id: "g3", type: "generic" },
      { id: "g4", type: "generic" },
      { id: "g1", type: "generic" },
    ];
    const picked = pickCompareGenericMerchants(fakeList);
    expect(picked.map((m) => m.id)).toEqual(["g1", "g2", "g3"]);
    expect(picked).toHaveLength(ASK_SHOP_MAX_PER_TURN);
    expect(picked.every((m) => m.type === "generic")).toBe(true);
  });

  it("对比服装和首饰 → 店家 message:send 至少 2 条且不超过 3", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await send(
      client.token,
      "对比一下示例服装和示例首饰谁有小程序，哪家更安静",
      "c31b-ctx-compare-01",
    );
    expect(response.statusCode).toBe(200);
    const text =
      (response.json() as { message: { parts: Array<{ text?: string }> } }).message.parts[0]?.text ??
      "";
    expect(text).toContain("示例服装");
    expect(text).toContain("示例首饰");

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const shopSends = logs.filter(
      (r) =>
        r.skill === "message:send" &&
        (r.agentId === CLOTHING_AGENT_ID || r.agentId === JEWELRY_AGENT_ID) &&
        (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
    );
    expect(shopSends.length).toBeGreaterThanOrEqual(2);
    expect(shopSends.length).toBeLessThanOrEqual(3);
    expect(shopSends.some((r) => r.agentId === CLOTHING_AGENT_ID)).toBe(true);
    expect(shopSends.some((r) => r.agentId === JEWELRY_AGENT_ID)).toBe(true);
    expect(
      logs.some((r) => r.skill === "message:send" && r.agentId === RESTAURANT_AGENT_ID),
    ).toBe(false);
  });

  it("帮我买这两家的东西 → 硬拒，不出现多家 ask 成功写操作", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await send(client.token, "帮我买这两家的东西", "c31b-ctx-buy-01");
    expect(response.statusCode).toBe(200);
    const text =
      (response.json() as { message: { parts: Array<{ text?: string }> } }).message.parts[0]?.text ??
      "";
    expect(text).toContain("不办理");
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(
      logs.filter(
        (r) =>
          r.skill === "message:send" &&
          (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
      ),
    ).toHaveLength(0);
  });
});

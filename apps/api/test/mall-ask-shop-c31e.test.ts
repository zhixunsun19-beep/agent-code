/**
 * C31e：同会话再问同一家 generic；对比意图优先于再问一家。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c31e";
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

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c31e-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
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

type SendBody = {
  message: {
    parts: Array<{
      text?: string;
      data?: {
        asked_shop?: { id: string; name: string };
        asked_shops?: Array<{ id: string; name: string }>;
      };
    }>;
  };
};

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C31e：同会话再问同一家薄店", () => {
  it("先问示例服装简介，再问那家几点关门 → 第二次仍有对该店 ask_shop_agent", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c31e-ctx-reask-01";
    const first = await send(client.token, "示例服装简介是什么", ctx);
    expect(first.statusCode).toBe(200);
    expect((first.json() as SendBody).message.parts[1]?.data?.asked_shop?.name).toBe("演示·示例服装");

    fake.script([]);
    const second = await send(client.token, "那家几点关门", ctx);
    expect(second.statusCode).toBe(200);
    const data = (second.json() as SendBody).message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("演示·示例服装");
    expect(data?.asked_shops).toEqual([{ id: CLOTHING_AGENT_ID, name: "演示·示例服装" }]);

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const clothingAsks = logs.filter(
      (r) =>
        r.skill === "message:send" &&
        r.agentId === CLOTHING_AGENT_ID &&
        (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
    );
    expect(clothingAsks.length).toBeGreaterThanOrEqual(2);
  });

  it("对比两家后再追问其中一家，能再问到那一家", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c31e-ctx-after-compare-01";
    await send(client.token, "对比一下示例服装和示例首饰谁有小程序", ctx);
    fake.script([]);
    const follow = await send(client.token, "示例首饰小程序呢", ctx);
    expect(follow.statusCode).toBe(200);
    const data = (follow.json() as SendBody).message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("演示·示例首饰");
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(
      logs.filter(
        (r) =>
          r.skill === "message:send" &&
          r.agentId === JEWELRY_AGENT_ID &&
          (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
      ).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("对比意图优先于再问一家：本轮仍问两家，不卡在旧 focus", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c31e-ctx-compare-wins-01";
    await send(client.token, "示例服装简介是什么", ctx);
    fake.script([]);
    const compare = await send(client.token, "对比一下示例服装和示例首饰谁有小程序", ctx);
    const shops = (compare.json() as SendBody).message.parts[1]?.data?.asked_shops ?? [];
    expect(shops.length).toBe(2);
    expect(shops.map((s) => s.name)).toContain("演示·示例服装");
    expect(shops.map((s) => s.name)).toContain("演示·示例首饰");
  });

  it("买订硬拒不变；餐厅不走店家 message:send", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c31e-ctx-buy-01";
    await send(client.token, "示例服装简介是什么", ctx);
    const buy = await send(client.token, "帮我买那家的衣服", ctx);
    expect((buy.json() as SendBody).message.parts[0]?.text).toContain("不办理");
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const afterBuy = logs.filter(
      (r) => r.skill === "message:send" && r.agentId === MALL_AGENT_ID,
    );
    const lastTools =
      (afterBuy.at(-1)?.arguments as { tools_used?: string[] } | undefined)?.tools_used ?? [];
    expect(lastTools).not.toContain("ask_shop_agent");
    expect(logs.some((r) => r.agentId === RESTAURANT_AGENT_ID && r.skill === "message:send")).toBe(
      false,
    );
  });
});

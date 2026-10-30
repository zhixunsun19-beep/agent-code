/**
 * C32c：对比后「第二家」指对；「那家」= 最近单独问的；没问过则反问。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { createMallSessionStore } from "../src/mall-memory";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c32c";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";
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
    payload: { name: `c32c-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

function send(token: string, text: string, contextId: string) {
  fake.script([]);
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
        needs_clarification?: boolean;
        resolved_merchant?: { id: string; name: string };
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

describe("C32c：指代更稳", () => {
  it("会话记住问过的店的有序列表，不只第一家", () => {
    const store = createMallSessionStore();
    store.record(
      "c1",
      "session-c32c01",
      { merchantIds: ["a", "b"], tags: [], category: null, floorRange: null },
      undefined,
      undefined,
      ["a", "b"],
    );
    expect(store.snapshot("c1", "session-c32c01")?.askedShopIds).toEqual(["a", "b"]);
  });

  it("对比服装+首饰后「第二家能刻字吗」问的是首饰店", async () => {
    const client = await createClient();
    const ctx = "c32c-ctx-ordinal-01";
    await send(client.token, "对比一下示例服装和示例首饰谁有小程序", ctx);
    const follow = await send(client.token, "第二家能刻字吗", ctx);
    expect(follow.statusCode).toBe(200);
    const data = (follow.json() as SendBody).message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("演示·示例首饰");
    expect(data?.resolved_merchant?.id).toBe(JEWELRY_AGENT_ID);
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const jewelryAsks = logs.filter(
      (r) =>
        r.skill === "message:send" &&
        r.agentId === JEWELRY_AGENT_ID &&
        (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
    );
    expect(jewelryAsks.length).toBeGreaterThanOrEqual(2);
  });

  it("没问过店时说「那家」→ 反问，不猜", async () => {
    const client = await createClient();
    const follow = await send(client.token, "那家能刻字吗", "c32c-ctx-that-empty");
    expect(follow.statusCode).toBe(200);
    const body = follow.json() as SendBody;
    expect(body.message.parts[0]?.text).toBe("你说的是哪家？");
    expect(body.message.parts[1]?.data?.needs_clarification).toBe(true);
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

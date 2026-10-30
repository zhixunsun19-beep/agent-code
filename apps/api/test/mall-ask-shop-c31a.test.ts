/**
 * C31a：同一 registry 内 ask_shop_agent 最多 3 次；第 4 次 ask_shop_limit。
 * 单店追问（Phase 16 / C30c）仍只问 1 家。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import {
  ASK_SHOP_MAX_PER_TURN,
  createMallReadonlyToolRegistry,
} from "../src/mall-skills";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c31a";
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";
const API_BASE = "http://localhost:4000";
const SEND = `/api/agents/${MALL_AGENT_ID}/message:send`;

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: API_BASE,
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  messageRateLimiter: createRateLimiter({ limit: 5000 }),
  messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills: string[] = ["ask", "ask_shop_agent"]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c31a-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C31a：单轮问店上限 3", () => {
  it("常量写死为 3", () => {
    expect(ASK_SHOP_MAX_PER_TURN).toBe(3);
  });

  it("同一 registry 连调 4 次：前 3 次可执行，第 4 次 ask_shop_limit", async () => {
    const client = await createClient();
    const registry = createMallReadonlyToolRegistry(db, MALL_ID, API_BASE, frozenNow, {
      clientId: client.id,
    });
    const desc = registry.definitions().find((t) => t.name === "ask_shop_agent")?.description ?? "";
    expect(desc).toContain("一次最多问 N 家（当前 N=3）");

    const ctx = {
      sessionId: "c31a-registry-limit",
      restaurantId: "00000000-0000-4000-8000-000000000000",
      tableId: null,
    };
    const log = async () => {};
    const ids = [CLOTHING_AGENT_ID, JEWELRY_AGENT_ID, CLOTHING_AGENT_ID, JEWELRY_AGENT_ID];
    const outcomes = [];
    for (let i = 0; i < ids.length; i += 1) {
      outcomes.push(
        await registry.run(
          {
            id: `c31a-${i}`,
            name: "ask_shop_agent",
            arguments: JSON.stringify({ merchant_id: ids[i], question: "简介是什么" }),
          },
          ctx,
          log,
        ),
      );
    }
    expect(outcomes[0]?.status).toBe("ok");
    expect(outcomes[1]?.status).toBe("ok");
    expect(outcomes[2]?.status).toBe("ok");
    expect(outcomes[3]?.status).toBe("not_found");
    expect(outcomes[3]?.errorCode).toBe("ask_shop_limit");
    expect(outcomes[3]?.content).toContain("ask_shop_limit");
  });

  it("单店追问仍只问 1 家（C30c 不回退）", async () => {
    const client = await createClient(["ask"]);
    fake.script([]);
    const ctx = "c31a-ctx-follow-01";
    const send = (text: string) =>
      app.inject({
        method: "POST",
        url: SEND,
        headers: { authorization: `Bearer ${client.token}` },
        payload: { message: { role: "ROLE_USER", parts: [{ text }], contextId: ctx } },
      });
    const first = await send("有没有安静的服装店");
    expect(first.statusCode).toBe(200);
    fake.script([]);
    const second = await send("那家简介是什么，有小程序吗");
    expect(second.statusCode).toBe(200);
    const data = (
      second.json() as {
        message: { parts: Array<{ text?: string; data?: { asked_shop?: { name: string } } }> };
      }
    ).message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("演示·示例服装");

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const shopSends = logs.filter(
      (r) => r.skill === "message:send" && r.agentId === CLOTHING_AGENT_ID,
    );
    expect(shopSends.length).toBe(1);
  });
});

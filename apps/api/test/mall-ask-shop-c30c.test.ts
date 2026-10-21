/**
 * C30c：追问某家 generic 店时商场走 ask_shop_agent；搜列表不必每家都问。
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

const ADMIN_TOKEN = "test-admin-token-c30c";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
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
    payload: { name: `c30c-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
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
        merchants?: Array<{ id: string; type: string; external_url?: string | null }>;
        asked_shop?: { id: string; name: string };
        tools_used?: string[];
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

describe("C30c：追问薄店走 ask_shop_agent", () => {
  it("先搜服装再问简介/小程序 → 必打 ask_shop_agent，回复含真外链", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c30c-ctx-follow-01";
    const first = await send(client.token, "有没有安静的服装店", ctx);
    expect(first.statusCode).toBe(200);
    const firstData = (first.json() as SendBody).message.parts[1]?.data;
    expect(firstData?.merchants?.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(
      true,
    );
    expect(firstData?.asked_shop).toBeUndefined();

    const firstLogs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const firstMall = firstLogs.find((r) => r.skill === "message:send" && r.agentId === MALL_AGENT_ID);
    const firstTools = (firstMall?.arguments as { tools_used?: string[] } | undefined)?.tools_used ?? [];
    expect(firstTools).not.toContain("ask_shop_agent");

    fake.script([]);
    const second = await send(client.token, "那家有小程序吗，简介是什么", ctx);
    expect(second.statusCode).toBe(200);
    const body = second.json() as SendBody;
    const text = body.message.parts[0]?.text ?? "";
    const data = body.message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("示例服装");
    expect(text).toContain("示例服装");
    expect(text).toContain("https://mp.weixin.qq.com/demo-clothing");
    expect(data?.merchants?.[0]?.external_url).toBe("https://mp.weixin.qq.com/demo-clothing");

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const mallRow = logs
      .filter((r) => r.skill === "message:send" && r.agentId === MALL_AGENT_ID)
      .at(-1);
    const tools = (mallRow?.arguments as { tools_used?: string[] } | undefined)?.tools_used ?? [];
    expect(tools).toContain("ask_shop_agent");
    expect(
      logs.some((r) => r.skill === "message:send" && r.agentId === CLOTHING_AGENT_ID),
    ).toBe(true);
  });

  it("搜列表路径不逐家问店家；帮我买仍硬拒", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c30c-ctx-buy-01";
    await send(client.token, "有没有安静的服装店", ctx);
    const buy = await send(client.token, "帮我买那件衣服", ctx);
    expect(buy.statusCode).toBe(200);
    const text = (buy.json() as SendBody).message.parts[0]?.text ?? "";
    expect(text).toContain("不办理");
    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const buyMall = logs
      .filter((r) => r.skill === "message:send" && r.agentId === MALL_AGENT_ID)
      .at(-1);
    const tools = (buyMall?.arguments as { tools_used?: string[] } | undefined)?.tools_used ?? [];
    expect(tools).not.toContain("ask_shop_agent");
  });
});

/**
 * C30b：商场白名单工具 ask_shop_agent
 * 对种子服装 generic 提问应打到该店 message:send；不存在的店不 500；
 * 无凭证失败可观测；响应正文不泄露 token。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { handleAskShopAgent } from "../src/mall-skills";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c30b";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const API_BASE = "http://localhost:4000";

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

async function createClient(allowedSkills: string[] = ["ask_shop_agent", "ask"]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c30b-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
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

describe("C30b：ask_shop_agent", () => {
  it("问种子服装店 → 返回店名，并记下该店 message:send", async () => {
    const client = await createClient();
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask_shop_agent`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { merchant_id: CLOTHING_AGENT_ID, question: "简介是什么，有小程序吗" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      ok: boolean;
      shop_name: string;
      shop_reply: string;
      external_url: string | null;
    };
    expect(body.ok).toBe(true);
    expect(body.shop_name).toBe("示例服装");
    expect(body.shop_reply).toContain("示例服装");
    expect(body.external_url).toBe("https://mp.weixin.qq.com/demo-clothing");
    expect(JSON.stringify(body)).not.toContain(client.token);
    expect(JSON.stringify(body)).not.toMatch(/ac_ext_/);

    const rows = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(rows.some((r) => r.skill === "ask_shop_agent" && r.agentId === MALL_AGENT_ID)).toBe(true);
    expect(
      rows.some(
        (r) =>
          r.skill === "message:send" && r.agentId === CLOTHING_AGENT_ID && r.result === "success",
      ),
    ).toBe(true);
  });

  it("不存在的 merchant_id → 工具层 404，不 500", async () => {
    const client = await createClient();
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask_shop_agent`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        merchant_id: "00000000-0000-4000-8000-000000000099",
        question: "简介",
      },
    });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: string }).error).toBe("merchant_not_found");
  });

  it("餐厅不走店家 message:send，返回明确错误", async () => {
    const client = await createClient();
    const before = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask_shop_agent`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { merchant_id: RESTAURANT_AGENT_ID, question: "有什么菜" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { ok: boolean; error: string; message: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe("shop_ask_unsupported");
    expect(body.message).toContain("generic");
    const after = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(
      after.filter((r) => r.skill === "message:send" && r.agentId === RESTAURANT_AGENT_ID).length,
    ).toBe(before.filter((r) => r.skill === "message:send" && r.agentId === RESTAURANT_AGENT_ID).length);
  });

  it("无服务凭证时工具失败可观测", async () => {
    const outcome = await handleAskShopAgent(
      { merchant_id: CLOTHING_AGENT_ID, question: "简介" },
      {
        db,
        agentId: MALL_AGENT_ID,
        businessType: "mall",
        restaurantId: null,
        cinemaId: null,
        mallId: MALL_ID,
        genericMerchantId: null,
        clientId: "",
        chatModel: fake,
        webBaseUrl: "",
        apiBaseUrl: API_BASE,
        now: frozenNow,
      },
    );
    expect(outcome.status).toBe(400);
    expect(outcome.body.error).toBe("shop_ask_no_credential");
  });

  it("凭证未勾选 ask_shop_agent → 403", async () => {
    const client = await createClient(["ask"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask_shop_agent`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { merchant_id: CLOTHING_AGENT_ID, question: "简介" },
    });
    expect(response.statusCode).toBe(403);
  });
});

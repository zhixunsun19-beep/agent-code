/**
 * C32g：问店超时/失败不卡整轮；友好提示；重试不超过 1 次；不 500。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { ASK_SHOP_TIMEOUT_MS, SHOP_UNAVAILABLE_HINT } from "../src/mall-named-ask";
import {
  ASK_SHOP_MAX_PER_TURN,
  askShopTestControls,
  resetAskShopTestControls,
} from "../src/mall-skills";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c32g";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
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
    payload: { name: `c32g-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

afterEach(() => {
  resetAskShopTestControls();
});

afterAll(async () => {
  resetAskShopTestControls();
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C32g：问店失败不卡", () => {
  it("超时常量 8 秒，单轮仍最多 3 次", () => {
    expect(ASK_SHOP_TIMEOUT_MS).toBe(8000);
    expect(ASK_SHOP_MAX_PER_TURN).toBe(3);
  });

  it("对比两家时一家超时 → 仍有另一家答案 + 一句没回上，不 500", async () => {
    const client = await createClient();
    askShopTestControls.timeoutMerchantIds.add(JEWELRY_AGENT_ID);
    fake.script([]);
    const response = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text: "对比一下示例服装和示例首饰谁有小程序" }],
          contextId: "c32g-ctx-compare-timeout",
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      message: {
        parts: Array<{
          text?: string;
          data?: {
            compare_blocks?: Array<{ name: string; unavailable?: boolean }>;
            asked_shops?: Array<{ name: string }>;
          };
        }>;
      };
    };
    const text = body.message.parts[0]?.text ?? "";
    expect(text).toContain("示例服装");
    expect(text).toContain(SHOP_UNAVAILABLE_HINT);
    const blocks = body.message.parts[1]?.data?.compare_blocks ?? [];
    expect(blocks).toHaveLength(2);
    expect(blocks.some((b) => b.name === "演示·示例服装" && !b.unavailable)).toBe(true);
    expect(blocks.some((b) => b.name === "演示·示例首饰" && b.unavailable)).toBe(true);

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    const shopSends = logs.filter(
      (r) =>
        r.skill === "message:send" &&
        (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
    );
    expect(shopSends.some((r) => r.agentId === CLOTHING_AGENT_ID)).toBe(true);
    expect(shopSends.filter((r) => r.agentId === JEWELRY_AGENT_ID)).toHaveLength(0);
  });

  it("点名一家超时 → 友好提示，不报 500", async () => {
    const client = await createClient();
    askShopTestControls.timeoutMerchantIds.add(JEWELRY_AGENT_ID);
    fake.script([]);
    const response = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text: "问问首饰店有没有 18k 金项链" }],
          contextId: "c32g-ctx-named-timeout",
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const text =
      (response.json() as { message: { parts: Array<{ text?: string }> } }).message.parts[0]?.text ??
      "";
    expect(text).toContain(SHOP_UNAVAILABLE_HINT);
    expect(text).not.toMatch(/internal_error|500/);
  });
});

/**
 * C27d：personal 调商场 ask 契约（主路径只聊商场）。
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

const ADMIN_TOKEN = "test-admin-token-c27d";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const API_BASE = "http://localhost:4000";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const bootstrap = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: API_BASE,
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await bootstrap.close();
});

describe("C27d：personal /mall-ask", () => {
  it("凭证可 ask → 返回 reply + generic 店卡", async () => {
    const created = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {
        name: `c27d-${Date.now()}`,
        allowedSkills: ["ask", "search_merchants", "get_merchant", "get_mall_info", "walking_minutes"],
      },
    });
    expect(created.statusCode).toBe(201);
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);

    const app = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => frozenNow,
      personalClientToken: cred.token,
    });

    try {
      fake.script([
        { toolCalls: [{ name: "search_merchants", arguments: { tags: ["服装"] } }] },
        { content: "可以去示例服装看看。" },
      ]);

      const response = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "安静的衣服店" },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        reply: string;
        merchants: Array<{ id: string; type: string }>;
        mall_agent_id: string;
      };
      expect(body.reply.length).toBeGreaterThan(0);
      expect(body.merchants.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(
        true,
      );
      expect(body.mall_agent_id).toMatch(/^c2000000/);
    } finally {
      await app.close();
    }
  });

});

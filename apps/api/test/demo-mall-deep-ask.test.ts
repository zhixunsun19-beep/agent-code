/**
 * C32e：pnpm demo:mall-deep-ask 在假模型 / inject 下跑通。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoMallDeepAsk } from "../../../scripts/demo-mall-deep-ask";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { SHOP_UNAVAILABLE_HINT } from "../src/mall-named-ask";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-demo-p18";
const API_BASE = "http://localhost:4000";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const createdClientIds: string[] = [];

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
});

describe("C32e：demo:mall-deep-ask", () => {
  it("点名三问 → 对比 → 一家超时仍有结果 → 第二家 → 帮我买硬拒", async () => {
    const bootstrap = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => frozenNow,
    });
    const created = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `demo-p18-${Date.now()}`, allowedSkills: ["ask"] },
    });
    expect(created.statusCode).toBe(201);
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);
    await bootstrap.close();

    const app = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => frozenNow,
      personalClientToken: cred.token,
    });
    try {
      const result = await runDemoMallDeepAsk({
        apiBase: API_BASE,
        timeoutMerchantId: JEWELRY_AGENT_ID,
        fetchImpl: async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          const pathOnly = url.replace(/^https?:\/\/[^/]+/, "");
          const injected = await app.inject({
            method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
            url: pathOnly,
            headers: init?.headers as Record<string, string> | undefined,
            payload: init?.body ? JSON.parse(String(init.body)) : undefined,
          });
          return new Response(injected.body, {
            status: injected.statusCode,
            headers: { "content-type": "application/json" },
          });
        },
      });

      expect(result.namedQa).toHaveLength(3);
      expect(result.compareBlocks.length).toBeGreaterThanOrEqual(2);
      expect(result.timeoutReply).toContain(SHOP_UNAVAILABLE_HINT);
      expect(result.ordinalShop?.name).toBe("演示·示例首饰");
      expect(result.buyRejectReply).toContain("这个我这边不办理");
    } finally {
      await app.close();
    }
  });
});

/**
 * C31f：pnpm demo:mall-compare 在假模型 / inject 下跑通。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoMallCompare } from "../../../scripts/demo-mall-compare";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-demo-p17";
const API_BASE = "http://localhost:4000";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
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

describe("C31f：demo:mall-compare", () => {
  it("搜 → 对比问两家 → 同店再问；不下单", async () => {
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
      payload: { name: `demo-p17-${Date.now()}`, allowedSkills: ["ask"] },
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
      const lines: string[] = [];
      const result = await runDemoMallCompare({
        apiBase: API_BASE,
        log: (line) => lines.push(line),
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

      expect(result.askedShops.map((s) => s.name).sort()).toEqual(["演示·示例服装", "演示·示例首饰"]);
      expect(result.askedShops.length).toBeLessThanOrEqual(3);
      expect(result.reaskShop?.name).toBe("演示·示例服装");
      expect(result.buyRejectReply).toContain("这个我这边不办理");
      expect(result.progressReply).not.toContain("这个我这边不办理");
      expect(lines.some((l) => l.includes("商场已向「演示·示例服装」「演示·示例首饰」询问"))).toBe(true);
      expect(lines.some((l) => l.includes("不下单"))).toBe(true);

      const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, cred.id));
      const clothing = logs.filter(
        (row) => row.skill === "message:send" && row.agentId === CLOTHING_AGENT_ID,
      );
      expect(clothing.length).toBeGreaterThanOrEqual(2);
      expect(logs.some((row) => row.skill === "message:send" && row.agentId === JEWELRY_AGENT_ID)).toBe(
        true,
      );
    } finally {
      await app.close();
    }
  });
});

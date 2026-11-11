/**
 * C27f：demo:connect 在假模型 / inject 下跑通。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoConnect, runDemoMessageSend } from "../../../scripts/demo-connect";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-demo-connect";
const API_BASE = "http://localhost:4000";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const app = buildApp({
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
  await app.close();
});

function injectFetch(): typeof fetch {
  return async (input, init) => {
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
  };
}

describe("C28f：demo:connect 外部凭证段", () => {
  it("名片 → message:send 提问 → 带 contextId 追问，那家被解析，不下单", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `demo-connect-p14-${Date.now()}`, allowedSkills: ["ask"] },
    });
    expect(created.statusCode).toBe(201);
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);

    const lines: string[] = [];
    const result = await runDemoMessageSend({
      apiBase: API_BASE,
      clientToken: cred.token,
      log: (line) => lines.push(line),
      fetchImpl: injectFetch(),
    });
    expect(result.firstMerchants.some((m) => m.id === CLOTHING_AGENT_ID)).toBe(true);
    expect(result.followupContextId).toBe(result.contextId);
    expect(result.followupResolved?.id).toBe(CLOTHING_AGENT_ID);
    expect(result.followupReply).toContain("2 楼");
    expect(lines.some((l) => l.includes("不下单"))).toBe(true);
  });
});

describe("C27f：demo:connect", () => {
  it("Card → skills → ask 结构化反馈含 generic，不下单", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {
        name: `demo-connect-${Date.now()}`,
        allowedSkills: [
          "ask",
          "search_merchants",
          "get_merchant",
          "get_mall_info",
          "walking_minutes",
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);

    fake.script([
      { toolCalls: [{ name: "search_merchants", arguments: { tags: ["裙子"] } }] },
      { content: "推荐示例服装，比较安静。" },
    ]);

    const lines: string[] = [];
    const result = await runDemoConnect({
      apiBase: API_BASE,
      clientToken: cred.token,
      log: (line) => lines.push(line),
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const pathOnly = url.replace(API_BASE, "");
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

    expect(result.mallAgentId).toBe("c2000000-0000-4000-8000-000000000099");
    expect(result.skills).toContain("ask");
    expect(result.reply.length).toBeGreaterThan(0);
    expect(result.merchants.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(
      true,
    );
    for (const merchant of result.merchants) {
      if (merchant.external_url) {
        expect(merchant.external_url).toMatch(/^https:\/\//i);
      }
    }
    expect(lines.some((l) => l.includes("不下单"))).toBe(true);
  });
});

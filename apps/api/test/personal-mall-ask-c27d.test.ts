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
        { toolCalls: [{ name: "search_merchants", arguments: { tags: ["裙子"] } }] },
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
        via?: string;
        message?: { role?: string; parts?: Array<{ text?: string }> };
      };
      expect(body.reply.length).toBeGreaterThan(0);
      expect(body.merchants.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(
        true,
      );
      expect(body.mall_agent_id).toMatch(/^c2000000/);
      expect(body.via).toBe("message:send");
      expect(body.message?.role).toBe("ROLE_AGENT");
      expect(body.message?.parts?.some((p) => typeof p.text === "string")).toBe(true);

      const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, cred.id));
      expect(logs.some((row) => row.skill === "message:send" && row.result === "success")).toBe(true);
      expect(logs.every((row) => row.skill !== "ask")).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("C29d：帮我买 / 我想订个位硬拒；买好了吗不误拒；无外链不编 URL", async () => {
    const created = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `c29d-${Date.now()}`, allowedSkills: ["ask"] },
    });
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);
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
      const buy = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "帮我买" },
      });
      expect(buy.statusCode).toBe(200);
      const buyBody = buy.json() as { reply: string; via?: string };
      expect(buyBody.via).toBe("message:send");
      expect(buyBody.reply).toContain("这个我这边不办理");

      const book = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "我想订个位" },
      });
      expect((book.json() as { reply: string }).reply).toContain("这个我这边不办理");
      expect((book.json() as { reply: string }).reply).toContain("请先问某家店在哪或怎么买");
      expect((book.json() as { reply: string }).reply).not.toContain("没找到小程序入口");
      expect((book.json() as { reply: string }).reply).not.toMatch(/https?:\/\//);

      const progress = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "买好了吗" },
      });
      expect((progress.json() as { reply: string }).reply).not.toContain("这个我这边不办理");
    } finally {
      await app.close();
    }
  });

  it("C29a：无凭证 / 错凭证 → 401；凭证无 ask → 403；都打到 message:send", async () => {
    const noAsk = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `c29a-noask-${Date.now()}`, allowedSkills: ["search_merchants"] },
    });
    expect(noAsk.statusCode).toBe(201);
    const noAskCred = noAsk.json() as { id: string; token: string };
    createdClientIds.push(noAskCred.id);

    const wrong = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => frozenNow,
      personalClientToken: "test-not-a-real-token-xx",
    });
    const forbidden = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalRateLimiter: createRateLimiter({ limit: 2000 }),
      messageRateLimiter: createRateLimiter({ limit: 2000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 2000 }),
      externalNow: () => frozenNow,
      personalClientToken: noAskCred.token,
    });
    try {
      const unauthorized = await wrong.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "安静的衣服店" },
      });
      expect(unauthorized.statusCode).toBe(401);

      const blocked = await forbidden.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "安静的衣服店" },
      });
      expect(blocked.statusCode).toBe(403);
      const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, noAskCred.id));
      expect(logs.some((row) => row.skill === "message:send" && row.result === "rejected")).toBe(
        true,
      );
    } finally {
      await wrong.close();
      await forbidden.close();
    }
  });

});

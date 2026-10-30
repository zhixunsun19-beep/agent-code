/**
 * C31c：对比响应带 asked_shops；单店同时填 asked_shop；回复无危险协议。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients, genericMerchants } from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { sanitizeMallReply } from "../src/mall-skills";
import { beijingWallToUtc } from "../src/opening-at";
import { CLOTHING_SEED_EXTERNAL_URL, CLOTHING_SEED_MOBILE_ENTRIES } from "./clothing-seed-entries";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c31c";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_GENERIC_ID = "a4000000-0000-4000-8000-000000000001";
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
    payload: { name: `c31c-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

type SendBody = {
  message: {
    parts: Array<{
      text?: string;
      data?: {
        asked_shop?: { id: string; name: string };
        asked_shops?: Array<{ id: string; name: string }>;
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

describe("C31c：asked_shops 与安全回复", () => {
  it("对比问答 JSON 含 asked_shops，长度等于实际询问家数", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text: "对比一下示例服装和示例首饰谁有小程序" }],
          contextId: "c31c-ctx-compare-01",
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as SendBody;
    const text = body.message.parts[0]?.text ?? "";
    const data = body.message.parts[1]?.data;
    expect(data?.asked_shops?.length).toBe(2);
    expect(data?.asked_shops?.map((s) => s.name).sort()).toEqual(["演示·示例服装", "演示·示例首饰"]);
    expect(data?.asked_shop).toBeUndefined();
    expect(text).toMatch(/示例服装/);
    expect(text).toMatch(/示例首饰/);
    expect(text).not.toMatch(/javascript:/i);
    expect(text).not.toMatch(/data:/i);
    expect(JSON.stringify(body)).not.toMatch(/javascript:/i);
    expect(JSON.stringify(body)).not.toMatch(/data:text/i);
  });

  it("单店追问仍有 asked_shop，且 asked_shops 长度为 1", async () => {
    const client = await createClient();
    fake.script([]);
    const ctx = "c31c-ctx-single-01";
    await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "有没有安静的服装店" }], contextId: ctx } },
    });
    fake.script([]);
    const second = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: { role: "ROLE_USER", parts: [{ text: "那家简介是什么" }], contextId: ctx },
      },
    });
    const data = (second.json() as SendBody).message.parts[1]?.data;
    expect(data?.asked_shop?.name).toBe("演示·示例服装");
    expect(data?.asked_shops).toEqual([{ id: data!.asked_shop!.id, name: "演示·示例服装" }]);
  });

  it("sanitizeMallReply 剥掉 javascript: / data:", () => {
    const clean = sanitizeMallReply("去 javascript:alert(1) 或 data:text/html,hi 看看");
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/data:/i);
  });

  it("店家外链若是危险协议，对比回复字段里不得出现", async () => {
    const client = await createClient();
    await db.execute(sql`select pg_advisory_lock(32001820)`);
    const [orig] = await db
      .select({ url: genericMerchants.externalUrl })
      .from(genericMerchants)
      .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID))
      .limit(1);
    await db
      .update(genericMerchants)
      .set({ externalUrl: "javascript:alert(1)", mobileEntries: [] })
      .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID));
    try {
      fake.script([]);
      const response = await app.inject({
        method: "POST",
        url: SEND,
        headers: { authorization: `Bearer ${client.token}` },
        payload: {
          message: {
            role: "ROLE_USER",
            parts: [{ text: "对比一下示例服装和示例首饰谁有小程序" }],
            contextId: "c31c-ctx-unsafe-01",
          },
        },
      });
      const dump = JSON.stringify(response.json());
      expect(dump).not.toContain("javascript:");
      expect(dump).not.toContain("data:");
    } finally {
      await db
        .update(genericMerchants)
        .set({
          externalUrl: orig?.url ?? CLOTHING_SEED_EXTERNAL_URL,
          mobileEntries: CLOTHING_SEED_MOBILE_ENTRIES,
        })
        .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID));
      await db.execute(sql`select pg_advisory_unlock(32001820)`);
    }
  });
});

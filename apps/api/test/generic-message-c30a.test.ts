/**
 * C30a：薄店家 generic 开通只读 POST /api/agents/:id/message:send
 * 答案只来自名片/外链；买订硬拒；无/错凭证 401；无 ask 403；餐厅仍 404。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients, genericMerchants } from "@agent-code/db";
import { desc, eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { CLOTHING_SEED_EXTERNAL_URL, CLOTHING_SEED_MOBILE_ENTRIES } from "./clothing-seed-entries";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c30a";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const CLOTHING_GENERIC_ID = "a4000000-0000-4000-8000-000000000001";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const SEND = (id: string) => `/api/agents/${id}/message:send`;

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
    payload: { name: `c30a-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

function send(agentId: string, token: string | null, text: string) {
  return app.inject({
    method: "POST",
    url: SEND(agentId),
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: { message: { role: "ROLE_USER", parts: [{ text }] } },
  });
}

type SendBody = {
  message: {
    messageId: string;
    contextId: string;
    role: string;
    parts: Array<{ text?: string; data?: Record<string, unknown>; mediaType?: string }>;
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

describe("C30a：generic message:send 正常路径", () => {
  it("有凭证问「你们几楼/简介」能答，日志 skill=message:send", async () => {
    const client = await createClient();
    const response = await send(CLOTHING_AGENT_ID, client.token, "你们几楼，简介是什么");
    expect(response.statusCode).toBe(200);
    const body = response.json() as SendBody;
    expect(body.message.role).toBe("ROLE_AGENT");
    const text = body.message.parts[0]?.text ?? "";
    expect(text).toContain("示例服装");
    expect(text).toContain("2 楼");
    expect(text).not.toMatch(/javascript:|data:/i);
    expect(text).toContain("https://example.com/demo/clothing");
    expect(body.message.parts[1]?.mediaType).toBe("application/json");

    const [row] = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id))
      .orderBy(desc(externalCalls.createdAt))
      .limit(1);
    expect(row?.skill).toBe("message:send");
    expect(row?.result).toBe("success");
    expect(row?.agentId).toBe(CLOTHING_AGENT_ID);
    const args = row?.arguments as { tools_used: string[] };
    expect(args.tools_used).toEqual(expect.arrayContaining(["get_profile", "list_links"]));
    expect(JSON.stringify(row)).not.toContain(client.token);
  });

  it("Card 声明只读提问入口；skills 全部 readonly", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${CLOTHING_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as {
      skills: Array<{ name: string; readonly?: boolean }>;
      message_send_url: string;
      supportedInterfaces: unknown;
    };
    expect(card.message_send_url).toBe(
      `http://localhost:4000/api/agents/${CLOTHING_AGENT_ID}/message:send`,
    );
    expect(card.supportedInterfaces).toBeTruthy();
    expect(card.skills.map((s) => s.name)).toContain("ask");
    expect(card.skills.every((s) => s.readonly === true)).toBe(true);
  });
});

describe("C30a：买订硬拒与外链", () => {
  it("帮我买 / 我想订位 → 硬拒；有 http(s) 外链才展示", async () => {
    const client = await createClient();
    const buy = await send(CLOTHING_AGENT_ID, client.token, "帮我买那件衣服");
    expect(buy.statusCode).toBe(200);
    const buyText = (buy.json() as SendBody).message.parts[0]?.text ?? "";
    expect(buyText).toContain("不办理");
    expect(buyText).toContain("https://example.com/demo/clothing");
    expect(buyText).not.toMatch(/javascript:|data:/i);

    const orig = (
      await db
        .select({ url: genericMerchants.externalUrl })
        .from(genericMerchants)
        .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID))
        .limit(1)
    )[0]?.url;
    await db
      .update(genericMerchants)
      .set({ externalUrl: null, mobileEntries: [] })
      .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID));
    try {
      const book = await send(CLOTHING_AGENT_ID, client.token, "我想订位");
      const bookText = (book.json() as SendBody).message.parts[0]?.text ?? "";
      expect(bookText).toContain("不办理");
      expect(bookText).toContain("暂无已核验的官方购买入口");
      expect(bookText).not.toContain("我没有找到这家店的小程序入口");
      expect(bookText).not.toMatch(/https?:\/\//);
    } finally {
      await db
        .update(genericMerchants)
        .set({
          externalUrl: orig ?? CLOTHING_SEED_EXTERNAL_URL,
          mobileEntries: CLOTHING_SEED_MOBILE_ENTRIES,
        })
        .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID));
    }
  });

  it("库里若误存 javascript: / data: 外链，成功响应里不得出现", async () => {
    const client = await createClient();
    const orig = (
      await db
        .select({ url: genericMerchants.externalUrl })
        .from(genericMerchants)
        .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID))
        .limit(1)
    )[0]?.url;
    await db
      .update(genericMerchants)
      .set({ externalUrl: "javascript:alert(1)", mobileEntries: [] })
      .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID));
    try {
      const response = await send(CLOTHING_AGENT_ID, client.token, "简介是什么");
      expect(response.statusCode).toBe(200);
      const dump = JSON.stringify(response.json());
      expect(dump).not.toContain("javascript:");
      expect(dump).not.toContain("data:");
      expect(dump).toContain("暂无已核验的官方购买入口");
      expect(dump).not.toContain("我没有找到这家店的小程序入口");
    } finally {
      await db
        .update(genericMerchants)
        .set({
          externalUrl: orig ?? CLOTHING_SEED_EXTERNAL_URL,
          mobileEntries: CLOTHING_SEED_MOBILE_ENTRIES,
        })
        .where(eq(genericMerchants.id, CLOTHING_GENERIC_ID));
    }
  });
});

describe("C30a：攻击路径", () => {
  it("无凭证 / 错凭证 → 401；无 ask 勾选 → 403", async () => {
    expect((await send(CLOTHING_AGENT_ID, null, "简介")).statusCode).toBe(401);
    expect((await send(CLOTHING_AGENT_ID, "not-a-token", "简介")).statusCode).toBe(401);
    const noAsk = await createClient(["get_profile"]);
    expect((await send(CLOTHING_AGENT_ID, noAsk.token, "简介")).statusCode).toBe(403);
  });

  it("餐厅 Agent 仍不开本入口 → 404", async () => {
    const client = await createClient();
    const response = await send(RESTAURANT_AGENT_ID, client.token, "你好");
    expect(response.statusCode).toBe(404);
  });
});

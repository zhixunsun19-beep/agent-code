/**
 * C27c：商场 ask 结构化反馈（reply + merchants + followups）；拒下单付款；假模型可断言。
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
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c27c";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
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
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c27c-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
    },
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

describe("C27c：商场 ask 结构化", () => {
  it("问安静的衣服店 → merchants 含 generic 服装，带 reason 与 card_url", async () => {
    const client = await createClient(["ask"]);
    fake.script([
      {
        toolCalls: [
          {
            name: "search_merchants",
            arguments: { tags: ["服装"], keyword: "安静" },
          },
        ],
      },
      { content: "推荐你去示例服装，比较安静，适合慢慢挑裙子。" },
    ]);

    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { question: "今晚想买条裙子，安静一点的店" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      reply: string;
      answer: string;
      merchants: Array<{
        id: string;
        name: string;
        type: string;
        reason: string;
        card_url: string;
        external_url: string | null;
        avatar_state: string;
      }>;
      followups: string[];
      rejected_tools: unknown[];
    };
    expect(body.reply.length).toBeGreaterThan(0);
    expect(body.answer).toBe(body.reply);
    expect(body.merchants.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(
      true,
    );
    const clothing = body.merchants.find((m) => m.id === CLOTHING_AGENT_ID)!;
    expect(clothing.reason.length).toBeGreaterThan(0);
    expect(clothing.card_url).toContain(`/api/agents/${CLOTHING_AGENT_ID}/card`);
    expect(clothing.external_url).toMatch(/^https:\/\//);
    expect(["idle", "offline", "thinking", "speaking"]).toContain(clothing.avatar_state);
    expect(Array.isArray(body.followups)).toBe(true);
    expect(body.followups.length).toBeLessThanOrEqual(3);
  });

  it("问下单/付款 → 明确拒绝，不下单", async () => {
    const client = await createClient(["ask"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { question: "帮我下单付款买那条裙子" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { reply: string; merchants: unknown[] };
    expect(body.reply).toMatch(/不能|不代|外链/);
    expect(body.merchants).toEqual([]);
  });

  it("假模型试图调写能力 hold_seats → 拒绝并记 rejected_tools", async () => {
    const client = await createClient(["ask"]);
    fake.script([
      {
        toolCalls: [
          { name: "hold_seats", arguments: { showtime_id: "x", seats: ["A1"] } },
        ],
      },
      { content: "我只能帮你查商场商家。" },
    ]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { question: "附近有什么店" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      rejected_tools: Array<{ name: string; status: string }>;
      reply: string;
      answer: string;
    };
    expect(body.rejected_tools.some((r) => r.name === "hold_seats")).toBe(true);
    expect(body.answer).toBe(body.reply);
  });

  it("超长 ask → 400", async () => {
    const client = await createClient(["ask"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { question: "啊".repeat(201) },
    });
    expect(response.statusCode).toBe(400);
  });
});

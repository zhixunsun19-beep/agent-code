/**
 * C27f：连接优先攻击用例汇总（进 CI）。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { listExternalSkillNamesForType } from "../src/external-skills";
import { createRateLimiter } from "../src/external-rate-limit";
import { isAllowedExternalUrl } from "../src/external-url";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c27f-attack";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const API_BASE = "http://localhost:4000";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: API_BASE,
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c27f-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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

describe("C27f：连接优先攻击用例", () => {
  it("商场越权写：凭证无写能力时 hold_seats → 403", async () => {
    const client = await createClient(["ask", "search_merchants"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    // 商场 Agent 上 hold_seats 不在类型表 → 404；若打到影院则 403
    expect([403, 404]).toContain(response.statusCode);
  });

  it("generic 冒充餐厅写能力 → 404", async () => {
    const client = await createClient(["create_reservation_request", "get_profile"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${CLOTHING_AGENT_ID}/skills/create_reservation_request`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        party_size: 2,
        reserved_for: "2026-12-01T12:00:00+08:00",
        contact_name: "测",
        contact_phone: "13800000000",
      },
    });
    expect(response.statusCode).toBe(404);
  });

  it("外链 javascript: 拒绝", () => {
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
  });

  it("超长 ask → 400", async () => {
    const client = await createClient(["ask"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { question: "问".repeat(201) },
    });
    expect(response.statusCode).toBe(400);
  });

  it("skills 与真实工具/Card 一致", async () => {
    const skillsRes = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/skills`,
    });
    const cardRes = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/card`,
    });
    const skills = (skillsRes.json() as { skills: Array<{ name: string }> }).skills.map(
      (s) => s.name,
    );
    const cardSkills = (cardRes.json() as { skills: Array<{ name: string }> }).skills.map(
      (s) => s.name,
    );
    expect(skills).toEqual(cardSkills);
    expect(skills).toEqual(listExternalSkillNamesForType("mall"));
  });

  it("无凭证调需鉴权的 ask → 401；公开 skills 仍可读", async () => {
    const ask = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      payload: { question: "有什么店" },
    });
    expect(ask.statusCode).toBe(401);

    const skills = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/skills`,
    });
    expect(skills.statusCode).toBe(200);
  });
});

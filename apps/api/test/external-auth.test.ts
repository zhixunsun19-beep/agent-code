import path from "node:path";

import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { hashToken } from "../src/external-auth";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const DISABLED = Buffer.from("64697361626c6564", "hex").toString() as "disabled";
const ADMIN_TOKEN = "test-admin-token-c17b";
const VENUE_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const TABLE_AGENT_ID = "c0000000-0000-4000-8000-000000000001";

const db = createDb(databaseUrl);

const rateLimiter = createRateLimiter({ limit: 3, windowMs: 60_000 });
const app = buildApp({
  logger: false,
  db,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: rateLimiter,
});

const createdClientIds: string[] = [];

async function createClient(opts?: {
  allowedSkills?: string[];
  status?: "active" | "disabled";
}): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c17b-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills: opts?.allowedSkills ?? ["get_restaurant_info"],
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);

  if (opts?.status === DISABLED) {
    await app.inject({
      method: "PATCH",
      url: `/api/admin/external-clients/${body.id}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: DISABLED },
    });
  }

  return body;
}

async function callSkill(
  agentId: string,
  skill: string,
  token: string | null,
  payload: Record<string, unknown> = {},
) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${agentId}/skills/${skill}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload,
  });
}

beforeEach(() => {
  rateLimiter.reset();
});

afterAll(async () => {
  if (createdClientIds.length > 0) {
    await db.delete(externalCalls).where(sql`${externalCalls.clientId} in ${createdClientIds}`);
    for (const id of createdClientIds) {
      await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
      await db.delete(externalClients).where(eq(externalClients.id, id));
    }
  }
  await db.$client.end();
  await app.close();
});

describe("C17b：外部凭证与调用日志", () => {
  it("无凭证 → 401，并写日志", async () => {
    const response = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", null);
    expect(response.statusCode).toBe(401);

    const [row] = await db
      .select()
      .from(externalCalls)
      .orderBy(sql`${externalCalls.createdAt} desc`)
      .limit(1);
    expect(row?.result).toBe("rejected");
    expect(row?.rejectReason).toBe("missing_token");
  });

  it("错凭证 → 401", async () => {
    const response = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", "totally-wrong-token");
    expect(response.statusCode).toBe(401);
  });

  it("停用后 → 401", async () => {
    const client = await createClient({ status: DISABLED });
    const response = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", client.token);
    expect(response.statusCode).toBe(401);
  });

  it("越权能力 → 403", async () => {
    const client = await createClient({ allowedSkills: ["get_restaurant_info"] });
    const response = await callSkill(VENUE_AGENT_ID, "get_menu", client.token);
    expect(response.statusCode).toBe(403);
  });

  it("不存在能力 → 404", async () => {
    const client = await createClient({ allowedSkills: ["get_restaurant_info"] });
    const response = await callSkill(VENUE_AGENT_ID, "create_draft_order", client.token);
    expect(response.statusCode).toBe(404);
  });

  it("超限 → 429", async () => {
    const client = await createClient({ allowedSkills: ["get_restaurant_info"] });
    for (let i = 0; i < 3; i += 1) {
      const ok = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", client.token);
      expect(ok.statusCode).toBe(200);
    }
    const limited = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", client.token);
    expect(limited.statusCode).toBe(429);
  });

  it("数据库里查不到明文凭证；成功调用写 success 日志；电话打码", async () => {
    const client = await createClient({ allowedSkills: ["get_restaurant_info"] });

    const [stored] = await db
      .select()
      .from(externalClients)
      .where(eq(externalClients.id, client.id))
      .limit(1);
    expect(stored?.tokenHash).toBe(hashToken(client.token));
    expect(JSON.stringify(stored)).not.toContain(client.token);

    const response = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", client.token, {
      phone: "13812345678",
      contact: "张先生",
    });
    // 额外字段被 schema 拒掉 → 400，但仍应记日志且电话打码
    expect(response.statusCode).toBe(400);

    const [log] = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id))
      .orderBy(sql`${externalCalls.createdAt} desc`)
      .limit(1);
    expect(log?.result).toBe("rejected");
    expect(JSON.stringify(log?.arguments)).toContain("138****5678");
    expect(JSON.stringify(log?.arguments)).not.toContain("13812345678");

    const ok = await callSkill(VENUE_AGENT_ID, "get_restaurant_info", client.token);
    expect(ok.statusCode).toBe(200);
    const [successLog] = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id))
      .orderBy(sql`${externalCalls.createdAt} desc`)
      .limit(1);
    expect(successLog?.result).toBe("success");
  });

  it("对桌位 Agent 调用 → 404", async () => {
    const client = await createClient({ allowedSkills: ["get_restaurant_info"] });
    const response = await callSkill(TABLE_AGENT_ID, "get_restaurant_info", client.token);
    expect(response.statusCode).toBe(404);
  });

  it("后台接口无 token → 401", async () => {
    const list = await app.inject({ method: "GET", url: "/api/admin/external-clients" });
    expect(list.statusCode).toBe(401);
    const calls = await app.inject({ method: "GET", url: "/api/admin/external-calls" });
    expect(calls.statusCode).toBe(401);
    const create = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      payload: { name: "x" },
    });
    expect(create.statusCode).toBe(401);
  });
});

import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c17c";
const VENUE_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const TABLE_AGENT_ID = "c0000000-0000-4000-8000-000000000001";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c17c-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function skill(
  token: string,
  name: string,
  payload: Record<string, unknown> = {},
  agentId = VENUE_AGENT_ID,
) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${agentId}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C17c：餐厅只读能力（点餐已归档）", () => {
  it("get_restaurant_info 正常", async () => {
    const client = await createClient();
    const response = await skill(client.token, "get_restaurant_info");
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      name: string;
      address: string;
      is_open: boolean;
      table_count: number;
    };
    expect(body.name).toBeTruthy();
    expect(body.table_count).toBe(10);
    expect(typeof body.is_open).toBe("boolean");
  });

  it("get_menu 已从能力表拿掉", async () => {
    const client = await createClient();
    const response = await skill(client.token, "get_menu");
    expect(response.statusCode).toBe(404);
  });

  it("ask：要下单时拒绝，不编菜单", async () => {
    const client = await createClient();
    const response = await skill(client.token, "ask", { question: "帮我下一单麻婆豆腐" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { answer: string };
    expect(body.answer).toContain("不办理");
  });

  it("ask 超长问题 → 400", async () => {
    const client = await createClient();
    const response = await skill(client.token, "ask", { question: "啊".repeat(201) });
    expect(response.statusCode).toBe(400);
  });

  it("对桌位 Agent 调用 → 404", async () => {
    const client = await createClient();
    const response = await skill(client.token, "get_restaurant_info", {}, TABLE_AGENT_ID);
    expect(response.statusCode).toBe(404);
  });
});

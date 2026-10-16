import path from "node:path";

import {
  createDb,
  externalCalls,
  externalClients,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  listExternalSkillNamesForType,
  listExternalSkillsForCard,
  SKILL_DEFINITIONS_BY_TYPE,
  type BusinessType,
} from "../src/external-skills";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c18a";
const VENUE_AGENT_ID = "c0000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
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
      name: `c18a-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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

describe("C18a：商家类型抽象", () => {
  for (const businessType of ["restaurant", "cinema", "mall", "generic"] as BusinessType[]) {
    it(`注册表 = Card = 网关白名单（${businessType}）`, async () => {
      const registryNames = SKILL_DEFINITIONS_BY_TYPE[businessType].map((s) => s.name);
      const cardNames = listExternalSkillsForCard(businessType).map((s) => s.name);
      const listNames = listExternalSkillNamesForType(businessType);
      expect(cardNames).toEqual(registryNames);
      expect(listNames).toEqual(registryNames);
    });
  }

  it("餐厅 Card 带 business_type=restaurant，能力与餐厅注册表一致", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${VENUE_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as {
      business_type: string;
      skills: Array<{ name: string }>;
      capabilities: { extensions: Array<{ params: { business_type: string } }> };
    };
    expect(card.business_type).toBe("restaurant");
    expect(card.capabilities.extensions[0]?.params.business_type).toBe("restaurant");
    expect(card.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("restaurant"));
  });

  it("对餐厅 Agent 调非餐厅能力 → 404 并记日志", async () => {
    const client = await createClient(["get_restaurant_info", "get_cinema_info"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${VENUE_AGENT_ID}/skills/get_cinema_info`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "skill_not_found" });

    const logs = await db
      .select({
        skill: externalCalls.skill,
        result: externalCalls.result,
        rejectReason: externalCalls.rejectReason,
      })
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id));
    expect(
      logs.some(
        (row) =>
          row.skill === "get_cinema_info" &&
          row.result === "rejected" &&
          row.rejectReason === "skill_not_found",
      ),
    ).toBe(true);
  });

  it("餐厅原有能力调用仍正常", async () => {
    const client = await createClient(["get_restaurant_info"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${VENUE_AGENT_ID}/skills/get_restaurant_info`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { name: string };
    expect(body.name).toBeTruthy();
  });
});

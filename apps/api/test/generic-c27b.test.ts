/**
 * C27b：通用薄模板店家 generic —— 类型隔离、外链校验、搜店、名片能力。
 */
import path from "node:path";

import {
  agents,
  createDb,
  externalCalls,
  externalClients,
  genericMerchants,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { listExternalSkillNamesForType } from "../src/external-skills";
import { createRateLimiter } from "../src/external-rate-limit";
import { isAllowedExternalUrl } from "../src/external-url";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c27b";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const API_BASE = "http://localhost:4000";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: API_BASE,
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
});

const createdClientIds: string[] = [];
const createdAgentIds: string[] = [];
const createdGenericIds: string[] = [];

async function createClient(allowedSkills?: string[]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c27b-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
  for (const id of createdAgentIds) {
    await db.delete(agents).where(eq(agents.id, id));
  }
  for (const id of createdGenericIds) {
    await db.delete(genericMerchants).where(eq(genericMerchants.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C27b：外链校验", () => {
  it("只允许 http/https，拒绝 javascript: 等", () => {
    expect(isAllowedExternalUrl("https://example.com/shop")).toBe(true);
    expect(isAllowedExternalUrl("http://example.com/a")).toBe(true);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("data:text/html,hi")).toBe(false);
    expect(isAllowedExternalUrl("/relative")).toBe(false);
    expect(isAllowedExternalUrl("ftp://example.com")).toBe(false);
  });
});

describe("C27b：generic 种子与 Card", () => {
  it("商场 Card 下属列表含示例服装/首饰", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as {
      merchants?: Array<{ name: string; type: string }>;
    };
    const merchants = card.merchants ?? [];
    expect(merchants.some((m) => m.name === "演示·示例服装" && m.type === "generic")).toBe(true);
    expect(merchants.some((m) => m.name === "演示·示例首饰" && m.type === "generic")).toBe(true);
  });

  it("generic Card 能力为 get_profile / list_links / ask（全部只读）", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${CLOTHING_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as {
      business_type: string;
      skills: Array<{ name: string }>;
      external_url?: string | null;
    };
    expect(card.business_type).toBe("generic");
    expect(card.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("generic"));
    expect(card.skills.map((s) => s.name)).toEqual(["get_profile", "list_links", "ask"]);
    expect(card.external_url).toMatch(/^https:\/\//);
  });
});

describe("C27b：只读能力与类型隔离", () => {
  it("get_profile 返回店名/标签/外链", async () => {
    const client = await createClient(["get_profile", "list_links"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${CLOTHING_AGENT_ID}/skills/get_profile`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      name: string;
      tags: string[];
      external_url: string | null;
    };
    expect(body.name).toBe("演示·示例服装");
    expect(body.tags).toContain("服装");
    expect(body.external_url).toBe("https://example.com/demo/clothing");
  });

  it("对 generic 调餐厅写能力 → 404", async () => {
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
    expect(response.json()).toEqual({ error: "skill_not_found" });
  });

  it("search_merchants 能按标签搜到 generic 服装", async () => {
    const client = await createClient(["search_merchants"]);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/search_merchants`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { tags: ["服装"] },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      merchants: Array<{ id: string; type: string; name: string; external_url?: string | null }>;
    };
    expect(body.merchants.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(
      true,
    );
    const clothing = body.merchants.find((m) => m.id === CLOTHING_AGENT_ID);
    expect(clothing?.external_url).toMatch(/^https:\/\//);
  });

  it("旧餐厅 Card 行为不变", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as { business_type: string; skills: Array<{ name: string }> };
    expect(card.business_type).toBe("restaurant");
    expect(card.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("restaurant"));
  });
});

describe("C27b：后台建改与无效外链", () => {
  it("创建时 javascript: 外链被拒；合法 https 可通过", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {
        name: `临时拒链店-${Date.now()}`,
        external_url: "javascript:alert(1)",
      },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "invalid_external_url" });

    const ok = await app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {
        name: `临时通用店-${Date.now()}`,
        description: "测试",
        external_url: "https://mp.weixin.qq.com/temp-generic",
        tags: ["测试"],
      },
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json() as {
      merchant: { agent_id: string; business_type: string; external_url: string | null };
    };
    expect(body.merchant.business_type).toBe("generic");
    expect(body.merchant.external_url).toBe("https://mp.weixin.qq.com/temp-generic");
    createdAgentIds.push(body.merchant.agent_id);

    const [agent] = await db
      .select({ genericMerchantId: agents.genericMerchantId })
      .from(agents)
      .where(eq(agents.id, body.merchant.agent_id))
      .limit(1);
    if (agent?.genericMerchantId) {
      createdGenericIds.push(agent.genericMerchantId);
    }

    const patchBad = await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/generic-merchants/${body.merchant.agent_id}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { external_url: "data:text/html,x" },
    });
    expect(patchBad.statusCode).toBe(400);
  });
});

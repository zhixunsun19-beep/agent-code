/**
 * C20b：商场 Agent Card 层级（父 mall ↔ 子商家；discoverableInMall）。
 */
import path from "node:path";

import {
  agents,
  createDb,
  externalCalls,
  externalClients,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  AGENT_HIERARCHY_EXTENSION_URI,
  BUSINESS_TYPE_EXTENSION_URI,
} from "../src/agent-card";
import {
  listExternalSkillNamesForType,
  listExternalSkillsForCard,
  SKILL_DEFINITIONS_BY_TYPE,
} from "../src/external-skills";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c20b-card";
const API_BASE = "http://localhost:4000";

const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const SUSHI_VENUE = "c0000000-0000-4000-8000-000000000098";
const RESTAURANT_VENUE = "c0000000-0000-4000-8000-000000000099";
const CINEMA_AGENT = "c1000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: API_BASE,
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills?: string[]): Promise<{ id: string; token: string }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c20b-card-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

afterAll(async () => {
  await db
    .update(agents)
    .set({ discoverableInMall: true })
    .where(eq(agents.id, SUSHI_VENUE));
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

type HierarchyExt = {
  uri: string;
  params: {
    role?: string;
    children?: Array<{ name: string; type: string; floor: number | null; card: string }>;
    parent?: { name: string; card: string };
  };
};

describe("C20b：商场 Agent Card 层级", () => {
  it("注册表 = Card = 网关白名单（mall）", () => {
    const registryNames = SKILL_DEFINITIONS_BY_TYPE.mall.map((s) => s.name);
    const cardNames = listExternalSkillsForCard("mall").map((s) => s.name);
    const listNames = listExternalSkillNamesForType("mall");
    expect(cardNames).toEqual(registryNames);
    expect(listNames).toEqual(registryNames);
  });

  it("商场 Card：仅列出 discoverable 下属；含 hierarchy parent 扩展", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as {
      name: string;
      business_type: string;
      address: string;
      opening_hours: unknown;
      skills: Array<{ name: string }>;
      url: string;
      merchants: Array<{ name: string; type: string; floor: number | null; card: string }>;
      capabilities: { extensions: HierarchyExt[] };
    };

    expect(card.business_type).toBe("mall");
    expect(card.name).toContain("龙湖·北城天街");
    expect(typeof card.address).toBe("string");
    expect(card.opening_hours).toBeTruthy();
    expect(card.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("mall"));
    expect(card.url).toContain(`/api/agents/${MALL_AGENT_ID}/skills/`);

    expect(card.merchants.length).toBeGreaterThanOrEqual(5);
    expect(card.merchants.some((m) => m.card.includes(SUSHI_VENUE))).toBe(true);
    expect(card.merchants.some((m) => m.card.includes(RESTAURANT_VENUE))).toBe(true);
    expect(card.merchants.some((m) => m.card.includes(CINEMA_AGENT))).toBe(true);
    for (const m of card.merchants) {
      expect(["restaurant", "cinema", "generic"]).toContain(m.type);
      expect(m.card).toMatch(/\/api\/agents\/.+\/card$/);
      expect(typeof m.name).toBe("string");
    }

    const bizExt = card.capabilities.extensions.find((e) => e.uri === BUSINESS_TYPE_EXTENSION_URI);
    expect(bizExt?.params).toMatchObject({ business_type: "mall" });

    const hier = card.capabilities.extensions.find((e) => e.uri === AGENT_HIERARCHY_EXTENSION_URI);
    expect(hier?.params.role).toBe("parent");
    expect(hier?.params.children).toEqual(card.merchants);
  });

  it("discoverableInMall=false → 从商场 Card 消失；自家 Card 与能力仍可用", async () => {
    await db
      .update(agents)
      .set({ discoverableInMall: false })
      .where(eq(agents.id, SUSHI_VENUE));

    try {
      const mallCard = await app.inject({
        method: "GET",
        url: `/api/agents/${MALL_AGENT_ID}/card`,
      });
      expect(mallCard.statusCode).toBe(200);
      const mall = mallCard.json() as {
        merchants: Array<{ card: string }>;
      };
      expect(mall.merchants.some((m) => m.card.includes(SUSHI_VENUE))).toBe(false);
      expect(mall.merchants.some((m) => m.card.includes(RESTAURANT_VENUE))).toBe(true);

      const own = await app.inject({
        method: "GET",
        url: `/api/agents/${SUSHI_VENUE}/card`,
      });
      expect(own.statusCode).toBe(200);
      const ownCard = own.json() as {
        business_type: string;
        mall?: { name: string; card: string };
        skills: Array<{ name: string }>;
      };
      expect(ownCard.business_type).toBe("restaurant");
      expect(ownCard.mall?.card).toContain(MALL_AGENT_ID);
      expect(ownCard.skills.map((s) => s.name)).toEqual(
        listExternalSkillNamesForType("restaurant"),
      );

      const client = await createClient(["get_restaurant_info"]);
      const skill = await app.inject({
        method: "POST",
        url: `/api/agents/${SUSHI_VENUE}/skills/get_restaurant_info`,
        headers: { authorization: `Bearer ${client.token}` },
        payload: {},
      });
      expect(skill.statusCode).toBe(200);
      expect((skill.json() as { name: string }).name).toBeTruthy();
    } finally {
      await db
        .update(agents)
        .set({ discoverableInMall: true })
        .where(eq(agents.id, SUSHI_VENUE));
    }
  });

  it("商家 Card 带所属 mall（name + card）；hierarchy child 扩展", async () => {
    for (const agentId of [RESTAURANT_VENUE, SUSHI_VENUE, CINEMA_AGENT]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/agents/${agentId}/card`,
      });
      expect(response.statusCode).toBe(200);
      const card = response.json() as {
        business_type: string;
        mall: { name: string; card: string };
        capabilities: { extensions: HierarchyExt[] };
      };
      expect(card.mall.name).toContain("龙湖·北城天街");
      expect(card.mall.card).toBe(`${API_BASE}/api/agents/${MALL_AGENT_ID}/card`);

      const hier = card.capabilities.extensions.find((e) => e.uri === AGENT_HIERARCHY_EXTENSION_URI);
      expect(hier?.params.role).toBe("child");
      expect(hier?.params.parent).toEqual(card.mall);
    }
  });

  it("平台入口列出商场 Agent；商家条目带所属 mall", async () => {
    const response = await app.inject({ method: "GET", url: "/.well-known/agent.json" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      agents: Array<{
        name: string;
        business_type: string;
        card: string;
        mall?: { name: string; card: string };
      }>;
    };

    const mallEntry = body.agents.find((a) => a.card.includes(MALL_AGENT_ID));
    expect(mallEntry?.business_type).toBe("mall");
    expect(mallEntry?.mall).toBeUndefined();
    expect(body.agents.filter((a) => a.business_type === "mall")).toHaveLength(1);
    expect(JSON.stringify(body.agents)).not.toContain("c2000000-0000-4000-8000-00000000ae01");

    const sushi = body.agents.find((a) => a.card.includes(SUSHI_VENUE));
    expect(sushi?.business_type).toBe("restaurant");
    expect(sushi?.mall?.card).toBe(`${API_BASE}/api/agents/${MALL_AGENT_ID}/card`);
    expect(sushi?.mall?.name).toContain("龙湖·北城天街");

    const cinema = body.agents.find((a) => a.card.includes(CINEMA_AGENT));
    expect(cinema?.business_type).toBe("cinema");
    expect(cinema?.mall?.card).toContain(MALL_AGENT_ID);
  });

  it("无商场关联的商家 Card 不含 mall 字段（临时解绑）", async () => {
    await db.update(agents).set({ mallId: null }).where(eq(agents.id, SUSHI_VENUE));
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/agents/${SUSHI_VENUE}/card`,
      });
      expect(response.statusCode).toBe(200);
      const card = response.json() as {
        mall?: unknown;
        capabilities: { extensions: HierarchyExt[] };
      };
      expect(card.mall).toBeUndefined();
      expect(
        card.capabilities.extensions.some((e) => e.uri === AGENT_HIERARCHY_EXTENSION_URI),
      ).toBe(false);
    } finally {
      await db.update(agents).set({ mallId: MALL_ID }).where(eq(agents.id, SUSHI_VENUE));
    }
  });
});

import path from "node:path";

import {
  agents,
  createDb,
  restaurants,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { listExternalSkillsForCard } from "../src/external-skills";
import { DEFAULT_SEED_RESTAURANT_ID } from "../src/admin-menu";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const DISABLED = Buffer.from("64697361626c6564", "hex").toString() as "disabled";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  adminToken: "test-admin-token-c17a",
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
});

const VENUE_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const TABLE_AGENT_ID = "c0000000-0000-4000-8000-000000000001";

const SENSITIVE_KEYS = ["code_id", "codeId", "admin", "ADMIN", "admin_token", "table_id", "created_at"];

let originalName = "川味小馆";
let originalIsOpen = true;

beforeAll(async () => {
  const [row] = await db
    .select({ name: restaurants.name, isOpen: restaurants.isOpen })
    .from(restaurants)
    .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID))
    .limit(1);
  if (row) {
    originalName = row.name;
    originalIsOpen = row.isOpen;
  }
});

afterAll(async () => {
  await db
    .update(restaurants)
    .set({ name: originalName, isOpen: originalIsOpen })
    .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));
  await db
    .update(agents)
    .set({ status: "active" })
    .where(eq(agents.id, VENUE_AGENT_ID));
  await db.$client.end();
  await app.close();
});

describe("C17a：Agent Card", () => {
  it("平台入口只列出启用中的门店 Agent", async () => {
    const response = await app.inject({ method: "GET", url: "/.well-known/agent.json" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      agents: Array<{ name: string; card: string }>;
    };
    expect(body.agents.length).toBeGreaterThanOrEqual(1);
    expect(body.agents.every((a) => a.card.includes("/api/agents/") && a.card.endsWith("/card"))).toBe(
      true,
    );
    expect(body.agents.some((a) => a.card.includes(VENUE_AGENT_ID))).toBe(true);
    expect(body.agents.some((a) => a.card.includes(TABLE_AGENT_ID))).toBe(false);
    const venue = body.agents.find((a) => a.card.includes(VENUE_AGENT_ID)) as {
      name: string;
      card: string;
      business_type?: string;
    };
    expect(venue.business_type).toBe("restaurant");
  });

  it("门店 Card 字段齐全且不含敏感字段；能力清单 == 白名单", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${VENUE_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as Record<string, unknown>;

    expect(card.name).toBe(`${originalName} Agent`);
    expect(typeof card.description).toBe("string");
    expect(typeof card.address).toBe("string");
    expect(card.opening_hours).toBeTruthy();
    expect(typeof card.is_open).toBe("boolean");
    expect(typeof card.table_count).toBe("number");
    expect(card.version).toBeTruthy();
    expect(card.authentication).toMatchObject({ schemes: ["Bearer"] });
    expect(String(card.url)).toContain(`/api/agents/${VENUE_AGENT_ID}/skills/`);

    const skills = card.skills as Array<{ name: string }>;
    const whitelist = listExternalSkillsForCard("restaurant");
    expect(skills.map((s) => s.name)).toEqual(whitelist.map((s) => s.name));
    expect(card.business_type).toBe("restaurant");

    const serialized = JSON.stringify(card);
    for (const key of SENSITIVE_KEYS) {
      expect(serialized.toLowerCase().includes(key.toLowerCase())).toBe(false);
    }
  });

  it("改店名 / 切休息中后 Card 跟着变", async () => {
    await db
      .update(restaurants)
      .set({ name: "测试火锅店", isOpen: false })
      .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));

    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${VENUE_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(200);
    const card = response.json() as { name: string; is_open: boolean };
    expect(card.name).toBe("测试火锅店 Agent");
    expect(card.is_open).toBe(false);

    await db
      .update(restaurants)
      .set({ name: originalName, isOpen: originalIsOpen })
      .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));
  });

  it("桌位 Agent → 404", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${TABLE_AGENT_ID}/card`,
    });
    expect(response.statusCode).toBe(404);
  });

  it("停用门店 Agent → 404，且不出现在平台入口", async () => {
    await db.update(agents).set({ status: DISABLED }).where(eq(agents.id, VENUE_AGENT_ID));

    const card = await app.inject({
      method: "GET",
      url: `/api/agents/${VENUE_AGENT_ID}/card`,
    });
    expect(card.statusCode).toBe(404);

    const discovery = await app.inject({ method: "GET", url: "/.well-known/agent.json" });
    const body = discovery.json() as { agents: Array<{ card: string }> };
    expect(body.agents.some((a) => a.card.includes(VENUE_AGENT_ID))).toBe(false);

    await db.update(agents).set({ status: "active" }).where(eq(agents.id, VENUE_AGENT_ID));
  });

  it("不存在的 id → 404", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/agents/00000000-0000-4000-8000-000000000000/card",
    });
    expect(response.statusCode).toBe(404);
  });
});

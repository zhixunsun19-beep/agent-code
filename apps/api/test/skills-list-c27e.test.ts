/**
 * C27e：GET skills 清单与 Card 能力一致；轻量字段 name/description/input/readonly。
 */
import path from "node:path";

import { createDb } from "@agent-code/db";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { listExternalSkillNamesForType } from "../src/external-skills";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  adminToken: "test-admin-token-c27e",
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

afterAll(async () => {
  await db.$client.end();
  await app.close();
});

describe("C27e：GET /skills 清单", () => {
  it("商场 skills 与 Card 能力名一致，且全部 readonly", async () => {
    const skillsRes = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/skills`,
    });
    expect(skillsRes.statusCode).toBe(200);
    const skillsBody = skillsRes.json() as {
      business_type: string;
      skills: Array<{ name: string; description: string; input: string; readonly: boolean }>;
    };
    expect(skillsBody.business_type).toBe("mall");
    expect(skillsBody.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("mall"));
    expect(skillsBody.skills.every((s) => s.readonly === true)).toBe(true);
    expect(skillsBody.skills.every((s) => s.description.length > 0 && s.input.length > 0)).toBe(
      true,
    );

    const cardRes = await app.inject({
      method: "GET",
      url: `/api/agents/${MALL_AGENT_ID}/card`,
    });
    const card = cardRes.json() as { skills: Array<{ name: string }> };
    expect(skillsBody.skills.map((s) => s.name)).toEqual(card.skills.map((s) => s.name));
  });

  it("generic skills 为 get_profile / list_links / ask", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${CLOTHING_AGENT_ID}/skills`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { skills: Array<{ name: string }> };
    expect(body.skills.map((s) => s.name)).toEqual(["get_profile", "list_links", "ask"]);
  });

  it("不存在的 Agent → 404", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/agents/00000000-0000-4000-8000-000000000099/skills",
    });
    expect(response.statusCode).toBe(404);
  });

  it("餐厅 skills 与注册表一致（回归）", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { skills: Array<{ name: string }> };
    expect(body.skills.map((s) => s.name)).toEqual(listExternalSkillNamesForType("restaurant"));
  });
});

describe("C27e：skills readonly 按真实能力", () => {
  it("影院 submit_virtual_payment.readonly === false；写能力不全为 true", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      skills: Array<{ name: string; readonly: boolean }>;
    };
    const pay = body.skills.find((s) => s.name === "submit_virtual_payment");
    expect(pay?.readonly).toBe(false);
    const hold = body.skills.find((s) => s.name === "hold_seats");
    expect(hold?.readonly).toBe(false);
    const info = body.skills.find((s) => s.name === "get_cinema_info");
    expect(info?.readonly).toBe(true);
  });

  it("餐厅 create_reservation_request.readonly === false", async () => {
    const response = await app.inject({
      method: "GET",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      skills: Array<{ name: string; readonly: boolean }>;
    };
    const create = body.skills.find((s) => s.name === "create_reservation_request");
    expect(create?.readonly).toBe(false);
    const info = body.skills.find((s) => s.name === "get_restaurant_info");
    expect(info?.readonly).toBe(true);
  });

  it("商场与 generic 的 skills 仍全部 readonly === true", async () => {
    for (const agentId of [MALL_AGENT_ID, CLOTHING_AGENT_ID]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/agents/${agentId}/skills`,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        skills: Array<{ name: string; readonly: boolean }>;
      };
      expect(body.skills.length).toBeGreaterThan(0);
      expect(body.skills.every((s) => s.readonly === true)).toBe(true);
    }
  });

  it("对商场 / generic 调 submit_virtual_payment → 404", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: "Bearer test-admin-token-c27e" },
      payload: {
        name: `c27e-ro-${Date.now()}`,
        allowedSkills: ["submit_virtual_payment", "ask", "get_profile"],
      },
    });
    expect(created.statusCode).toBe(201);
    const { token } = created.json() as { token: string };

    for (const agentId of [MALL_AGENT_ID, CLOTHING_AGENT_ID]) {
      const response = await app.inject({
        method: "POST",
        url: `/api/agents/${agentId}/skills/submit_virtual_payment`,
        headers: { authorization: `Bearer ${token}` },
        payload: { ticket_order_id: "00000000-0000-4000-8000-000000000001" },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "skill_not_found" });
    }
  });
});


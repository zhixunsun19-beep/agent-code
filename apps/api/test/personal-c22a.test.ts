/**
 * C22a：个人 Agent 复用规划代码，用自己的凭证出方案；外部调用记录的调用方是「至洵的 Agent」。
 */
import fs from "node:fs";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { PERSONAL_AGENT_DEFAULT_NAME } from "../src/personal/token";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22a";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const createdClientIds: string[] = [];

function makeInjectFetch(target: ReturnType<typeof buildApp>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const response = await target.inject({
      method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
      url: pathAndQuery,
      headers: Object.fromEntries(
        Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      ),
      payload: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: { "content-type": "application/json" },
    });
  };
}

let gateway: ReturnType<typeof buildApp>;
let personalApp: ReturnType<typeof buildApp>;
let clientId: string;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    personalWebBaseUrl: "http://localhost:3002",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: PERSONAL_AGENT_DEFAULT_NAME,
      allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
    },
  });
  expect(create.statusCode).toBe(201);
  const body = create.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  clientId = body.id;

  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    personalWebBaseUrl: "http://localhost:3002",
    chatModel: createFakeChatModel(),
    personalClientToken: body.token,
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C22a 个人 Agent", () => {
  it("规划代码在 planner，助理目录只是再导出，不复制第二份实现", () => {
    const planner = fs.readFileSync(
      path.join(process.cwd(), "src/planner/date-chat.ts"),
      "utf8",
    );
    expect(planner).toContain("export async function runDatePlanningChat");
    const shim = fs.readFileSync(path.join(process.cwd(), "src/assistant/date-chat.ts"), "utf8");
    expect(shim).toContain('export * from "../planner/date-chat"');
    expect(shim).not.toContain("function runDatePlanningChat");
    const personal = fs.readFileSync(path.join(process.cwd(), "src/personal/routes.ts"), "utf8");
    expect(personal).toContain("registerAssistantRoutes");
    expect(personal).not.toContain("function runDatePlanningChat");
    expect(personal).not.toMatch(/from\s+["']\.\.\/cinema-tickets["']/);
    expect(personal).not.toMatch(/from\s+["']\.\.\/reservations["']/);
  });

  it("说出约会需求能出方案，方案页属于 3002，调用方是至洵的 Agent", async () => {
    const identity = await personalApp.inject({ method: "GET", url: "/api/personal/identity" });
    expect(identity.json()).toMatchObject({ name: PERSONAL_AGENT_DEFAULT_NAME, token_ready: true });

    const renamed = await personalApp.inject({
      method: "POST",
      url: "/api/personal/identity",
      payload: { name: "至洵的出行 Agent" },
    });
    expect(renamed.statusCode).toBe(200);

    const back = await personalApp.inject({
      method: "POST",
      url: "/api/personal/identity",
      payload: { name: PERSONAL_AGENT_DEFAULT_NAME },
    });
    expect(back.statusCode).toBe(200);

    const chat = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: {
        message: "今晚和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场",
        contact_name: "至洵",
        contact_phone: "13800000001",
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as {
      options: Array<Record<string, unknown>>;
      requirements: Record<string, unknown>;
      trace_id: string;
      reply: string;
    };
    expect(body.options.length).toBeGreaterThanOrEqual(1);
    expect(body.options.length).toBeLessThanOrEqual(3);
    expect(body.reply).not.toMatch(/演示数据/);

    const plan = await personalApp.inject({
      method: "POST",
      url: "/api/personal/plans",
      payload: {
        option: body.options[0],
        requirements: body.requirements,
        options: body.options,
        selected_index: 0,
        contact_name: "至洵",
        contact_phone: "13800000001",
        trace_id: body.trace_id,
      },
    });
    expect(plan.statusCode).toBe(201);
    const planBody = plan.json() as { id: string; plan_url: string };
    expect(planBody.plan_url).toBe(`http://localhost:3002/plan/${planBody.id}`);

    const loaded = await personalApp.inject({
      method: "GET",
      url: `/api/personal/plans/${planBody.id}`,
    });
    expect(loaded.statusCode).toBe(200);

    const calls = await db.select().from(externalCalls).where(eq(externalCalls.clientId, clientId));
    expect(calls.length).toBeGreaterThan(0);
    const [client] = await db.select().from(externalClients).where(eq(externalClients.id, clientId));
    expect(client?.name).toBe(PERSONAL_AGENT_DEFAULT_NAME);

    const adminCalls = await gateway.inject({
      method: "GET",
      url: `/api/admin/external-calls?trace_id=${encodeURIComponent(body.trace_id)}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(adminCalls.statusCode).toBe(200);
    const listed = adminCalls.json() as { calls: Array<{ client_name: string | null }> };
    expect(listed.calls.length).toBeGreaterThan(0);
    expect(listed.calls.every((row) => row.client_name === PERSONAL_AGENT_DEFAULT_NAME)).toBe(true);
  });
});

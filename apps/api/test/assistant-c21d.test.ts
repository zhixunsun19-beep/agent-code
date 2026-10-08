/**
 * C21d：幕后时间线条目齐全、敏感字段打码、查不到别人凭证的日志。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  reservations,
  ticketOrders,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c21d";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const createdClientIds: string[] = [];
const createdPlanIds: string[] = [];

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
let assistantApp: ReturnType<typeof buildApp>;
let clientToken: string;
let otherToken: string;
let otherApp: ReturnType<typeof buildApp>;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });

  for (const name of [`c21d-a-${Date.now()}`, `c21d-b-${Date.now()}`]) {
    const create = await gateway.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
    });
    const body = create.json() as { id: string; token: string };
    createdClientIds.push(body.id);
    if (!clientToken) clientToken = body.token;
    else otherToken = body.token;
  }

  assistantApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
  otherApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    assistantClientToken: otherToken,
    assistantFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

afterAll(async () => {
  for (const id of createdPlanIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(reservations).where(eq(reservations.sourceClientId, id));
    await db.delete(ticketOrders).where(eq(ticketOrders.sourceClientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await otherApp.close();
  await assistantApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C21d 幕后时间线", () => {
  it("完整规划后时间线条目齐全且按时间排序；敏感字段打码", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "20:00",
          order: "eat_then_watch",
        }),
      },
      { content: "解释" },
    ]);
    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚吃饭看电影预算400想8点前开场",
        contact_name: "阿测",
        contact_phone: "13911112222",
      },
    });
    const chatBody = chat.json() as {
      options: Array<Record<string, unknown>>;
      requirements: Record<string, unknown>;
      trace_id: string;
    };
    const created = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/plans",
      payload: {
        option: chatBody.options[0],
        requirements: chatBody.requirements,
        contact_name: "阿测",
        contact_phone: "13911112222",
        trace_id: chatBody.trace_id,
      },
    });
    expect(created.statusCode).toBe(201);
    const planId = (created.json() as { id: string }).id;
    createdPlanIds.push(planId);
    const book = await assistantApp.inject({
      method: "POST",
      url: `/api/assistant/plans/${planId}/book`,
      payload: {
        contact_name: "阿测",
        contact_phone: "13911112222",
      },
    });
    expect(book.statusCode).toBe(200);

    const timeline = await assistantApp.inject({
      method: "GET",
      url: `/api/assistant/plans/${planId}/timeline`,
    });
    expect(timeline.statusCode).toBe(200);
    const body = timeline.json() as {
      entries: Array<{
        at: string;
        skill: string;
        summary: string;
        arguments: unknown;
      }>;
    };
    expect(body.entries.length).toBeGreaterThan(3);
    const skills = body.entries.map((e) => e.skill);
    expect(skills).toContain("search_merchants");
    expect(skills.some((s) => s === "hold_seats" || s === "list_showtimes")).toBe(true);

    for (let i = 1; i < body.entries.length; i += 1) {
      expect(Date.parse(body.entries[i]!.at)).toBeGreaterThanOrEqual(
        Date.parse(body.entries[i - 1]!.at),
      );
    }

    const blob = JSON.stringify(body.entries);
    expect(blob).not.toMatch(/13911112222/);
    expect(blob).not.toMatch(/Bearer /i);

    // 后台可按追踪编号筛选
    const admin = await gateway.inject({
      method: "GET",
      url: `/api/admin/external-calls?trace_id=${encodeURIComponent(chatBody.trace_id)}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(admin.statusCode).toBe(200);
    const adminBody = admin.json() as { calls: Array<{ trace_id: string | null }> };
    expect(adminBody.calls.length).toBeGreaterThan(0);
    expect(adminBody.calls.every((c) => c.trace_id === chatBody.trace_id)).toBe(true);
  });

  it("查不到别的凭证的日志", async () => {
    const [plan] = await db.select().from(assistantPlans).limit(1);
    if (!plan) return;
    const peek = await otherApp.inject({
      method: "GET",
      url: `/api/assistant/plans/${plan.id}/timeline`,
    });
    expect(peek.statusCode).toBe(404);
  });
});

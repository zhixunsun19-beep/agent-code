/**
 * C22b：资料引导可用；和女朋友吃饭时按她的忌口排，并说明依据。记忆要先问再存。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  personalCompanions,
  personalMemories,
  personalProfile,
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

const ADMIN_TOKEN = "test-admin-token-c22b";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const createdClientIds: string[] = [];

function makeInjectFetch(target: ReturnType<typeof buildApp>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const response = await target.inject({
      method: (init?.method as "GET" | "POST" | "PUT" | "DELETE" | undefined) ?? "GET",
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
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c22b-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = create.json() as { id: string; token: string };
  clientId = body.id;
  createdClientIds.push(body.id);
  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    personalClientToken: body.token,
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.clientId, id));
    await db.delete(personalMemories).where(eq(personalMemories.clientId, id));
    await db.delete(personalCompanions).where(eq(personalCompanions.clientId, id));
    await db.delete(personalProfile).where(eq(personalProfile.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C22b 资料与记忆", () => {
  it("没填过的手机号是空的，不编造", async () => {
    const res = await personalApp.inject({ method: "GET", url: "/api/personal/profile" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      display_name: null,
      phone: null,
      dietary: null,
      onboarded: false,
      companions: [],
      memories: [],
    });
  });

  it("填好资料后，和女朋友吃饭不用再报人数和忌口", async () => {
    const saved = await personalApp.inject({
      method: "PUT",
      url: "/api/personal/profile",
      payload: {
        display_name: "至洵",
        phone: null,
        dietary: null,
        taste: null,
        default_budget_yuan: 400,
        onboarded: true,
        companions: [{ label: "女朋友", dietary: "不吃辣" }],
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      display_name: "至洵",
      phone: null,
      default_budget_yuan: 400,
      companions: [{ label: "女朋友", dietary: "不吃辣" }],
    });

    const chat = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: {
        message: "今晚和女朋友吃饭看电影",
        conversation_id: "c22b-date",
        contact_name: "至洵",
        contact_phone: "13800000001",
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as {
      reply: string;
      options: unknown[];
      requirements: { party_size: number; no_spicy?: boolean; budget_yuan: number };
    };
    expect(body.reply).toContain("按你资料里她不吃辣排的");
    expect(body.reply.indexOf("按你资料里她不吃辣排的")).toBeLessThan(
      body.reply.indexOf("方案") === -1 ? body.reply.length : body.reply.indexOf("方案"),
    );
    expect(body.options.length).toBeGreaterThanOrEqual(1);
    expect(body.requirements.party_size).toBe(2);
    expect(body.requirements.no_spicy).toBe(true);
    expect(body.requirements.budget_yuan).toBe(400);
    expect(body.reply).not.toMatch(/几位/);

    const plan = await personalApp.inject({
      method: "POST",
      url: "/api/personal/plans",
      payload: {
        option: body.options[0],
        requirements: body.requirements,
        options: body.options,
        selected_index: 0,
        contact_name: "至洵",
        contact_phone: "",
        trace_id: (chat.json() as { trace_id: string }).trace_id,
      },
    });
    expect(plan.statusCode).toBe(201);
  });

  it("可以添加多个常去的人，并逐个删除", async () => {
    const saved = await personalApp.inject({
      method: "PUT",
      url: "/api/personal/profile",
      payload: {
        display_name: "至洵",
        phone: null,
        onboarded: true,
        companions: [
          { label: "女朋友", dietary: "不吃辣" },
          { label: "妈妈", dietary: "不吃香菜" },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    const companions = (saved.json() as { companions: Array<{ id: string; label: string }> })
      .companions;
    expect(companions).toHaveLength(2);
    const removed = await personalApp.inject({
      method: "DELETE",
      url: `/api/personal/companions/${companions[0]!.id}`,
    });
    expect(removed.statusCode).toBe(200);
    const after = await personalApp.inject({ method: "GET", url: "/api/personal/profile" });
    expect((after.json() as { companions: Array<{ label: string }> }).companions.map((c) => c.label)).toEqual([
      "妈妈",
    ]);
  });

  it("新偏好先问，同意才存，可以删；拒绝不存", async () => {
    const ask = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "我不吃香菜", conversation_id: "c22b-memory" },
    });
    expect(ask.statusCode).toBe(200);
    expect((ask.json() as { reply: string }).reply).toContain("要我记住「不吃香菜」吗？");

    const before = await personalApp.inject({ method: "GET", url: "/api/personal/profile" });
    expect((before.json() as { memories: unknown[] }).memories).toEqual([]);

    const yes = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "要", conversation_id: "c22b-memory" },
    });
    expect((yes.json() as { reply: string }).reply).toContain("记下了");

    const after = await personalApp.inject({ method: "GET", url: "/api/personal/profile" });
    const memories = (after.json() as { memories: Array<{ id: string; content: string }> }).memories;
    expect(memories.map((item) => item.content)).toContain("不吃香菜");

    const removed = await personalApp.inject({
      method: "DELETE",
      url: `/api/personal/memories/${memories[0]!.id}`,
    });
    expect(removed.statusCode).toBe(200);

    const askAgain = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "我不吃香菜", conversation_id: "c22b-memory-2" },
    });
    expect((askAgain.json() as { reply: string }).reply).toContain("要我记住");
    const no = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "不用", conversation_id: "c22b-memory-2" },
    });
    expect((no.json() as { reply: string }).reply).toContain("不记");
    const still = await personalApp.inject({ method: "GET", url: "/api/personal/profile" });
    expect((still.json() as { memories: unknown[] }).memories).toEqual([]);
  });
});

/**
 * C21f2 回归守门，不许删、不许跳过。
 *
 * 守门原因：浏览器新开对话发第一句时会带 conversation_id:null / trace_id:null /
 * requirements:null；Ajv coerceTypes:false 下 type:"string" 会直接 400 invalid_request，
 * 前端只显示「请求失败」。改前 400，改后 200。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { clearConversationRequirements } from "../src/assistant/conversation-state";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c21f2";
const afternoonNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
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
let clientToken: string;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => afternoonNow,
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c21f2-${Date.now()}`,
      allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
    },
  });
  expect(create.statusCode).toBe(201);
  const body = create.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  clientToken = body.token;
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await gateway.close();
  await db.$client.end();
});

beforeEach(() => {
  clearConversationRequirements();
  fake.script([]);
});

function buildAssistant() {
  return buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => afternoonNow,
  });
}

/** 与浏览器 AssistantChatClient 首句 JSON.stringify 形态一致（含 null） */
function browserFirstChatPayload(message: string) {
  return {
    message,
    history: [] as Array<{ role: "user" | "assistant"; content: string }>,
    contact_name: "测试",
    contact_phone: "13800000001",
    conversation_id: null,
    requirements: null,
    trace_id: null,
  };
}

describe("C21f2 浏览器真实请求体", () => {
  it("新开对话发第一句能成功（浏览器真实请求体）", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "20:00",
          order: "eat_then_watch",
        }),
      },
      { content: "可以，先看这几套。" },
    ]);
    const app = buildAssistant();
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: browserFirstChatPayload(
        "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场",
      ),
    });
    // 改前 400 invalid_request；改后 200 且有回复
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as {
      reply: string;
      conversation_id: string;
      trace_id: string;
      requirements: Record<string, unknown> | null;
      options: unknown[];
      error?: string;
    };
    expect(body.error).toBeUndefined();
    expect(body.reply.length).toBeGreaterThan(0);
    expect(body.conversation_id).toBeTruthy();
    expect(body.trace_id).toBeTruthy();
    expect(body.requirements).toBeTruthy();
    await app.close();
  });

  it("第二轮带回 conversation_id / trace_id / requirements → 条件延续", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "23:30",
          order: "eat_then_watch",
        }),
      },
      { content: "先这套。" },
      { content: "好的，已改成九点后。" },
    ]);
    const app = buildAssistant();
    const first = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: browserFirstChatPayload(
        "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 11 点前开场",
      ),
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json() as {
      conversation_id: string;
      trace_id: string;
      requirements: Record<string, unknown>;
      reply: string;
    };

    const second = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "改成 9 点后开场",
        history: [
          {
            role: "user",
            content:
              "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 11 点前开场",
          },
          { role: "assistant", content: firstBody.reply },
        ],
        contact_name: "测试",
        contact_phone: "13800000001",
        conversation_id: firstBody.conversation_id,
        requirements: firstBody.requirements,
        trace_id: firstBody.trace_id,
      },
    });
    expect(second.statusCode).toBe(200);
    const secondBody = second.json() as {
      requirements: { budget_yuan: number; no_spicy: boolean; party_size: number };
      conversation_id: string;
    };
    expect(secondBody.conversation_id).toBe(firstBody.conversation_id);
    expect(secondBody.requirements.budget_yuan).toBe(400);
    expect(secondBody.requirements.no_spicy).toBe(true);
    expect(secondBody.requirements.party_size).toBe(2);
    await app.close();
  });

  it("/api/assistant/plans 允许浏览器发 trace_id:null", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "23:00",
          order: "eat_then_watch",
        }),
      },
      { content: "可以。" },
    ]);
    const app = buildAssistant();
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: browserFirstChatPayload(
        "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 11 点前开场",
      ),
    });
    expect(chat.statusCode).toBe(200);
    const chatBody = chat.json() as {
      options: Array<Record<string, unknown>>;
      requirements: Record<string, unknown>;
    };
    expect(chatBody.options.length).toBeGreaterThan(0);

    const book = await app.inject({
      method: "POST",
      url: "/api/assistant/plans",
      payload: {
        option: chatBody.options[0],
        requirements: chatBody.requirements,
        options: chatBody.options,
        selected_index: 0,
        contact_name: "测试",
        contact_phone: "13800000001",
        trace_id: null,
      },
    });
    // 不应因 trace_id:null 在校验阶段 400
    expect(book.statusCode).not.toBe(400);
    expect(book.json()).not.toEqual({ error: "invalid_request" });
    await app.close();
  });
});

/**
 * C32b：一家店一次拆最多 3 个子问题，按条回答；仍只问店家 1 次。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import {
  ASK_SHOP_MAX_SUBQUESTIONS,
  MISSING_SHOP_ANSWER,
  TOO_MANY_SUBQUESTIONS_HINT,
  answerSubQuestions,
  splitShopQuestions,
} from "../src/mall-named-ask";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c32b";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";
const SEND = `/api/agents/${MALL_AGENT_ID}/message:send`;

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  messageRateLimiter: createRateLimiter({ limit: 5000 }),
  messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c32b-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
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

describe("C32b：一次多问", () => {
  it("拆句最多 3 条，多的截断", () => {
    expect(ASK_SHOP_MAX_SUBQUESTIONS).toBe(3);
    const three = splitShopQuestions("有没有 18k 项链、价格区间、能刻字吗");
    expect(three.questions).toEqual(["有没有 18k 项链", "价格区间", "能刻字吗"]);
    expect(three.truncated).toBe(false);
    const four = splitShopQuestions("有没有 18k 项链、价格区间、能刻字吗、还有营业到几点");
    expect(four.questions).toHaveLength(3);
    expect(four.truncated).toBe(true);
  });

  it("店家原文对不上就写店家没提到，不编", () => {
    const items = answerSubQuestions(
      ["有没有 18k 项链", "价格区间", "能刻字吗"],
      "「示例首饰」在 1 楼。精致首饰小店。营业时间 每天 10:00-21:00。",
    );
    expect(items).toHaveLength(3);
    expect(items.every((item) => item.answer === MISSING_SHOP_ANSWER || item.answer.includes("首饰"))).toBe(
      true,
    );
    expect(items[1]?.answer).toBe(MISSING_SHOP_ANSWER);
    expect(items[2]?.answer).toBe(MISSING_SHOP_ANSWER);
  });

  it("问刻字，店家只说营业时间 → 店家没提到", () => {
    const items = answerSubQuestions(
      ["能刻字吗"],
      "营业时间 每天 10:00-21:00（现在营业中）。",
    );
    expect(items).toEqual([{ question: "能刻字吗", answer: MISSING_SHOP_ANSWER }]);
  });

  it("店家回复含 javascript: 和 localhost 链接会被清掉", () => {
    const items = answerSubQuestions(
      ["简介是什么"],
      "简介：去 javascript:alert(1) 或 http://localhost:4000/api/agents/c4000000-0000-4000-8000-000000000002/card 看看。精致首饰小店。",
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.answer).not.toMatch(/javascript:/i);
    expect(items[0]?.answer).not.toMatch(/localhost/i);
    expect(items[0]?.answer).not.toMatch(/\/api\/agents\//);
    expect(items[0]?.answer).not.toBe(MISSING_SHOP_ANSWER);
  });

  it("有没有 18k 项链、价格区间、能刻字吗 → 3 条对应答案，只问店家 1 次", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text: "问问首饰店有没有 18k 项链、价格区间、能刻字吗" }],
          contextId: "c32b-ctx-three-01",
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      message: {
        parts: Array<{
          text?: string;
          data?: {
            shop_qa?: Array<{ question: string; answer: string }>;
            asked_shops?: Array<{ name: string }>;
          };
        }>;
      };
    };
    const text = body.message.parts[0]?.text ?? "";
    const qa = body.message.parts[1]?.data?.shop_qa ?? [];
    expect(qa).toHaveLength(3);
    expect(qa[0]?.question).toMatch(/18k/);
    expect(qa[1]?.question).toMatch(/价格/);
    expect(qa[2]?.question).toMatch(/刻字/);
    expect(text).toContain("1.");
    expect(text).toContain("2.");
    expect(text).toContain("3.");
    expect(text).not.toContain("4.");
    expect(body.message.parts[1]?.data?.asked_shops).toHaveLength(1);

    const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(
      logs.filter(
        (r) =>
          r.skill === "message:send" &&
          r.agentId === JEWELRY_AGENT_ID &&
          (r.arguments as { via?: string } | undefined)?.via === "ask_shop_agent",
      ),
    ).toHaveLength(1);
  });

  it("第 4 个问题提示一次最多问 3 个", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text: "问问首饰店有没有项链、价格区间、能刻字吗、还有几点关门" }],
          contextId: "c32b-ctx-four-01",
        },
      },
    });
    const body = response.json() as {
      message: {
        parts: Array<{
          text?: string;
          data?: { shop_qa?: unknown[]; truncated_questions?: boolean };
        }>;
      };
    };
    expect(body.message.parts[1]?.data?.shop_qa).toHaveLength(3);
    expect(body.message.parts[1]?.data?.truncated_questions).toBe(true);
    expect(body.message.parts[0]?.text).toContain(TOO_MANY_SUBQUESTIONS_HINT);
  });
});

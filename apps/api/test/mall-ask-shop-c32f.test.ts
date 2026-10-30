/**
 * C32f：对比结果按店分块对齐问题，带各家差别一句，不打分不推荐下单。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { formatDifferenceSummary } from "../src/mall-named-ask";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c32f";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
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
    payload: { name: `c32f-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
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

describe("C32f：对比说清楚", () => {
  it("差别总结不打分、不替用户决定", () => {
    const summary = formatDifferenceSummary([
      {
        id: "c",
        name: "示例服装",
        answers: [{ question: "谁有小程序", answer: "给你商家的小程序入口：https://mp.weixin.qq.com/demo-clothing" }],
        external_url: "https://mp.weixin.qq.com/demo-clothing",
      },
      {
        id: "j",
        name: "示例首饰",
        answers: [{ question: "谁有小程序", answer: "店家没提到" }],
        external_url: null,
      },
    ]);
    expect(summary).toContain("各家差别");
    expect(summary).toContain("请自行比较");
    expect(summary).not.toMatch(/推荐买|排名|第一名|下单/);
  });

  it("对比服装+首饰 → compare_blocks 两块 + 一句差别；无外链不出链接", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await app.inject({
      method: "POST",
      url: SEND,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {
        message: {
          role: "ROLE_USER",
          parts: [{ text: "对比一下示例服装和示例首饰谁有小程序" }],
          contextId: "c32f-ctx-compare-01",
        },
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      message: {
        parts: Array<{
          text?: string;
          data?: {
            compare_blocks?: Array<{
              name: string;
              answers: Array<{ question: string; answer: string }>;
              external_url: string | null;
            }>;
            difference_summary?: string;
          };
        }>;
      };
    };
    const data = body.message.parts[1]?.data;
    expect(data?.compare_blocks).toHaveLength(2);
    expect(data?.compare_blocks?.map((b) => b.name).sort()).toEqual(["演示·示例服装", "演示·示例首饰"]);
    const questions = new Set(data?.compare_blocks?.[0]?.answers.map((a) => a.question) ?? []);
    for (const block of data?.compare_blocks ?? []) {
      expect(block.answers.map((a) => a.question)).toEqual([...questions]);
      if (block.external_url) {
        expect(block.external_url).toMatch(/^https?:\/\//);
      }
    }
    expect(data?.difference_summary).toContain("各家差别");
    expect(body.message.parts[0]?.text).toContain("各家差别");
    expect(JSON.stringify(body)).not.toMatch(/javascript:/i);
  });
});

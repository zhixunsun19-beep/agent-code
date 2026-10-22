/**
 * C34k：pnpm demo:chat-memory 第二轮有回顾。
 */
import { randomBytes } from "node:crypto";

import { createFakeChatModel, createFakeEmbeddingProvider } from "@agent-code/agent-core";
import { afterAll, describe, expect, it } from "vitest";

import { runDemoChatMemory } from "../src/demo-chat-memory";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { createDb } from "@agent-code/db";
import path from "node:path";
import { config } from "dotenv";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const CLOTHING_ID = "c4000000-0000-4000-8000-000000000001";
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  embedding: createFakeEmbeddingProvider(),
  adminToken: "test-admin-c34k",
  apiBaseUrl: "http://localhost:4000",
  visitorChatIpRateLimiter: createRateLimiter({ limit: 1000 }),
  externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

describe("C34k：demo:chat-memory", () => {
  it("同一 cookie 第二轮有回顾，新 cookie 没有", async () => {
    fake.script([
      {
        content: JSON.stringify({
          items: [
            { kind: "shop_visit", shop_id: CLOTHING_ID, text: "问过示例服装" },
            { kind: "last_topic", shop_id: null, text: "问服装店在几楼" },
          ],
        }),
      },
    ]);
    const result = await runDemoChatMemory({
      apiBase: "http://localhost:4000",
      visitorCookie: randomBytes(32).toString("base64url"),
      newVisitorCookie: randomBytes(32).toString("base64url"),
      log: () => undefined,
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const injected = await app.inject({
          method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
          url: url.replace("http://localhost:4000", ""),
          headers: (init?.headers as Record<string, string> | undefined) ?? {},
          payload: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(injected.body, { status: injected.statusCode });
      },
    });
    expect(result.firstReply.length).toBeGreaterThan(0);
    expect(result.returningRecap).toMatch(/上次/);
    expect(result.freshRecap).toBeNull();
  });
});

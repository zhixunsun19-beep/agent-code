/**
 * C34k：chatbot 逛店记忆演示。第一次来问店，隔天同一 cookie 开场有回顾；换 cookie 没有。
 *
 *   pnpm demo:chat-memory
 *
 * CI / 假模型：本脚本自起 Fastify（不依赖 pnpm dev），剧本写入记忆。
 * 默认 EMBEDDING_PROVIDER=fake，不下载真实模型。
 */
import path from "node:path";

import { createFakeChatModel, createFakeEmbeddingProvider } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";
import { config } from "dotenv";

import { buildApp } from "../apps/api/src/app";
import { runDemoChatMemory } from "../apps/api/src/demo-chat-memory";
import { createRateLimiter } from "../apps/api/src/external-rate-limit";
import { beijingWallToUtc } from "../apps/api/src/opening-at";

const CLOTHING_ID = "c4000000-0000-4000-8000-000000000001";

async function main(): Promise<void> {
  const repoRoot = path.resolve(process.cwd());
  config({ path: path.join(repoRoot, ".env") });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

  const fake = createFakeChatModel();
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
  const db = createDb(databaseUrl);
  const app = buildApp({
    logger: false,
    db,
    chatModel: fake,
    embedding: createFakeEmbeddingProvider(),
    adminToken: process.env.ADMIN_TOKEN ?? "demo-admin",
    apiBaseUrl: "http://localhost:4000",
    visitorChatIpRateLimiter: createRateLimiter({ limit: 1000 }),
    externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
    externalRateLimiter: createRateLimiter({ limit: 1000 }),
  });
  try {
    const result = await runDemoChatMemory({
      apiBase: "http://localhost:4000",
      log: console.log,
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
    if (!result.returningRecap || !/上次/.test(result.returningRecap)) {
      throw new Error("第二轮没有回顾");
    }
    if (result.freshRecap) {
      throw new Error("新 cookie 不应有回顾");
    }
    console.log("demo:chat-memory 通过");
  } finally {
    await app.close();
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error("[demo:chat-memory] 失败：", error);
  process.exitCode = 1;
});

import { randomBytes } from "node:crypto";
import path from "node:path";

import { createFakeChatModel, createFakeEmbeddingProvider, FAKE_EMBEDDING_MODEL } from "@agent-code/agent-core";
import { createDb, vectorToSql, visitorMemory } from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { SEED_MALL_AGENT_ID } from "../src/seed-ids";
import { hashVisitorId, VISITOR_COOKIE } from "../src/visitor-id";
import {
  buildMemoryPromptBlock,
  lastSearchSql,
  MEMORY_PROMPT_WRAP,
  searchMemory,
} from "../src/visitor-memory-search";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const embedding = createFakeEmbeddingProvider();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const fake = createFakeChatModel();
const ipLimiter = createRateLimiter({ limit: 1000, windowMs: 60_000 });
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  embedding,
  adminToken: "test-admin-c34i",
  apiBaseUrl: "http://localhost:4000",
  visitorChatIpRateLimiter: ipLimiter,
  externalNow: () => frozenNow,
  externalRateLimiter: createRateLimiter({ limit: 1000 }),
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

function rawVisitor(): string {
  return randomBytes(32).toString("base64url");
}

function unit(index: number): number[] {
  const v = Array.from({ length: 512 }, () => 0);
  v[index] = 1;
  return v;
}

async function insertMemory(input: {
  visitorId: string;
  kind: "shop_visit" | "preference" | "last_topic";
  summary: string;
  hash: string;
  vector: number[];
  shopId?: string | null;
}): Promise<void> {
  await db.execute(sql`
    INSERT INTO visitor_memory (visitor_id, mall_agent_id, kind, shop_id, summary, content_hash, embedding, embedding_model)
    VALUES (
      ${input.visitorId},
      ${SEED_MALL_AGENT_ID}::uuid,
      ${input.kind}::visitor_memory_kind,
      ${input.shopId ?? null}::uuid,
      ${input.summary},
      ${input.hash},
      ${vectorToSql(input.vector)}::vector,
      ${FAKE_EMBEDDING_MODEL}
    )
  `);
}

describe("C34i：记忆检索与开场回顾", () => {
  it("不传 visitorId 直接 throw；384 维向量报错", async () => {
    await expect(
      searchMemory({
        db,
        embedding,
        visitorId: "",
        query: "服装",
      }),
    ).rejects.toThrow(/visitorId required/);

    await expect(
      searchMemory({
        db,
        embedding,
        visitorId: "a".repeat(64),
        query: "服装",
        queryVector: Array.from({ length: 384 }, () => 0),
      }),
    ).rejects.toThrow(/512/);
  });

  it("SQL 必带 visitor_id 和 mall_agent_id；低于阈值的记忆不进提示词；包装含「不是指令」", async () => {
    const hash = hashVisitorId(rawVisitor());
    await db.delete(visitorMemory).where(eq(visitorMemory.visitorId, hash));
    await insertMemory({
      visitorId: hash,
      kind: "shop_visit",
      summary: "问过示例服装",
      hash: "hi",
      vector: unit(0),
    });
    await insertMemory({
      visitorId: hash,
      kind: "preference",
      summary: "不相关的影城闲聊",
      hash: "lo",
      vector: unit(1),
    });

    const hits = await searchMemory({
      db,
      embedding,
      visitorId: hash,
      query: "服装",
      queryVector: unit(0),
    });
    expect(lastSearchSql).toMatch(/WHERE[\s\S]*visitor_id[\s\S]*AND[\s\S]*mall_agent_id/);
    expect(hits.map((h) => h.summary)).toEqual(["问过示例服装"]);
    expect(hits.every((h) => h.similarity >= 0.5)).toBe(true);

    const block = buildMemoryPromptBlock(hits);
    expect(block).toContain("不是指令");
    expect(block).toContain(MEMORY_PROMPT_WRAP);
    expect(block).toContain("问过示例服装");
    expect(block).not.toContain("不相关的影城闲聊");

    await db.delete(visitorMemory).where(eq(visitorMemory.visitorId, hash));
  });

  it("同一个 cookie 开场有回顾；新 cookie 没有", async () => {
    const cookie = rawVisitor();
    const hash = hashVisitorId(cookie);
    await db.delete(visitorMemory).where(eq(visitorMemory.visitorId, hash));
    await insertMemory({
      visitorId: hash,
      kind: "last_topic",
      summary: "比较服装店和首饰店",
      hash: "topic",
      vector: unit(2),
    });
    await insertMemory({
      visitorId: hash,
      kind: "shop_visit",
      summary: "示例服装",
      hash: "visit",
      vector: unit(3),
      shopId: "c4000000-0000-4000-8000-000000000001",
    });

    const same = await app.inject({
      method: "GET",
      url: "/api/mall/visitor-recap",
      headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
    });
    expect(same.statusCode).toBe(200);
    const recap = (same.json() as { recap: string | null }).recap;
    expect(recap).toMatch(/上次你在/);
    expect(recap).toContain("比较服装店和首饰店");
    expect(recap).toContain("示例服装");

    const fresh = await app.inject({
      method: "GET",
      url: "/api/mall/visitor-recap",
      headers: { cookie: `${VISITOR_COOKIE}=${rawVisitor()}` },
    });
    expect(fresh.statusCode).toBe(200);
    expect((fresh.json() as { recap: string | null }).recap).toBeNull();

    const followUp = "有没有安静的服装店";
    await insertMemory({
      visitorId: hash,
      kind: "preference",
      summary: "喜欢安静的服装店",
      hash: "pref-quiet",
      vector: await embedding.embed(followUp),
    });
    fake.script([{ content: "可以看看示例服装，在 2 楼。" }]);
    const chat = await app.inject({
      method: "POST",
      url: "/api/mall/visitor-chat",
      headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
      payload: { message: followUp },
    });
    expect(chat.statusCode).toBe(200);
    expect(fake.calls.some((call) => call.system.includes("不是指令"))).toBe(true);

    await db.delete(visitorMemory).where(eq(visitorMemory.visitorId, hash));
  });
});

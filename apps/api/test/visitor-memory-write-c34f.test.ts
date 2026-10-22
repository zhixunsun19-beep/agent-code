import { randomBytes } from "node:crypto";
import path from "node:path";

import { createFakeChatModel, createFakeEmbeddingProvider } from "@agent-code/agent-core";
import { createDb, visitorMemory } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { beijingWallToUtc } from "../src/opening-at";
import { hashVisitorId } from "../src/visitor-id";
import { memoryWriteStats, writeVisitorMemory } from "../src/visitor-memory-write";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const db = createDb(databaseUrl);
const embedding = createFakeEmbeddingProvider();
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

afterAll(async () => {
  await db.$client.end();
});

function visitorHash(): string {
  return hashVisitorId(randomBytes(32).toString("base64url"));
}

describe("C34f：记忆写入", () => {
  it("脱敏后入库，不含手机号；同类重复不增行", async () => {
    const hash = visitorHash();
    const chatModel = createFakeChatModel();
    chatModel.script([
      {
        content: JSON.stringify({
          items: [
            { kind: "preference", shop_id: null, text: "带小孩" },
            { kind: "shop_visit", shop_id: CLOTHING_AGENT_ID, text: "问了服装店" },
          ],
        }),
      },
      {
        content: JSON.stringify({
          items: [
            { kind: "preference", shop_id: null, text: "带小孩" },
            { kind: "shop_visit", shop_id: CLOTHING_AGENT_ID, text: "问了服装店" },
          ],
        }),
      },
    ]);
    await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "我手机 13800138000，带娃想喝奶茶，问了服装店",
      assistantText: "服装店在 2 楼",
      now: frozenNow,
    });
    const rows = await db.select().from(visitorMemory).where(eq(visitorMemory.visitorId, hash));
    expect(rows.some((r) => r.kind === "preference" && r.summary.includes("带小孩"))).toBe(true);
    expect(rows.some((r) => r.kind === "shop_visit")).toBe(true);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain("13800138000");
    const firstCount = rows.length;
    await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "我手机 13800138000，带娃想喝奶茶，问了服装店",
      assistantText: "服装店在 2 楼",
      now: frozenNow,
    });
    const again = await db.select().from(visitorMemory).where(eq(visitorMemory.visitorId, hash));
    expect(again.length).toBe(firstCount);
    await db.delete(visitorMemory).where(eq(visitorMemory.visitorId, hash));
  });

  it("坏 JSON、health、假 shop_id、「随便看看」都不写或丢弃", async () => {
    const hash = visitorHash();
    const chatModel = createFakeChatModel();
    chatModel.script([{ content: "不是json" }]);
    const before = memoryWriteStats.jsonFailures;
    const bad = await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "hello",
      assistantText: "hi",
      now: frozenNow,
    });
    expect(bad.written).toBe(0);
    expect(memoryWriteStats.jsonFailures).toBeGreaterThan(before);

    chatModel.script([
      { content: JSON.stringify({ items: [{ kind: "health", shop_id: null, text: "感冒" }] }) },
    ]);
    await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "我感冒了",
      assistantText: "我只能帮你逛店",
      now: frozenNow,
    });

    chatModel.script([
      {
        content: JSON.stringify({
          items: [{ kind: "shop_visit", shop_id: "00000000-0000-4000-8000-000000000099", text: "假店" }],
        }),
      },
    ]);
    await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "去假店",
      assistantText: "没有这家",
      now: frozenNow,
    });

    chatModel.script([{ content: JSON.stringify({ items: [] }) }]);
    await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "随便看看",
      assistantText: "想逛点什么？",
      now: frozenNow,
    });
    const rows = await db.select().from(visitorMemory).where(eq(visitorMemory.visitorId, hash));
    expect(rows).toHaveLength(0);
  });

  it("摘要最长 200 字；超 510 token 会报警计数", async () => {
    const hash = visitorHash();
    const chatModel = createFakeChatModel();
    const long = "喜".repeat(520);
    chatModel.script([
      { content: JSON.stringify({ items: [{ kind: "preference", shop_id: null, text: long }] }) },
    ]);
    const warns = memoryWriteStats.tokenWarns;
    await writeVisitorMemory({
      db,
      chatModel,
      embedding,
      visitorHash: hash,
      apiBaseUrl: "http://localhost:4000",
      userText: "偏好",
      assistantText: "记下了",
      now: frozenNow,
    });
    const rows = await db.select().from(visitorMemory).where(eq(visitorMemory.visitorId, hash));
    expect(rows[0]?.summary.length).toBeLessThanOrEqual(200);
    expect(memoryWriteStats.tokenWarns).toBeGreaterThan(warns);
    await db.delete(visitorMemory).where(eq(visitorMemory.visitorId, hash));
  });
});

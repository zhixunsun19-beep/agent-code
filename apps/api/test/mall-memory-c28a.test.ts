/**
 * C28a：商场会话内多轮记忆。
 * 指代解析（那家 / 第二家 / 再…的）、新开对话清空、不存敏感串、不跨会话、服装追问不跳回餐厅。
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
  MALL_MEMORY_MAX_TURNS,
  createMallSessionStore,
  defaultMallSessionStore,
  extractPreferenceTags,
  isValidSessionId,
  parseFloorRange,
  parseHallHint,
  parseReference,
  wantsNewConversation,
} from "../src/mall-memory";
import { DEFAULT_ACTIVE_MALL_ID } from "../src/active-mall";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c28a";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const JEWELRY_AGENT_ID = "c4000000-0000-4000-8000-000000000002";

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
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient() {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c28a-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: ["ask"] },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

type AskBody = {
  reply: string;
  merchants: Array<{ id: string; name: string; type: string; floor: number | null }>;
  followups: string[];
  session_id?: string;
  needs_clarification?: boolean;
  resolved_merchant?: { id: string; name: string };
};

async function ask(token: string, question: string, sessionId?: string): Promise<AskBody> {
  fake.script([]);
  const response = await app.inject({
    method: "POST",
    url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
    headers: { authorization: `Bearer ${token}` },
    payload: { question, ...(sessionId ? { session_id: sessionId } : {}) },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as AskBody;
}

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C28a：解析函数", () => {
  it("指代：那家 / 第二家 / 再…的 / 这家商场不算", () => {
    expect(parseReference("那家在几楼").kind).toBe("that");
    expect(parseReference("第二家呢")).toEqual({ kind: "ordinal", index: 2 });
    expect(parseReference("第 3 家几点关门")).toEqual({ kind: "ordinal", index: 3 });
    expect(parseReference("再便宜点的呢").kind).toBe("again");
    expect(parseReference("有没有安静的服装店").kind).toBe("none");
  });

  it("楼层范围：3楼 / 二到三楼 / 2-4层", () => {
    expect(parseFloorRange("3楼有什么")).toEqual({ min: 3, max: 3 });
    expect(parseFloorRange("二到三楼的店")).toEqual({ min: 2, max: 3 });
    expect(parseFloorRange("2-4层")).toEqual({ min: 2, max: 4 });
    expect(parseFloorRange("安静的店")).toBeNull();
    expect(parseHallHint("X馆 LG 有什么")).toEqual({ hall: "X馆", level: "LG", unverifiedOnly: false });
    expect(parseHallHint("新馆 LG 有什么")).toEqual({ hall: "新馆", level: "LG", unverifiedOnly: false });
    expect(parseHallHint("B2馆 LG 有什么")).toEqual({ hall: "B2馆", level: "LG", unverifiedOnly: false });
    expect(parseHallHint("楼层未核的店有哪些")).toEqual({ hall: null, level: null, unverifiedOnly: true });
    expect(parseHallHint("有哪些咖啡")).toBeNull();
  });

  it("偏好标签只收词表里的词；新开对话口令", () => {
    expect(extractPreferenceTags("要安静的，电话13800138000", ["服装"])).toEqual(["安静"]);
    expect(wantsNewConversation("我们重新开始吧")).toBe(true);
    expect(wantsNewConversation("那家在几楼")).toBe(false);
    expect(isValidSessionId("abcd1234")).toBe(true);
    expect(isValidSessionId("short")).toBe(false);
    expect(isValidSessionId("bad id with space")).toBe(false);
  });

  it("存储：最多 6 轮、超时清掉、清空、按凭证分桶", () => {
    let t = 1000;
    const store = createMallSessionStore({ now: () => t, ttlMs: 100 });
    const turn = (n: number) => ({ merchantIds: [`m${n}`], tags: [], category: null, floorRange: null });
    for (let i = 0; i < 10; i += 1) {
      store.record("c1", "session-aaaa", turn(i));
    }
    const session = store.get("c1", "session-aaaa");
    expect(session?.turns.length).toBe(MALL_MEMORY_MAX_TURNS);
    expect(session?.turns[0]?.merchantIds).toEqual(["m4"]);
    expect(store.get("c2", "session-aaaa")).toBeNull();
    store.clear("c1", "session-aaaa");
    expect(store.get("c1", "session-aaaa")).toBeNull();
    store.record("c1", "session-bbbb", turn(1));
    t += 101;
    expect(store.get("c1", "session-bbbb")).toBeNull();
  });
});

describe("C28a：三句连问", () => {
  it("安静点的服装店 → 那家在几楼（答对楼层）→ 再便宜点的呢（不跳餐厅）", async () => {
    const client = await createClient();
    const sid = "c28a-chain-0001";
    const first = await ask(client.token, "安静点的服装店", sid);
    expect(first.session_id).toBe(sid);
    expect(first.merchants.map((m) => m.id)).toEqual([CLOTHING_AGENT_ID]);

    const second = await ask(client.token, "那家在几楼", sid);
    expect(second.resolved_merchant?.id).toBe(CLOTHING_AGENT_ID);
    expect(second.reply).toContain("示例服装");
    expect(second.reply).toContain("2 楼");
    expect(second.needs_clarification).toBeUndefined();

    const third = await ask(client.token, "再便宜点的呢", sid);
    expect(third.merchants.length).toBeGreaterThan(0);
    expect(third.merchants.every((m) => m.type === "generic")).toBe(true);
    expect(third.followups.join("")).not.toMatch(/餐厅|订位|川味|日料/);
  });

  it("第二家：按上一轮展示顺序取；超出范围 → 反问", async () => {
    const client = await createClient();
    const sid = "c28a-ordinal-01";
    const first = await ask(client.token, "有什么安静的店", sid);
    expect(first.merchants.length).toBeGreaterThanOrEqual(2);
    const second = await ask(client.token, "第二家在几楼", sid);
    expect(second.resolved_merchant?.id).toBe(first.merchants[1]?.id);
    const far = await ask(client.token, "第九家在几楼", sid);
    expect(far.needs_clarification).toBe(true);
    expect(far.reply).toBe("你说的是哪家？");
  });

  it("按名字问也能连着追：问影城在几楼 → 那家几点关门", async () => {
    const client = await createClient();
    const sid = "c28a-named-0001";
    const a = await ask(client.token, "影城在几楼", sid);
    expect(a.reply).toContain("6 楼");
    const b = await ask(client.token, "那家几点关门", sid);
    expect(b.resolved_merchant?.name).toContain("影城");
    expect(b.reply).toMatch(/营业时间/);
  });

  it("追问首饰不跳回餐厅：礼物 → 再来一家的呢", async () => {
    const client = await createClient();
    const sid = "c28a-jewelry-01";
    const a = await ask(client.token, "想买点首饰当礼物", sid);
    expect(a.merchants.map((m) => m.id)).toContain(JEWELRY_AGENT_ID);
    const b = await ask(client.token, "再安静点的呢", sid);
    expect(b.merchants.every((m) => m.type !== "restaurant")).toBe(true);
    expect(b.followups.join("")).not.toMatch(/餐厅|订位/);
  });

  it("楼层范围会被记住并沿用", async () => {
    const client = await createClient();
    const sid = "c28a-floors-001";
    const a = await ask(client.token, "2楼有什么店", sid);
    expect(a.merchants.every((m) => m.floor === 2)).toBe(true);
    expect(a.merchants.map((m) => m.id)).toContain(CLOTHING_AGENT_ID);
    const snap = defaultMallSessionStore.snapshot(client.id, sid, DEFAULT_ACTIVE_MALL_ID);
    expect(snap?.turns.at(-1)?.floorRange).toEqual({ min: 2, max: 2 });
  });
});

describe("C28a：清空与边界", () => {
  it("新开对话（换会话标识）后问「那家」→ 反问，不瞎猜", async () => {
    const client = await createClient();
    await ask(client.token, "安静点的服装店", "c28a-old-session");
    const fresh = await ask(client.token, "那家在几楼", "c28a-new-session");
    expect(fresh.needs_clarification).toBe(true);
    expect(fresh.reply).toBe("你说的是哪家？");
    expect(fresh.merchants).toEqual([]);
    // 一轮只问一个问题
    expect((fresh.reply.match(/[？?]/g) ?? []).length).toBe(1);
  });

  it("说「新开对话」→ 清空；再问那家 → 反问", async () => {
    const client = await createClient();
    const sid = "c28a-reset-0001";
    await ask(client.token, "安静点的服装店", sid);
    const reset = await ask(client.token, "我们重新开始吧", sid);
    expect(reset.reply).toContain("新开对话");
    const after = await ask(client.token, "那家在几楼", sid);
    expect(after.needs_clarification).toBe(true);
  });

  it("没带会话标识 → 无状态：那家直接反问", async () => {
    const client = await createClient();
    await ask(client.token, "安静点的服装店");
    const b = await ask(client.token, "那家在几楼");
    expect(b.needs_clarification).toBe(true);
    expect(b.session_id).toBeUndefined();
  });

  it("记忆里不存手机号 / 身份证 / 银行卡（根本不记用户原话）", async () => {
    const client = await createClient();
    const sid = "c28a-secret-001";
    await ask(
      client.token,
      "我手机13800138000 身份证110101199003071234 卡6222020200112233445 想找安静的服装店",
      sid,
    );
    const snap = defaultMallSessionStore.snapshot(client.id, sid, DEFAULT_ACTIVE_MALL_ID);
    expect(snap).not.toBeNull();
    // 店 id（uuid）与时间戳里本来就有数字；敏感串只可能混进标签 / 品类，所以逐项看
    const turn = snap!.turns[0]!;
    const textual = JSON.stringify({ tags: turn.tags, category: turn.category });
    expect(textual).not.toMatch(/\d/);
    const dump = JSON.stringify(snap);
    expect(dump).not.toContain("13800138000");
    expect(dump).not.toContain("110101199003071234");
    expect(dump).not.toContain("6222020200112233445");
    expect(dump).not.toContain("身份证");
    // 只有结构化内容
    expect(Object.keys(snap!.turns[0]!).sort()).toEqual(["category", "floorRange", "merchantIds", "tags"]);
  });

  it("不合规的会话标识 → 400（schema 拦）", async () => {
    const client = await createClient();
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { question: "你好", session_id: "x y;drop" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("按名字问不存在的店 → 明确说没有，且不返回店", async () => {
    const client = await createClient();
    const body = await ask(client.token, "火星烤鱼在几楼");
    expect(body.reply).toContain("火星烤鱼");
    expect(body.reply).toMatch(/没有查到/);
    expect(body.merchants).toEqual([]);
  });
});

describe("C29c：经 message:send 的多轮指代与清空", () => {
  it("服装场景追问不跳餐厅；换 session_id 等于新开对话", async () => {
    const cred = await createClient();
    const personal = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
      messageRateLimiter: createRateLimiter({ limit: 5000 }),
      messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
      externalNow: () => frozenNow,
      personalClientToken: cred.token,
    });
    try {
      const sid = "c29c-cloth-01";
      const first = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "安静点的服装店", session_id: sid },
      });
      expect(first.statusCode).toBe(200);
      const firstBody = first.json() as {
        via?: string;
        session_id?: string;
        merchants: Array<{ id: string; type: string }>;
        contextId?: string;
      };
      expect(firstBody.via).toBe("message:send");
      expect(firstBody.session_id).toBe(sid);
      expect(firstBody.contextId).toContain(sid);
      expect(firstBody.merchants.map((m) => m.id)).toEqual([CLOTHING_AGENT_ID]);

      const second = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "那家在几楼", session_id: sid },
      });
      const secondBody = second.json() as {
        reply: string;
        resolved_merchant?: { id: string };
        merchants: Array<{ type: string }>;
      };
      expect(secondBody.resolved_merchant?.id).toBe(CLOTHING_AGENT_ID);
      expect(secondBody.reply).toContain("2 楼");
      expect(secondBody.merchants.every((m) => m.type !== "restaurant")).toBe(true);

      const third = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "再便宜点的呢", session_id: sid },
      });
      const thirdBody = third.json() as { merchants: Array<{ type: string }>; followups: string[] };
      expect(thirdBody.merchants.every((m) => m.type === "generic")).toBe(true);
      expect(thirdBody.followups.join("")).not.toMatch(/餐厅|订位|川味|日料/);

      const fresh = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "那家在几楼", session_id: "c29c-cloth-02" },
      });
      expect((fresh.json() as { needs_clarification?: boolean }).needs_clarification).toBe(true);
    } finally {
      await personal.close();
    }
  });
});

describe("C28a：personal 3002 入口也带会话", () => {
  it("/api/personal/mall-ask 带 session_id 连问：那家在几楼", async () => {
    const cred = await createClient();
    const personal = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
      externalNow: () => frozenNow,
      personalClientToken: cred.token,
    });
    try {
      const sid = "c28a-personal-01";
      const first = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "安静点的服装店", session_id: sid },
      });
      expect(first.statusCode).toBe(200);
      expect((first.json() as { session_id?: string }).session_id).toBe(sid);
      const second = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "那家在几楼", session_id: sid },
      });
      const body = second.json() as { reply: string; resolved_merchant?: { id: string } };
      expect(body.reply).toContain("2 楼");
      expect(body.resolved_merchant?.id).toBe(CLOTHING_AGENT_ID);
      const fresh = await personal.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "那家在几楼", session_id: "c28a-personal-02" },
      });
      expect((fresh.json() as { needs_clarification?: boolean }).needs_clarification).toBe(true);
    } finally {
      await personal.close();
    }
  });
});

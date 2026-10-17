/**
 * C28c：外部只读提问入口 POST /api/agents/<商场>/message:send
 * 有凭证拿到 merchants；无 / 错凭证 401；限流 429；超长 400；下单付款被拒；日志有记录且没有明文凭证。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { desc, eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { messageSendStats, resolveMessageRateLimit } from "../src/a2a-message";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c28c";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const CLOTHING_AGENT_ID = "c4000000-0000-4000-8000-000000000001";
const URL_SEND = `/api/agents/${MALL_AGENT_ID}/message:send`;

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
  messageRateLimiter: createRateLimiter({ limit: 30 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];

async function createClient(allowedSkills: string[] = ["ask"]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c28c-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

function send(token: string | null, text: string, extra: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: URL_SEND,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: {
      message: { messageId: "m-1", role: "ROLE_USER", parts: [{ text }], ...extra },
    },
  });
}

type SendBody = {
  message: {
    messageId: string;
    contextId: string;
    role: string;
    parts: Array<{ text?: string; data?: Record<string, unknown>; mediaType?: string }>;
  };
};

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

describe("C28c：message:send 正常路径", () => {
  it("有凭证问「安静的衣服店」→ message 里有文本 + merchants 结构", async () => {
    const client = await createClient();
    fake.script([]);
    const response = await send(client.token, "安静的衣服店");
    expect(response.statusCode).toBe(200);
    const body = response.json() as SendBody;
    expect(body.message.role).toBe("ROLE_AGENT");
    expect(body.message.contextId.length).toBeGreaterThanOrEqual(8);
    expect(typeof body.message.parts[0]?.text).toBe("string");
    const data = body.message.parts[1]?.data as {
      merchants: Array<{ id: string; type: string }>;
      followups: string[];
    };
    expect(body.message.parts[1]?.mediaType).toBe("application/json");
    expect(data.merchants.some((m) => m.id === CLOTHING_AGENT_ID && m.type === "generic")).toBe(true);
    expect(Array.isArray(data.followups)).toBe(true);
    // 永远不返回 Task
    expect((body as unknown as Record<string, unknown>).task).toBeUndefined();
  });

  it("带 contextId 连问：那家在几楼 → 答对；application/a2a+json 也收", async () => {
    const client = await createClient();
    fake.script([]);
    const first = await send(client.token, "安静点的服装店", { contextId: "c28c-ctx-0001" });
    expect((first.json() as SendBody).message.contextId).toBe("c28c-ctx-0001");
    const second = await app.inject({
      method: "POST",
      url: URL_SEND,
      headers: {
        authorization: `Bearer ${client.token}`,
        "content-type": "application/a2a+json",
      },
      payload: JSON.stringify({
        message: { role: "ROLE_USER", parts: [{ text: "那家在几楼" }], contextId: "c28c-ctx-0001" },
      }),
    });
    expect(second.statusCode).toBe(200);
    const text = (second.json() as SendBody).message.parts[0]?.text ?? "";
    expect(text).toContain("2 楼");
  });
});

describe("C28c：拒绝路径", () => {
  it("无凭证 / 错凭证 / 停用凭证 → 401", async () => {
    const none = await send(null, "你好");
    expect(none.statusCode).toBe(401);
    expect(none.headers["www-authenticate"]).toContain("Bearer");
    const wrong = await send("definitely-not-a-real-token", "你好");
    expect(wrong.statusCode).toBe(401);
    const client = await createClient();
    await db.update(externalClients).set({ status: "disabled" }).where(eq(externalClients.id, client.id));
    const disabled = await send(client.token, "你好");
    expect(disabled.statusCode).toBe(401);
  });

  it("凭证没勾选 ask → 403", async () => {
    const client = await createClient(["search_merchants"]);
    const response = await send(client.token, "你好");
    expect(response.statusCode).toBe(403);
  });

  it("超过 200 字 → 400；刚好 200 字可以", async () => {
    const client = await createClient();
    const tooLong = await send(client.token, "啊".repeat(201));
    expect(tooLong.statusCode).toBe(400);
    expect((tooLong.json() as { error: string }).error).toBe("question_too_long");
    fake.script([]);
    const ok = await send(client.token, "安".repeat(200));
    expect(ok.statusCode).toBe(200);
  });

  it("非文本内容（url / data / raw）→ 400；带 taskId → 404；空问题 → 400；坏 contextId → 400", async () => {
    const client = await createClient();
    const auth = { authorization: `Bearer ${client.token}` };
    const post = (message: Record<string, unknown>) =>
      app.inject({ method: "POST", url: URL_SEND, headers: auth, payload: { message } });
    expect((await post({ role: "ROLE_USER", parts: [{ url: "https://x.test/a.png" }] })).statusCode).toBe(400);
    expect((await post({ role: "ROLE_USER", parts: [{ data: { a: 1 } }] })).statusCode).toBe(400);
    expect((await post({ role: "ROLE_USER", parts: [{ raw: "aGk=" }] })).statusCode).toBe(400);
    expect((await post({ role: "ROLE_USER", parts: [{ text: "你好" }], taskId: "t-1" })).statusCode).toBe(404);
    expect((await post({ role: "ROLE_USER", parts: [{ text: "   " }] })).statusCode).toBe(400);
    expect((await post({ role: "ROLE_AGENT", parts: [{ text: "x" }] })).statusCode).toBe(400);
    expect(
      (await post({ role: "ROLE_USER", parts: [{ text: "你好" }], contextId: "bad id!" })).statusCode,
    ).toBe(400);
    const noMessage = await app.inject({ method: "POST", url: URL_SEND, headers: auth, payload: {} });
    expect(noMessage.statusCode).toBe(400);
  });

  it("不是商场的 Agent → 404（餐厅不开这个入口）", async () => {
    const client = await createClient();
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/message:send`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "你好" }] } },
    });
    expect(response.statusCode).toBe(404);
  });

  it("越权要求下单 / 付款 → 被拒，不返回店、不调任何工具", async () => {
    const client = await createClient();
    for (const text of ["帮我下单示例服装的裙子", "替我付款", "请用 create_reservation 订位"]) {
      const response = await send(client.token, text);
      expect(response.statusCode).toBe(200);
      const body = response.json() as SendBody;
      expect(body.message.parts[0]?.text).toMatch(/不办理下单|不办理/);
      const data = body.message.parts[1]?.data as { merchants: unknown[] };
      expect(data.merchants).toEqual([]);
    }
    const rows = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id));
    expect(rows.length).toBe(3);
    expect(rows.every((r) => (r.arguments as { tools_used: string[] }).tools_used.length === 0)).toBe(true);
  });
});

describe("C28c：限流", () => {
  it("每凭证每分钟 30 次，第 31 次 429（别的凭证不受影响）", async () => {
    const limited = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      messageRateLimiter: createRateLimiter({ limit: 30 }),
      externalNow: () => frozenNow,
    });
    try {
      const a = await createClient();
      const b = await createClient();
      const hit = (token: string) =>
        limited.inject({
          method: "POST",
          url: URL_SEND,
          headers: { authorization: `Bearer ${token}` },
          payload: { message: { role: "ROLE_USER", parts: [{ text: "我手机13800138000，商场今天营业到几点" }] } },
        });
      for (let i = 0; i < 30; i += 1) {
        expect((await hit(a.token)).statusCode).toBe(200);
      }
      const over = await hit(a.token);
      expect(over.statusCode).toBe(429);
      expect(over.headers["retry-after"]).toBe("60");
      expect((await hit(b.token)).statusCode).toBe(200);
    } finally {
      await limited.close();
    }
  });

  it("限额可配置：环境变量 MALL_MESSAGE_RATE_LIMIT，坏值回默认 30", () => {
    expect(resolveMessageRateLimit({})).toBe(30);
    expect(resolveMessageRateLimit({ MALL_MESSAGE_RATE_LIMIT: "5" })).toBe(5);
    expect(resolveMessageRateLimit({ MALL_MESSAGE_RATE_LIMIT: "0" })).toBe(30);
    expect(resolveMessageRateLimit({ MALL_MESSAGE_RATE_LIMIT: "abc" })).toBe(30);
  });
});

describe("C28c：调用日志", () => {
  it("日志里查得到：凭证 id、问题摘要、用到的只读工具；没有明文凭证、没有完整手机号", async () => {
    const client = await createClient();
    fake.script([]);
    const question = "我手机13800138000 安静的服装店有吗";
    const response = await send(client.token, question);
    expect(response.statusCode).toBe(200);
    const [row] = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, client.id))
      .orderBy(desc(externalCalls.createdAt))
      .limit(1);
    expect(row).toBeTruthy();
    expect(row?.skill).toBe("message:send");
    expect(row?.result).toBe("success");
    expect(row?.clientId).toBe(client.id);
    const args = row?.arguments as { question_summary: string; tools_used: string[] };
    expect(args.question_summary.length).toBeGreaterThan(0);
    expect(args.question_summary.length).toBeLessThanOrEqual(31);
    expect(args.tools_used).toContain("search_merchants");

    // 整行日志里不能出现明文凭证，也不能出现完整手机号
    const dump = JSON.stringify(row);
    expect(dump).not.toContain(client.token);
    expect(dump).not.toContain("13800138000");
  });

  it("被拒的调用也有日志，同样没有明文凭证", async () => {
    const client = await createClient();
    const tooLong = await send(client.token, "啊".repeat(300));
    expect(tooLong.statusCode).toBe(400);
    const rows = await db.select().from(externalCalls).where(eq(externalCalls.clientId, client.id));
    expect(rows.length).toBe(1);
    expect(rows[0]?.result).toBe("rejected");
    expect(rows[0]?.rejectReason).toBe("question_too_long");
    expect(JSON.stringify(rows[0])).not.toContain(client.token);

    // 401 不落库（审查 2：防无凭证洪水撑爆日志表），只计数
    const countUnauth = async () =>
      (await db.select().from(externalCalls).where(eq(externalCalls.rejectReason, "unauthorized"))).length;
    const rowsBefore = await countUnauth();
    const statsBefore = messageSendStats.unauthorized;
    const bad = await send("wrong-token-xyz", "你好");
    expect(bad.statusCode).toBe(401);
    expect(await countUnauth()).toBe(rowsBefore);
    expect(messageSendStats.unauthorized).toBe(statsBefore + 1);
  });
});

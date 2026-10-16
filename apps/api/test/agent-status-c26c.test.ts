/**
 * C26c：店铺 Agent 头像状态（批量、公开、限速、只返回状态词）。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, externalCalls, externalClients, restaurants } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import {
  SPEAKING_WINDOW_MS,
  THINKING_MAX_MS,
  createAgentActivityTracker,
} from "../src/agent-activity";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c26c";
const SUSHI_AGENT = "c0000000-0000-4000-8000-000000000098";
const SUSHI_RESTAURANT = "a0000000-0000-4000-8000-000000000003";
const CINEMA_AGENT = "c1000000-0000-4000-8000-000000000099";
const MALL_AGENT = "c2000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
let clock = 0;
const activity = createAgentActivityTracker({ now: () => clock });
let rlClock = 0;
const frozen = beijingWallToUtc("2026-10-08", "14:00");
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 2000 }),
  externalNow: () => frozen,
  agentActivity: activity,
  agentStatusRateLimiter: createRateLimiter({ limit: 5, windowMs: 60_000, now: () => rlClock }),
});

const createdClients: string[] = [];

afterAll(async () => {
  await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, SUSHI_RESTAURANT));
  await db.update(agents).set({ status: "active" }).where(eq(agents.id, SUSHI_AGENT));
  for (const id of createdClients) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

function status(ids: string) {
  rlClock += 120_000; // 每次换一个窗口，除非专门测限速
  return app.inject({ method: "GET", url: `/api/agents/status?ids=${ids}` });
}

type Body = { statuses: Array<{ agent_id: string; state: string }> };
const stateOf = async (id: string) => {
  const res = await status(id);
  expect(res.statusCode).toBe(200);
  return (res.json() as Body).statuses.find((s) => s.agent_id === id)?.state;
};

describe("活动记录（可注入时间）", () => {
  it("thinking → speaking(5 秒) → idle；10 秒兜底", () => {
    let t = 1_000;
    const tracker = createAgentActivityTracker({ now: () => t });
    expect(tracker.get("a")).toBe("idle");
    const end = tracker.begin("a");
    expect(tracker.get("a")).toBe("thinking");
    t += 3000;
    end();
    expect(tracker.get("a")).toBe("speaking");
    t += SPEAKING_WINDOW_MS - 1;
    expect(tracker.get("a")).toBe("speaking");
    t += 2;
    expect(tracker.get("a")).toBe("idle");

    // 并发两个：一个结束仍是 thinking
    const e1 = tracker.begin("b");
    const e2 = tracker.begin("b");
    e1();
    expect(tracker.get("b")).toBe("thinking");
    e2();
    expect(tracker.get("b")).toBe("speaking");

    // 卡死的处理：10 秒后不再 thinking
    tracker.begin("c");
    t += THINKING_MAX_MS - 1;
    expect(tracker.get("c")).toBe("thinking");
    t += 2;
    expect(tracker.get("c")).not.toBe("thinking");
    t += SPEAKING_WINDOW_MS + 1;
    expect(tracker.get("c")).toBe("idle");
  });
});

describe("GET /api/agents/status", () => {
  it("不带凭证可访问；一次返回多家；只有 agent_id 和 state 两个字段", async () => {
    const res = await status(`${SUSHI_AGENT},${CINEMA_AGENT}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as Body;
    expect(Object.keys(body)).toEqual(["statuses"]);
    expect(body.statuses.map((s) => s.agent_id).sort()).toEqual([SUSHI_AGENT, CINEMA_AGENT].sort());
    for (const s of body.statuses) {
      expect(Object.keys(s).sort()).toEqual(["agent_id", "state"]);
      expect(["idle", "thinking", "speaking", "offline"]).toContain(s.state);
    }
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("四种状态与优先级", async () => {
    clock = 1_000_000;
    // 营业时间窗口：用真实当前时间可能不在营业时段，所以只测「营业开关」+ 活动
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, SUSHI_RESTAURANT));
    const open = await stateOf(SUSHI_AGENT);
    // 冻结时钟 14:00 不作用于状态路由（它用 externalNow = 14:00，营业中）
    expect(open).toBe("idle");

    const end = activity.begin(SUSHI_AGENT);
    expect(await stateOf(SUSHI_AGENT)).toBe("thinking");
    end();
    expect(await stateOf(SUSHI_AGENT)).toBe("speaking");
    clock += SPEAKING_WINDOW_MS + 1;
    expect(await stateOf(SUSHI_AGENT)).toBe("idle");

    // offline 压过 thinking
    const end2 = activity.begin(SUSHI_AGENT);
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, SUSHI_RESTAURANT));
    expect(await stateOf(SUSHI_AGENT)).toBe("offline");
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, SUSHI_RESTAURANT));
    end2();

    // Agent 停用 → offline
    clock += SPEAKING_WINDOW_MS + 1;
    await db.update(agents).set({ status: "disabled" }).where(eq(agents.id, SUSHI_AGENT));
    expect(await stateOf(SUSHI_AGENT)).toBe("offline");
    await db.update(agents).set({ status: "active" }).where(eq(agents.id, SUSHI_AGENT));
    expect(await stateOf(SUSHI_AGENT)).toBe("idle");
  });

  it("外部调用走完后，这家店短暂 speaking（router 里记了活动）", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `c26c-${Date.now()}`, allowedSkills: ["get_restaurant_info"] },
    });
    expect(created.statusCode).toBe(201);
    const client = created.json() as { id: string; token: string };
    createdClients.push(client.id);
    clock += SPEAKING_WINDOW_MS + 1;
    const call = await app.inject({
      method: "POST",
      url: `/api/agents/${SUSHI_AGENT}/skills/get_restaurant_info`,
      headers: { authorization: `Bearer ${client.token}` },
      payload: {},
    });
    expect(call.statusCode).toBe(200);
    expect(await stateOf(SUSHI_AGENT)).toBe("speaking");
    clock += SPEAKING_WINDOW_MS + 1;
    expect(await stateOf(SUSHI_AGENT)).toBe("idle");
  });

  it("批量上限：50 个可以，51 个 400；非法 id 忽略；缺 ids 400", async () => {
    const fake = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const fifty = Array.from({ length: 50 }, (_, i) => fake(i)).join(",");
    expect((await status(fifty)).statusCode).toBe(200);
    const fiftyOne = Array.from({ length: 51 }, (_, i) => fake(i)).join(",");
    const over = await status(fiftyOne);
    expect(over.statusCode).toBe(400);
    expect((over.json() as { error: string }).error).toBe("too_many_ids");

    const mixed = await status(`not-a-uuid,${SUSHI_AGENT},../../etc,';drop table agents;--`);
    expect(mixed.statusCode).toBe(200);
    expect((mixed.json() as Body).statuses.map((s) => s.agent_id)).toEqual([SUSHI_AGENT]);

    rlClock += 120_000;
    const missing = await app.inject({ method: "GET", url: "/api/agents/status" });
    expect(missing.statusCode).toBe(400);
  });

  it("不存在 / 商场 Agent / 桌位 Agent 的 id 不返回、也不报错", async () => {
    const [table] = await db.select({ id: agents.id }).from(agents).where(eq(agents.kind, "table")).limit(1);
    const res = await status(`${MALL_AGENT},${table!.id},00000000-0000-4000-8000-0000000000ff,${SUSHI_AGENT}`);
    expect(res.statusCode).toBe(200);
    expect((res.json() as Body).statuses.map((s) => s.agent_id)).toEqual([SUSHI_AGENT]);
  });

  it("限速：超限 429，窗口过后恢复", async () => {
    rlClock = 10_000_000;
    for (let i = 0; i < 5; i++) {
      const ok = await app.inject({ method: "GET", url: `/api/agents/status?ids=${SUSHI_AGENT}` });
      expect(ok.statusCode).toBe(200);
    }
    const limited = await app.inject({ method: "GET", url: `/api/agents/status?ids=${SUSHI_AGENT}` });
    expect(limited.statusCode).toBe(429);
    rlClock += 60_001;
    const again = await app.inject({ method: "GET", url: `/api/agents/status?ids=${SUSHI_AGENT}` });
    expect(again.statusCode).toBe(200);
  });

  it("没有进聊天工具白名单", async () => {
    const fs = await import("node:fs");
    for (const file of ["src/tools.ts", "src/planner/whitelist.ts"]) {
      const text = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(text).not.toContain("agents/status");
      expect(text).not.toContain("agent-status");
    }
  });
});

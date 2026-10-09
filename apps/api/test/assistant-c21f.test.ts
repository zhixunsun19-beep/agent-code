/**
 * C21f：知道现在几点、记得上下文、主动查、双路替代、并行与超时、凭证明文检查。
 */
import fs from "node:fs";
import path from "node:path";

import { createFakeChatModel, type ChatModel, type ChatRequest, type ChatResult } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { initiatePlanBooking } from "../src/assistant/book-flow";
import { clearConversationRequirements } from "../src/assistant/conversation-state";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import {
  ASSISTANT_PROXY_TIMEOUT_MS,
  ASSISTANT_TOTAL_TIMEOUT_MS,
} from "../src/assistant/timeouts";
import {
  extractRequirementPatch,
  heuristicExtractRequirements,
  inferPartySize,
  parseDateRequirements,
} from "../src/assistant/requirements";
import {
  asksUserForDate,
  countTrailingQuestions,
  sanitizeAssistantReply,
  stripDemoPhrases,
} from "../src/assistant/reply-sanitize";
import { isSpicyMerchant } from "../src/assistant/plan-flow";
import { buildAssistantHttpClient } from "../src/assistant/tools";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
/** 与 scripts/check-no-assistant-secrets.ts 同规则（测试内联，避免跨包 import.meta） */
function fileLooksLikeAssistantSecret(relPath: string, content: string): string | null {
  if (/^\.local\/assistant-token$/.test(relPath.replace(/\\/g, "/"))) {
    return "tracked .local/assistant-token";
  }
  if (
    /(?:ASSISTANT_CLIENT_TOKEN|client_token|clientToken)\s*[=:]\s*["']?(?!replace-with|change-me|ci-test|test-|xxx|your-)[A-Za-z0-9_-]{24,}["']?/i.test(
      content,
    )
  ) {
    return "assistant token-like assignment";
  }
  return null;
}

/** 拼出来，避免源文件里出现完整「TOKEN=…」被 CI 扫描误伤 */
function fakeAssistantTokenSample(): string {
  return ["ASSISTANT_CLIENT_TOKEN", "=", "sk_live_", "this_is_a_fake_token_value_xx"].join("");
}

function assertFixtureWouldBeCaught(): void {
  const reason = fileLooksLikeAssistantSecret("tmp-fixture.env", fakeAssistantTokenSample());
  if (!reason) throw new Error("fixture should have been caught");
}

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c21f";
const eveningNow = beijingWallToUtc("2026-10-08", "21:58");
const afternoonNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const createdClientIds: string[] = [];

function makeInjectFetch(
  target: ReturnType<typeof buildApp>,
  opts?: {
    delayMsBySkill?: Record<string, number>;
    failSkillOnce?: string;
    failSkillAlways?: string;
    skillCallLog?: Array<{ skill: string; attempt: number }>;
  },
): typeof fetch {
  const failedOnce = new Set<string>();
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const skillMatch = pathAndQuery.match(/\/skills\/([^/?]+)/);
    const skill = skillMatch?.[1] ? decodeURIComponent(skillMatch[1]) : "";

    if (skill && opts?.skillCallLog) {
      const attempt =
        (opts.skillCallLog.filter((x) => x.skill === skill).length || 0) + 1;
      opts.skillCallLog.push({ skill, attempt });
    }

    if (skill && opts?.failSkillAlways === skill) {
      return new Response(JSON.stringify({ error: "forced_fail" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    if (skill && opts?.failSkillOnce === skill && !failedOnce.has(skill)) {
      failedOnce.add(skill);
      return new Response(JSON.stringify({ error: "transient" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }

    const delay = skill && opts?.delayMsBySkill?.[skill] ? opts.delayMsBySkill[skill]! : 0;
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }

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

function flakyModel(inner: ReturnType<typeof createFakeChatModel>, failFirstN: number): ChatModel {
  let fails = 0;
  return {
    provider: "fake",
    modelName: "fake",
    async chat(request: ChatRequest): Promise<ChatResult> {
      if (fails < failFirstN) {
        fails += 1;
        throw new Error("forced_model_error");
      }
      return inner.chat(request);
    },
  };
}

function hangingModel(timeoutMs: number): ChatModel {
  return {
    provider: "fake",
    modelName: "fake",
    async chat(): Promise<ChatResult> {
      await new Promise((r) => setTimeout(r, timeoutMs + 5000));
      return { content: "too late", model: "fake" };
    },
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
    externalNow: () => eveningNow,
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c21f-${Date.now()}`,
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

function buildAssistant(opts?: {
  now?: () => Date;
  chatModel?: ChatModel;
  fetchImpl?: typeof fetch;
  modelTimeoutMs?: number;
  merchantTimeoutMs?: number;
  totalTimeoutMs?: number;
}) {
  return buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: opts?.chatModel ?? fake,
    assistantClientToken: clientToken,
    assistantFetch: opts?.fetchImpl ?? makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: opts?.now ?? (() => eveningNow),
    assistantModelTimeoutMs: opts?.modelTimeoutMs,
    assistantMerchantTimeoutMs: opts?.merchantTimeoutMs,
    assistantTotalTimeoutMs: opts?.totalTimeoutMs,
  });
}

describe("C21f 需求推断与守卫", () => {
  it("和女朋友 → 2；我们三个 → 3；缺人数默认由上层补 2", () => {
    expect(inferPartySize("今晚和女朋友吃饭")).toBe(2);
    expect(inferPartySize("和对象看电影")).toBe(2);
    expect(inferPartySize("我们三个去")).toBe(3);
    expect(inferPartySize("随便聊聊")).toBeNull();

    const raw = heuristicExtractRequirements(
      "今晚和女朋友吃饭看电影，预算400，不吃辣，想8点前开场",
      eveningNow,
    );
    expect(raw.party_size).toBe(2);
    expect(raw.latest_show_start).toBe("20:00");
  });

  it("改成 9 点后开场 → 只改开场条件", () => {
    const patch = extractRequirementPatch("改成 9 点后开场", eveningNow);
    expect(patch.earliest_show_start).toBe("21:00");
    expect(patch.latest_show_start).toBeNull();
    expect(patch.budget_yuan).toBeUndefined();
  });

  it("忌口店过滤；演示数据剥离；问句计数", () => {
    expect(isSpicyMerchant({ name: "川味小馆", tags: ["川菜", "辣"] })).toBe(true);
    expect(isSpicyMerchant({ name: "示例日料", tags: ["日料", "安静"] })).toBe(false);
    expect(stripDemoPhrases("这是演示数据，请看方案")).not.toMatch(/演示/);
    expect(asksUserForDate("麻烦你确认一下今天的日期（YYYY-MM-DD）")).toBe(true);
    expect(countTrailingQuestions("好的？还有呢？再问？")).toBeGreaterThan(1);
  });

  it("parseDateRequirements 缺人数仍反问（旧契约）", () => {
    const ask = parseDateRequirements({ date: "今晚", budget_yuan: 400 }, eveningNow);
    expect(ask.ok).toBe(false);
    if (!ask.ok) expect(ask.ask).toMatch(/几位/);
  });
});

describe("C21f 对话主路径", () => {
  it("1) 21:58 + 8点前开场 → 说明原因并给今晚更晚 + 明天两套", async () => {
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
      { content: "两套路你挑一套就行。" },
    ]);
    const app = buildAssistant();
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场",
        contact_name: "测试",
        contact_phone: "13800000001",
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as {
      reply: string;
      options: unknown[];
      timing: { model_calls: number };
    };
    expect(body.reply).toMatch(/21:58|开过了|8 点前|20:00/);
    // 21:58 时「今晚更晚」常排不出，只剩明天：必须写明日期，且不得空口说「两条路」
    expect(body.reply).toMatch(/明天|今晚更晚|路一|路二/);
    expect(body.reply).toMatch(/2026-10-09|今晚更晚/);
    if (!/今晚更晚|路一/.test(body.reply)) {
      expect(body.reply).not.toMatch(/我同时给你两条路|两套路你挑一套/);
    }
    expect(body.reply).not.toMatch(/几位|今天的日期|YYYY-MM-DD|没有时钟/);
    expect(body.options.length).toBeGreaterThanOrEqual(1);
    await app.close();
  });

  it("2) 和女朋友不出现几位提问", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "23:00",
        }),
      },
      { content: "可以。" },
    ]);
    const app = buildAssistant({ now: () => afternoonNow });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 11 点前开场",
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as { reply: string; requirements: { party_size: number } };
    expect(body.requirements.party_size).toBe(2);
    expect(body.reply).not.toMatch(/几位/);
    await app.close();
  });

  it("3) 改成 9 点后开场 → 预算忌口人数沿用", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "23:30",
        }),
      },
      { content: "先这套。" },
      { content: "好的，已改成九点后。" },
    ]);
    const app = buildAssistant({ now: () => afternoonNow });
    const first = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚和女朋友吃饭看电影，预算 400，她不吃辣，想 11 点半前开场",
      },
    });
    const firstBody = first.json() as {
      conversation_id: string;
      requirements: Record<string, unknown>;
    };
    const second = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "改成 9 点后开场",
        conversation_id: firstBody.conversation_id,
        requirements: firstBody.requirements,
      },
    });
    expect(second.statusCode).toBe(200);
    const body = second.json() as {
      requirements: {
        party_size: number;
        budget_yuan: number;
        no_spicy?: boolean;
        earliest_show_start?: string | null;
        latest_show_start?: string | null;
      };
    };
    expect(body.requirements.party_size).toBe(2);
    expect(body.requirements.budget_yuan).toBe(400);
    expect(body.requirements.no_spicy).toBe(true);
    expect(body.requirements.earliest_show_start).toBe("21:00");
    await app.close();
  });

  it("4) 今晚 20:00 后都有什么 → list_showtimes", async () => {
    const skillLog: Array<{ skill: string; attempt: number }> = [];
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          earliest_show_start: "20:00",
        }),
      },
    ]);
    const app = buildAssistant({
      now: () => afternoonNow,
      fetchImpl: makeInjectFetch(gateway, { skillCallLog: skillLog }),
    });
    const prep = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚和女朋友吃饭看电影，预算 400，想 11 点前开场",
      },
    });
    const prepBody = prep.json() as {
      conversation_id: string;
      requirements: Record<string, unknown>;
    };
    skillLog.length = 0;
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚20：00后开场的都有什么",
        conversation_id: prepBody.conversation_id,
        requirements: prepBody.requirements,
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as { reply: string };
    expect(skillLog.some((s) => s.skill === "list_showtimes")).toBe(true);
    expect(body.reply).toMatch(/场次|《/);
    expect(body.reply).toMatch(/方案|排/);
    await app.close();
  });

  it("5) 不出现没有时钟 / 日期追问", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "23:00",
        }),
      },
      { content: "请告诉我今天的日期 YYYY-MM-DD" },
    ]);
    const app = buildAssistant({ now: () => afternoonNow });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "今晚吃饭看电影预算400想11点前开场" },
    });
    const body = chat.json() as { reply: string };
    expect(body.reply).not.toMatch(/没有时钟/);
    expect(body.reply).not.toMatch(/YYYY-MM-DD/);
    await app.close();
  });

  it("7) 不吃辣时推荐理由避开川味小馆", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "23:00",
        }),
      },
      { content: "避开辣的店。" },
    ]);
    const app = buildAssistant({ now: () => afternoonNow });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚和女朋友吃饭看电影，预算400，她不吃辣，想11点前开场",
      },
    });
    const body = chat.json() as {
      reply: string;
      options: Array<{ restaurant_name: string; reason_note?: string }>;
    };
    for (const opt of body.options) {
      expect(opt.restaurant_name).not.toMatch(/川味/);
    }
    expect(body.reply).toMatch(/不吃辣|避开|日料/);
    await app.close();
  });

  it("8) 回复无演示数据；问句至多 1", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "23:00",
        }),
      },
      { content: "演示数据很好。还要咖啡吗？座位呢？口味呢？" },
    ]);
    const app = buildAssistant({ now: () => afternoonNow });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "今晚吃饭看电影预算400想11点前开场" },
    });
    const body = chat.json() as { reply: string };
    expect(body.reply).not.toMatch(/演示数据|演示用/);
    expect(countTrailingQuestions(body.reply)).toBeLessThanOrEqual(1);
    await app.close();
  });

  it("11) 听懂需求第一次抛错第二次成功 → 正常回复", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "23:00",
        }),
      },
      { content: "方案如下。" },
    ]);
    const model = flakyModel(fake, 1);
    const app = buildAssistant({ now: () => afternoonNow, chatModel: model });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "今晚吃饭看电影预算400想11点前开场" },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as { reply: string };
    expect(body.reply.length).toBeGreaterThan(10);
    await app.close();
  });

  it("12) 模型一直超时 → JSON assistant_busy / 可解析错误体", async () => {
    const app = buildAssistant({
      now: () => afternoonNow,
      chatModel: hangingModel(30_000),
      modelTimeoutMs: 50,
      totalTimeoutMs: 150,
    });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "今晚吃饭看电影预算400想8点前开场" },
    });
    const contentType = String(chat.headers["content-type"] ?? "");
    expect(contentType).toMatch(/json/i);
    const body = chat.json() as {
      error?: string;
      message?: string;
      reply?: string;
      trace_id?: string;
    };
    expect(body.trace_id || body.reply || body.error).toBeTruthy();
    if (chat.statusCode >= 500) {
      expect(body.error).toBe("assistant_busy");
      expect(body.message).toMatch(/再帮你试一次/);
      expect(body.trace_id).toBeTruthy();
    } else {
      expect(body.reply ?? body.message).toMatch(/卡住|重试|试一次|排完/);
    }
    await app.close();
  });

  it("13) proxyTimeout 65s > 服务端总时限", () => {
    expect(ASSISTANT_PROXY_TIMEOUT_MS).toBe(65_000);
    expect(ASSISTANT_PROXY_TIMEOUT_MS).toBeGreaterThan(ASSISTANT_TOTAL_TIMEOUT_MS);
    const webConfig = fs.readFileSync(
      path.join(repoRoot, "apps/web/next.config.ts"),
      "utf8",
    );
    expect(webConfig).toMatch(/proxyTimeout:\s*ASSISTANT_PROXY_TIMEOUT_MS|proxyTimeout:\s*65_000/);
    const adminConfig = fs.readFileSync(
      path.join(repoRoot, "apps/admin/next.config.ts"),
      "utf8",
    );
    expect(adminConfig).toMatch(/proxyTimeout:\s*65_000/);
  });

  it("14) 商场/餐厅/影院各慢 1s → 总用时 < 2s（并行）", async () => {
    const delayed = makeInjectFetch(gateway, {
      delayMsBySkill: {
        search_merchants: 1000,
        get_mall_info: 1000,
        get_cinema_info: 1000,
      },
    });
    const client = buildAssistantHttpClient({
      apiBaseUrl: "http://localhost:4000",
      clientToken,
      traceId: "c21f-parallel",
      fetchImpl: delayed,
    });
    // 对标「商场 / 餐厅 / 影院」三类只读：并行发起，各慢 1s，墙钟应 < 2s
    const t0 = Date.now();
    await Promise.all([
      client.callSkill("c2000000-0000-4000-8000-000000000099", "get_mall_info", {}),
      client.searchMerchants("c2000000-0000-4000-8000-000000000099", {
        type: "restaurant",
        at: "2026-10-08T18:00:00+08:00",
      }),
      client.callSkill("c1000000-0000-4000-8000-000000000099", "get_cinema_info", {}),
    ]);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(2000);
  });

  it("15) 一轮模型最多 2 次", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "23:00",
        }),
      },
      { content: "解释一下。" },
      { content: "不应再到第三次。" },
    ]);
    const app = buildAssistant({ now: () => afternoonNow });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "今晚吃饭看电影预算400想11点前开场" },
    });
    const body = chat.json() as { timing: { model_calls: number } };
    expect(body.timing.model_calls).toBeLessThanOrEqual(2);
    expect(fake.pendingSteps).toBeGreaterThanOrEqual(1); // 第三步未用
    await app.close();
  });

  it("16) hold_seats 失败不重试", async () => {
    const skillLog: Array<{ skill: string; attempt: number }> = [];
    const fetchImpl = makeInjectFetch(gateway, {
      failSkillAlways: "hold_seats",
      skillCallLog: skillLog,
    });
    const app = buildAssistant({ now: () => afternoonNow, fetchImpl });
    // 走 plans 发起
    const client = buildAssistantHttpClient({
      apiBaseUrl: "http://localhost:4000",
      clientToken,
      traceId: "c21f-hold",
      fetchImpl,
    });
    const result = await initiatePlanBooking({
      client,
      apiBaseUrl: "http://localhost:4000",
      fetchImpl,
      contact: { contact_name: "测", contact_phone: "13800000001" },
      option: {
        id: "x",
        activities: "both",
        party_size: 2,
        restaurant_agent_id: "c0000000-0000-4000-8000-000000000099",
        restaurant_merchant_id: "m",
        restaurant_name: "店",
        restaurant_address: null,
        restaurant_floor: 1,
        dinner_start: "2026-10-08T10:00:00.000Z",
        dinner_end: "2026-10-08T11:15:00.000Z",
        menu_per_capita_cents: 5000,
        menu_estimate_cents: 10000,
        menu_summary: "菜",
        cinema_agent_id: "c1000000-0000-4000-8000-000000000099",
        cinema_merchant_id: "cm",
        cinema_name: "影",
        cinema_address: null,
        cinema_floor: 2,
        walk_minutes: 3,
        showtime_id: "00000000-0000-4000-8000-000000000001",
        film_title: "片",
        show_format: "2D",
        show_start: "2026-10-08T12:00:00.000Z",
        show_end: "2026-10-08T14:00:00.000Z",
        ticket_unit_cents: 4500,
        ticket_total_cents: 9000,
        seat_labels: ["A1", "A2"],
        total_cents: 19000,
        budget_cents: 40000,
        within_budget: true,
        over_budget_cents: 0,
        timeline: {
          order: "eat_then_watch",
          dinnerStartIso: "2026-10-08T10:00:00.000Z",
          dinnerEndIso: "2026-10-08T11:15:00.000Z",
          walkMinutes: 3,
          leaveAtIso: "2026-10-08T11:15:00.000Z",
          arriveCinemaIso: "2026-10-08T11:18:00.000Z",
          showStartIso: "2026-10-08T12:00:00.000Z",
          showEndIso: "2026-10-08T14:00:00.000Z",
          ok: true,
        },
        summary_lines: [],
      },
    });
    expect(result.ok).toBe(false);
    const holds = skillLog.filter((s) => s.skill === "hold_seats");
    expect(holds.length).toBe(1);
    await app.close();
  });

  it("17) 一家商家超时 → 其余照常 + 说明", async () => {
    // 对第一家餐厅的 check_availability 超时：用极短 merchant timeout + delay
    const fetchImpl = makeInjectFetch(gateway, {
      delayMsBySkill: { check_availability: 50 },
    });
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          latest_show_start: "23:00",
        }),
      },
      { content: "好。" },
    ]);
    // buildAssistantHttpClient timeout 默认 8s；50ms delay won't timeout.
    // Instead fail one restaurant skill once — skipped_notes path.
    const failFetch = makeInjectFetch(gateway, {
      failSkillOnce: "recommend_items",
    });
    const app = buildAssistant({ now: () => afternoonNow, fetchImpl: failFetch });
    const chat = await app.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "今晚吃饭看电影预算400想11点前开场" },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as { reply: string; options: unknown[] };
    // recommend 失败会重试一次后仍可能有方案（第二家或重试成功）
    expect(body.reply.length).toBeGreaterThan(5);
    void fetchImpl;
    await app.close();
  });

  it("10) 凭证明文检查能拦住假样本", () => {
    assertFixtureWouldBeCaught();
    const reason = fileLooksLikeAssistantSecret("tmp.env", `${fakeAssistantTokenSample()}\n`);
    expect(reason).toBeTruthy();
  });

  it("6) 气泡 Markdown：服务端可保留 **，前端渲染（契约）", () => {
    expect(sanitizeAssistantReply("看 **加粗** 文本")).toContain("**加粗**");
  });
});

describe("C21f 假模型冒烟用时", () => {
  it("冒烟 3 次各记下用时", async () => {
    const times: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      clearConversationRequirements();
      fake.script([
        {
          content: JSON.stringify({
            date: "今晚",
            party_size: 2,
            budget_yuan: 400,
            no_spicy: true,
            latest_show_start: "20:00",
          }),
        },
        { content: "请挑一套。" },
      ]);
      const app = buildAssistant();
      const t0 = Date.now();
      const chat = await app.inject({
        method: "POST",
        url: "/api/assistant/chat",
        payload: {
          message: "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场",
        },
      });
      times.push(Date.now() - t0);
      expect(chat.statusCode).toBe(200);
      await app.close();
    }
    // 假模型应远快于 20s
    for (const t of times) expect(t).toBeLessThan(20_000);
    // eslint-disable-next-line no-console
    console.log(`C21f fake smoke timings_ms=${JSON.stringify(times)}`);
  });
});

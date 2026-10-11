/**
 * 第二轮真人测评的阻断项：忌口硬过滤（含追问）、「今晚」= 今天晚上、2–3 套方案、
 * 「行 / 选方案 N」接上上一轮方案、聊天不替人订、刷新后对话还在。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  personalCompanions,
  personalMemories,
  personalProfile,
  plannerConversations,
  walletLedger,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { clearConversationState } from "../src/assistant/conversation-state";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import {
  formatDirectPayRefusal,
  formatRefundHelpReply,
  looksLikePlanConfirm,
  parsePlanChoice,
} from "../src/planner/confirm-flow";
import {
  scrubExcludedPayload,
  scrubExcludedText,
} from "../src/planner/dietary-exclusion";
import { dietaryViolation } from "../src/planner/plan-flow";
import { stripAgentOverreach } from "../src/planner/reply-sanitize";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22fix";
const db = createDb(databaseUrl);
const createdClientIds: string[] = [];

type ChatBody = {
  reply: string;
  conversation_id: string;
  plan_url?: string | null;
  options_replaced?: boolean;
  options: Array<{
    id: string;
    restaurant_name: string | null;
    film_title: string | null;
    dinner_start: string | null;
    show_start: string | null;
    summary_lines: string[];
  }>;
  requirements?: { no_spicy?: boolean; evening?: boolean; date: string } | null;
};

function makeInjectFetch(target: ReturnType<typeof buildApp>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const response = await target.inject({
      method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
      url: url.replace(/^https?:\/\/[^/]+/, ""),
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

async function setupPersonal(now: Date) {
  const personalModel = createFakeChatModel();
  const gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => now,
  });
  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c22fix-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const created = create.json() as { id: string; token: string };
  createdClientIds.push(created.id);
  const personal = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    personalWebBaseUrl: "http://localhost:3002",
    chatModel: personalModel,
    personalClientToken: created.token,
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => now,
  });
  const saved = await personal.inject({
    method: "PUT",
    url: "/api/personal/profile",
    payload: {
      display_name: "至洵",
      phone: null,
      onboarded: true,
      companions: [{ label: "女朋友", dietary: "不吃辣" }],
    },
  });
  expect(saved.statusCode).toBe(200);
  return { gateway, personal, clientId: created.id, model: personalModel };
}

async function chat(
  app: ReturnType<typeof buildApp>,
  payload: Record<string, unknown>,
): Promise<ChatBody> {
  const res = await app.inject({ method: "POST", url: "/api/personal/chat", payload });
  expect(res.statusCode).toBe(200);
  return res.json() as ChatBody;
}

function beijingMinutes(iso: string): number {
  const d = new Date(Date.parse(iso) + 8 * 3600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function beijingDay(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10);
}

const apps: Array<ReturnType<typeof buildApp>> = [];

afterAll(async () => {
  for (const app of apps) await app.close();
  for (const id of createdClientIds) {
    await db.delete(plannerConversations).where(eq(plannerConversations.clientId, id));
    await db.delete(assistantPlans).where(eq(assistantPlans.clientId, id));
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(personalMemories).where(eq(personalMemories.clientId, id));
    await db.delete(personalCompanions).where(eq(personalCompanions.clientId, id));
    await db.delete(personalProfile).where(eq(personalProfile.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
});

describe("忌口硬过滤", () => {
  it("菜名犯忌能被认出来", () => {
    expect(dietaryViolation({ no_spicy: true }, ["拍黄瓜", "麻婆豆腐"])).toBe("麻婆豆腐");
    expect(dietaryViolation({ no_spicy: true }, ["口水鸡"])).toBe("口水鸡");
    expect(dietaryViolation({ no_spicy: true }, ["三文鱼刺身", "味噌汤"])).toBeNull();
    expect(dietaryViolation({ no_cilantro: true }, ["香菜拌牛肉"])).toBe("香菜拌牛肉");
  });

  let ctx: Awaited<ReturnType<typeof setupPersonal>>;
  beforeAll(async () => {
    clearConversationState();
    ctx = await setupPersonal(beijingWallToUtc("2026-10-11", "00:11"));
    apps.push(ctx.gateway, ctx.personal);
  });

  it("女朋友不吃辣：首轮和追问都不出川味小馆、不出辣菜", async () => {
    const first = await chat(ctx.personal, {
      message: "今晚和女朋友吃饭看电影，预算400",
      conversation_id: "fix-diet",
    });
    expect(first.requirements?.no_spicy).toBe(true);
    expect(first.options.length).toBeGreaterThanOrEqual(1);
    for (const opt of first.options) {
      expect(opt.restaurant_name).not.toMatch(/川/);
      expect(opt.summary_lines.join("")).not.toMatch(/麻婆|口水鸡|辣子/);
    }

    // 追问里没再提女朋友，也没回传 requirements，忌口照样生效
    const follow = await chat(ctx.personal, {
      message: "换成 9 点后开场",
      conversation_id: "fix-diet",
    });
    for (const opt of follow.options) {
      expect(opt.restaurant_name).not.toMatch(/川/);
      expect(opt.summary_lines.join("")).not.toMatch(/麻婆|口水鸡/);
    }
  });

  it("换了对话编号但历史里提过女朋友：仍按她的忌口排", async () => {
    const res = await chat(ctx.personal, {
      message: "改成明天吃饭看电影",
      conversation_id: "fix-diet-fresh",
      history: [{ role: "user", content: "今晚和女朋友出去" }],
    });
    expect(res.requirements?.no_spicy).toBe(true);
    for (const opt of res.options) expect(opt.restaurant_name).not.toMatch(/川/);
  });
});

describe("「今晚」= 今天晚上，给 2–3 套不同方案", () => {
  it("凌晨说今晚：按今天 17:00 以后排，至少 2 套且各不相同，并明说按今天晚上排", async () => {
    clearConversationState();
    const ctx = await setupPersonal(beijingWallToUtc("2026-10-11", "00:11"));
    apps.push(ctx.gateway, ctx.personal);
    const res = await chat(ctx.personal, {
      message: "今晚和女朋友吃饭看电影，预算400",
      conversation_id: "fix-evening",
    });
    expect(res.requirements?.evening).toBe(true);
    expect(res.options.length).toBeGreaterThanOrEqual(2);
    expect(res.options.length).toBeLessThanOrEqual(3);
    const keys = new Set(res.options.map((o) => `${o.film_title}@${o.show_start}`));
    expect(keys.size).toBe(res.options.length);
    for (const opt of res.options) {
      expect(beijingDay(opt.dinner_start!)).toBe("2026-10-11");
      expect(beijingMinutes(opt.dinner_start!)).toBeGreaterThanOrEqual(17 * 60);
      expect(beijingMinutes(opt.show_start!)).toBeGreaterThanOrEqual(17 * 60);
    }
    expect(res.reply).toMatch(/凌晨 00:11/);
    expect(res.reply).not.toMatch(/重排吗|帮你订位|锁两张票|用代码算|摘要里/);
  });

  it("今晚已经排不出：直说「今晚来不及了」，给明天晚上 2–3 套并写清日期", async () => {
    clearConversationState();
    const ctx = await setupPersonal(beijingWallToUtc("2026-10-11", "23:30"));
    apps.push(ctx.gateway, ctx.personal);
    const res = await chat(ctx.personal, {
      message: "今晚和女朋友吃饭看电影，预算400",
      conversation_id: "fix-late",
    });
    expect(res.reply).toContain("今晚来不及了");
    expect(res.reply).toMatch(/10 月 12 日/);
    expect(res.options.length).toBeGreaterThanOrEqual(2);
    for (const opt of res.options) {
      expect(beijingDay(opt.dinner_start!)).toBe("2026-10-12");
      expect(beijingMinutes(opt.dinner_start!)).toBeGreaterThanOrEqual(17 * 60);
    }
  });

  it("模型提议代订/重排的句子会被去掉", async () => {
    const out = stripAgentOverreach(
      "这套最稳。要我现在帮你订位并锁两张票吗？要按今晚晚场重排吗？时间按摘要里的场次。",
    );
    expect(out).toBe("这套最稳。时间按场次。");
  });
});

describe("「行 / 选方案 N」接上上一轮方案，只给方案页链接", () => {
  it("认得各种表态", () => {
    expect(parsePlanChoice("行")).toEqual({ confirm: true, index: null });
    expect(parsePlanChoice("行，就选方案 1")).toEqual({ confirm: true, index: 1 });
    expect(parsePlanChoice("好的，第二套吧")).toEqual({ confirm: true, index: 2 });
    expect(parsePlanChoice("就这个")).toEqual({ confirm: true, index: null });
    expect(parsePlanChoice("选方案三")).toEqual({ confirm: true, index: 3 });
    expect(parsePlanChoice("好的谢谢")).toEqual({ confirm: false, index: null });
    expect(looksLikePlanConfirm("行，就选方案 1")).toBe(true);
    expect(looksLikePlanConfirm("今晚和女朋友吃饭看电影")).toBe(false);
  });

  let ctx: Awaited<ReturnType<typeof setupPersonal>>;
  let first: ChatBody;
  beforeAll(async () => {
    clearConversationState();
    ctx = await setupPersonal(beijingWallToUtc("2026-10-11", "10:00"));
    apps.push(ctx.gateway, ctx.personal);
    first = await chat(ctx.personal, {
      message: "今晚和女朋友吃饭看电影，预算400",
      conversation_id: "fix-confirm",
    });
  });

  it("出方案时文字只写结论，细节只在卡片里", () => {
    expect(first.options.length).toBeGreaterThanOrEqual(2);
    expect(first.reply).toMatch(/方案卡片/);
    for (const line of first.options[0]!.summary_lines) {
      expect(first.reply).not.toContain(line);
    }
  });

  it("「行」→ 选推荐那套，回一句话 + 方案页链接，不提议代订", async () => {
    const res = await chat(ctx.personal, { message: "行", conversation_id: "fix-confirm" });
    expect(res.plan_url).toMatch(/^http:\/\/localhost:3002\/plan\//);
    expect(res.reply).toContain(`](${res.plan_url})`);
    expect(res.reply).toMatch(/就定方案 1/);
    expect(res.reply).not.toMatch(/先告诉我需求|要我.*订|锁两张票/);
  });

  it("服务重启后（进程里没状态）「行，就选方案 2」照样接上，不重新出方案", async () => {
    clearConversationState();
    const res = await chat(ctx.personal, {
      message: "行，就选方案 2",
      conversation_id: "fix-confirm",
    });
    expect(res.plan_url).toBeTruthy();
    expect(res.reply).toMatch(/就定方案 2/);
    expect(res.reply.length).toBeLessThan(160);
    expect(res.reply).not.toMatch(/要我现在帮你订位|锁两张票|川味/);
    const planId = res.plan_url!.split("/").pop()!;
    const [plan] = await db.select().from(assistantPlans).where(eq(assistantPlans.id, planId));
    expect((plan!.selectedOption as { id: string }).id).toBe(first.options[1]!.id);
    expect(plan!.status).toBe("draft");
    expect(plan!.reservationId).toBeNull();
    expect(plan!.ticketOrderId).toBeNull();
    // 不塞占位手机号
    expect(plan!.note ?? "").not.toContain("00000000000");
  });

  it("说了没有的第 N 套：不瞎选", async () => {
    const res = await chat(ctx.personal, { message: "选方案 9", conversation_id: "fix-confirm" });
    expect(res.plan_url ?? null).toBeNull();
    expect(res.reply).toMatch(/只有 \d 套方案/);
  });

  it("刷新页面：对话记录和方案卡片能从服务端取回", async () => {
    const res = await ctx.personal.inject({
      method: "GET",
      url: "/api/personal/conversations/fix-confirm",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      messages: Array<{ role: string; content: string; options?: unknown[]; plan_url?: string }>;
      requirements: { no_spicy?: boolean } | null;
    };
    expect(body.messages[0]).toMatchObject({ role: "user", content: "今晚和女朋友吃饭看电影，预算400" });
    expect(body.messages[1]?.options?.length).toBe(first.options.length);
    expect(body.messages.some((m) => typeof m.plan_url === "string")).toBe(true);
    expect(body.requirements?.no_spicy).toBe(true);
  });

  it("追问「换个餐厅，有川菜吗」：沿用吃饭+看电影、2 人，仍不出辣店", async () => {
    const res = await chat(ctx.personal, {
      message: "换个别的餐厅呢，有川菜吗",
      conversation_id: "fix-confirm",
    });
    const req = res.requirements as { activities?: string; party_size?: number; no_spicy?: boolean };
    expect(req.activities).toBe("both");
    expect(req.party_size).toBe(2);
    expect(req.no_spicy).toBe(true);
    expect(res.reply).not.toMatch(/先按 2 人算/);
    for (const option of res.options) {
      expect(option.restaurant_name ?? "").not.toContain("川味");
    }
  });
});

describe("聊天里问付款 / 退票：按票的真实状态回答，并带方案页链接", () => {
  const url = "http://localhost:3002/plan/abc";
  it("退过票再问付款：不再叫人去点「付电影票」", () => {
    const text = formatDirectPayRefusal({
      planUrl: url,
      ticketStatus: "refunded",
      paymentStatus: "paid_virtual",
      refundCents: 7600,
      hasTicketOrder: true,
    });
    expect(text).not.toContain("付电影票");
    expect(text).toContain("¥76 已退回钱包");
    expect(text).toContain(`](${url})`);
  });
  it("已付过：说已付", () => {
    const text = formatDirectPayRefusal({
      planUrl: url,
      ticketStatus: "issued",
      paymentStatus: "paid_virtual",
      hasTicketOrder: true,
    });
    expect(text).toMatch(/已经用虚拟币付过了/);
  });
  it("退票问答都带链接", () => {
    for (const ticketStatus of ["issued", "refunded", "pending_confirm", null]) {
      const text = formatRefundHelpReply({
        planUrl: url,
        ticketStatus,
        hasTicketOrder: true,
        refundCents: 7600,
      });
      expect(text).toContain(`](${url})`);
    }
  });
});

describe("方案票价 = 影院实际收的价", () => {
  it("优先用影院按时段算好的普通票单价", async () => {
    const { adultUnitPriceCents } = await import("../src/planner/plan-flow.js");
    expect(adultUnitPriceCents({ price_cents: 4500, prices_by_ticket_type: { adult: 5500 } })).toBe(5500);
    expect(adultUnitPriceCents({ price_cents: 4500 })).toBe(4500);
  });
});

const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const SICHUAN_AGENT_ID = "c0000000-0000-4000-8000-000000000099";

describe("被忌口排除的店：结构化排除，模型看不到、回复里说不出", () => {
  const ex = {
    merchants: [{ agent_id: SICHUAN_AGENT_ID, merchant_id: "m-1", name: "川味小馆", dishes: ["麻婆豆腐", "水煮鱼"] }],
  };

  it("文字：含店名或菜名的句子整句删", () => {
    const out = scrubExcludedText("首推方案 1。川味小馆也能点到不辣的菜。比如水煮鱼不放辣！示例日料很稳。", ex);
    expect(out).toBe("首推方案 1。示例日料很稳。");
  });

  it("工具结果：列表里这家店整条拿掉", () => {
    const out = scrubExcludedPayload(
      { merchants: [{ id: "m-1", name: "川味小馆" }, { id: "m-2", name: "示例日料" }] },
      ex,
    );
    expect(out.merchants.map((m) => m.name)).toEqual(["示例日料"]);
  });

  let ctx: Awaited<ReturnType<typeof setupPersonal>>;
  let first: ChatBody;
  beforeAll(async () => {
    clearConversationState();
    ctx = await setupPersonal(beijingWallToUtc("2026-10-11", "10:00"));
    apps.push(ctx.gateway, ctx.personal);
    first = await chat(ctx.personal, {
      message: "今晚和女朋友吃饭看电影，预算400",
      conversation_id: "fix-exclude",
    });
  });

  it("模型查了商家列表又提到川味小馆 / 麻婆豆腐：工具结果里没有它，回复里也没有", async () => {
    ctx.model.script([
      {
        toolCalls: [
          {
            name: "search_merchants",
            arguments: { mall_agent_id: MALL_AGENT_ID, type: "restaurant" },
          },
          { name: "call_skill", arguments: { agent_id: SICHUAN_AGENT_ID, skill: "get_menu" } },
        ],
      },
      { content: "川味小馆也能点到不辣的菜，比如麻婆豆腐。示例日料也很稳，就按卡片来。" },
    ]);
    const before = ctx.model.calls.length;
    const res = await chat(ctx.personal, {
      message: "随便聊聊，商场里的川菜馆怎么样",
      conversation_id: "fix-exclude",
    });
    expect(res.reply).not.toMatch(/川味小馆|麻婆豆腐/);
    expect(res.reply).toContain("示例日料");
    const seen = JSON.stringify(ctx.model.calls.slice(before));
    expect(seen).not.toContain("川味小馆");
    expect(seen).toContain("merchant_not_available");
  });

  it("「还有别的吗」：给新的组合，不出川味小馆；新方案和上一轮不重复", async () => {
    const res = await chat(ctx.personal, { message: "还有别的吗", conversation_id: "fix-exclude" });
    expect(res.reply).not.toMatch(/川味小馆|麻婆豆腐|口水鸡/);
    const firstIds = new Set(first.options.map((o) => o.id));
    for (const o of res.options) {
      expect(firstIds.has(o.id)).toBe(false);
      expect(o.restaurant_name ?? "").not.toContain("川味");
    }
    if (res.options.length === 0) {
      expect(res.reply).toMatch(/能排的就是刚才那几套/);
    }
  });

  it("「选方案 1」只回链接，不重复发方案卡片", async () => {
    const res = await chat(ctx.personal, { message: "选方案 1", conversation_id: "fix-exclude" });
    expect(res.options).toEqual([]);
    expect(res.options_replaced).toBe(false);
    expect(res.reply).toContain("localhost:3002/plan/");
  });

  it("首轮 2–3 套里有不同的片（数据允许时）", () => {
    const films = new Set(first.options.map((o) => o.film_title));
    expect(first.options.length).toBeGreaterThanOrEqual(2);
    expect(films.size).toBeGreaterThanOrEqual(Math.min(2, first.options.length));
  });
});

describe("没写进库就不能说「记住了」", () => {
  it("模型自己说的「记住了 / 记下了」整句删掉", () => {
    const out = stripAgentOverreach("好的，记住了你不吃香菜。示例日料很稳。我会记得下次避开。");
    expect(out).toBe("示例日料很稳。");
  });
});

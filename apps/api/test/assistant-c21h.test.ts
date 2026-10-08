/**
 * C21h：店家按人数配一桌；助理只转述；说「行」出方案页；卡片不丢。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  menuItems,
  reservations,
  ticketOrders,
} from "@agent-code/db";
import { count, eq, like, or, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { clearConversationState } from "../src/assistant/conversation-state";
import {
  looksLikeMenuFollowUp,
  looksLikePlanConfirm,
  resolveSelectedOption,
} from "../src/assistant/confirm-flow";
import { classifyCategoryName, pickFullTable } from "../src/external-recommend";
import { stripMarkdownTables, sanitizeAssistantReply } from "../src/assistant/reply-sanitize";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c21h";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const createdClientIds: string[] = [];
const createdPlanIds: string[] = [];

function makeInjectFetch(
  target: ReturnType<typeof buildApp>,
  opts?: { skillCallLog?: Array<{ skill: string; method: string; body?: unknown }> },
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const skillMatch = pathAndQuery.match(/\/skills\/([^/?]+)/);
    const skill = skillMatch?.[1] ? decodeURIComponent(skillMatch[1]) : "";
    const method = (init?.method as string) ?? "GET";
    const payload = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    if (skill && opts?.skillCallLog) {
      opts.skillCallLog.push({ skill, method, body: payload });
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
      payload,
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: { "content-type": "application/json" },
    });
  };
}

let gateway: ReturnType<typeof buildApp>;
let assistantApp: ReturnType<typeof buildApp>;
let clientToken: string;
let clientId: string;
let skillCallLog: Array<{ skill: string; method: string; body?: unknown }>;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c21h-${Date.now()}`,
      allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
    },
  });
  expect(create.statusCode).toBe(201);
  const body = create.json() as { id: string; token: string };
  clientId = body.id;
  clientToken = body.token;
  createdClientIds.push(clientId);

  skillCallLog = [];
  assistantApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway, { skillCallLog }),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

beforeEach(() => {
  skillCallLog.length = 0;
  fake.script([]);
  clearConversationState();
});

afterAll(async () => {
  for (const id of createdPlanIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await assistantApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C21h 分类与表格兜底", () => {
  it("分类名关键词对应", () => {
    expect(classifyCategoryName("凉菜")).toBe("cold");
    expect(classifyCategoryName("热菜")).toBe("hot");
    expect(classifyCategoryName("汤品")).toBe("soup");
    expect(classifyCategoryName("主食")).toBe("staple");
    expect(classifyCategoryName("饮品")).toBe("drink");
    expect(classifyCategoryName("握寿司")).toBe("hot");
  });

  it("Markdown 表格被拆成短行且无 |", () => {
    const raw = "菜单如下：\n| 菜名 | 份数 |\n| --- | --- |\n| 米饭 | 10 |\n合计 100 元";
    const out = stripMarkdownTables(raw);
    expect(out).not.toContain("|");
    expect(out).toContain("菜名 份数");
    expect(out).toContain("米饭 10");
    expect(sanitizeAssistantReply(raw)).not.toContain("|");
  });

  it("关键词：行 / 菜单追问", () => {
    expect(looksLikePlanConfirm("行")).toBe(true);
    expect(looksLikePlanConfirm("ok")).toBe(true);
    expect(looksLikePlanConfirm("下单按钮呢")).toBe(true);
    expect(looksLikeMenuFollowUp("菜单是什么")).toBe(true);
    expect(looksLikeMenuFollowUp("具体点了什么")).toBe(true);
  });
});

describe("C21h 店家 recommend_items 配一桌", () => {
  async function skill(token: string, args: Record<string, unknown>) {
    return gateway.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills/recommend_items`,
      headers: { authorization: `Bearer ${token}` },
      payload: args,
    });
  }

  it("10 人预算 1000：有凉热汤、道数约 11、米饭×10、总价不超、highlights 4–6", async () => {
    const res = await skill(clientToken, {
      party_size: 10,
      budget_cents: 100000,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      total_cents: number;
      per_capita_cents: number;
      within_budget: boolean;
      dish_count: number;
      missing_categories: string[];
      highlights: unknown[];
      items: Array<{
        name: string;
        quantity: number;
        unit_price_cents: number;
        subtotal_cents: number;
        kind?: string;
        category?: string;
      }>;
    };
    expect(body.within_budget).toBe(true);
    expect(body.total_cents).toBeLessThanOrEqual(100000);
    expect(body.per_capita_cents).toBe(Math.round(body.total_cents / 10));
    expect(body.dish_count).toBeGreaterThanOrEqual(10);
    expect(body.dish_count).toBeLessThanOrEqual(12);
    const kinds = new Set(body.items.map((i) => i.kind ?? classifyCategoryName(i.category ?? "")));
    expect(kinds.has("cold")).toBe(true);
    expect(kinds.has("hot")).toBe(true);
    expect(kinds.has("soup")).toBe(true);
    const rice = body.items.find((i) => /米饭/.test(i.name));
    expect(rice?.quantity).toBe(10);
    expect(body.highlights.length).toBeGreaterThanOrEqual(4);
    expect(body.highlights.length).toBeLessThanOrEqual(6);
    expect(
      body.items.every((i) => i.subtotal_cents === i.unit_price_cents * i.quantity),
    ).toBe(true);
  });

  it("同一家 2 人与 10 人：10 人总价更高、道数更多", async () => {
    const a = await skill(clientToken, { party_size: 2, budget_cents: 100000 });
    const b = await skill(clientToken, { party_size: 10, budget_cents: 100000 });
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    const ba = a.json() as { total_cents: number; dish_count: number };
    const bb = b.json() as { total_cents: number; dish_count: number };
    expect(bb.total_cents).toBeGreaterThan(ba.total_cents);
    expect(bb.dish_count).toBeGreaterThan(ba.dish_count);
  });

  it("预算很紧：每类至少一样、within_budget=false、有差额", async () => {
    const res = await skill(clientToken, {
      party_size: 10,
      budget_cents: 8000,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      within_budget: boolean;
      budget_shortfall_cents: number;
      total_cents: number;
      items: Array<{ kind?: string; category?: string }>;
    };
    expect(body.within_budget).toBe(false);
    expect(body.budget_shortfall_cents).toBe(body.total_cents - 8000);
    expect(body.budget_shortfall_cents).toBeGreaterThan(0);
    const kinds = new Set(body.items.map((i) => i.kind));
    expect(kinds.has("cold")).toBe(true);
    expect(kinds.has("hot")).toBe(true);
    expect(kinds.has("soup")).toBe(true);
  });

  it("外部传价格字段仍被拒", async () => {
    const res = await skill(clientToken, {
      party_size: 3,
      budget_cents: 30000,
      total_cents: 1,
    });
    expect(res.statusCode).toBe(400);
  });

  it("pickFullTable 纯函数：人均 round(total/party)", () => {
    const candidates = [
      {
        id: "1",
        name: "拍黄瓜",
        priceCents: 1800,
        spicyLevel: 0,
        tags: [] as [],
        categoryId: "c",
        categoryName: "凉菜",
        kind: "cold" as const,
      },
      {
        id: "2",
        name: "宫保鸡丁",
        priceCents: 3800,
        spicyLevel: 1,
        tags: ["signature" as const],
        categoryId: "h",
        categoryName: "热菜",
        kind: "hot" as const,
      },
      {
        id: "3",
        name: "番茄蛋花汤",
        priceCents: 2200,
        spicyLevel: 0,
        tags: [] as [],
        categoryId: "s",
        categoryName: "汤品",
        kind: "soup" as const,
      },
      {
        id: "4",
        name: "米饭",
        priceCents: 300,
        spicyLevel: 0,
        tags: [] as [],
        categoryId: "st",
        categoryName: "主食",
        kind: "staple" as const,
      },
      {
        id: "5",
        name: "酸梅汤",
        priceCents: 1200,
        spicyLevel: 0,
        tags: [] as [],
        categoryId: "d",
        categoryName: "饮品",
        kind: "drink" as const,
      },
    ];
    const table = pickFullTable(candidates, 4, 50000);
    expect(table.per_capita_cents).toBe(Math.round(table.total_cents / 4));
    expect(table.items.find((i) => i.name === "米饭")?.quantity).toBe(4);
  });
});

describe("C21h 私人助理转述与方案", () => {
  it("10 人只吃饭：总价人均=店家返回；代表菜；店名互不相同", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 10,
          budget_yuan: 1000,
          activities: "eat_only",
          order: "eat_then_watch",
        }),
      },
      { content: "按人数配好了。" },
    ]);
    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message:
          "明天在商场和大学同学们团聚，预算1000元，没有忌口，10个人。就吃饭就行",
        contact_name: "阿测",
        contact_phone: "13900001111",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      reply: string;
      options: Array<{
        restaurant_name: string | null;
        menu_per_capita_cents: number;
        menu_estimate_cents: number;
        menu_highlights: Array<{ name: string }>;
        menu_items: Array<{ subtotal_cents: number }>;
        total_cents: number;
        film_title: string | null;
      }>;
      options_replaced: boolean;
    };
    expect(body.options_replaced).toBe(true);
    expect(body.options.length).toBeGreaterThan(0);
    expect(body.options.length).toBeLessThanOrEqual(2);
    const names = body.options.map((o) => o.restaurant_name);
    expect(new Set(names).size).toBe(names.length);
    for (const opt of body.options) {
      expect(opt.film_title).toBeNull();
      expect(opt.menu_estimate_cents).toBe(opt.total_cents);
      expect(opt.menu_per_capita_cents).toBe(Math.round(opt.menu_estimate_cents / 10));
      expect(opt.menu_highlights.length).toBeGreaterThanOrEqual(1);
      expect(opt.menu_highlights.length).toBeLessThanOrEqual(6);
      // 川味菜单够满，代表菜应有 4–6 道；日料菜少则有几道给几道
      if (opt.restaurant_name === "川味小馆") {
        expect(opt.menu_highlights.length).toBeGreaterThanOrEqual(4);
      }
      const sum = opt.menu_items.reduce((s, i) => s + i.subtotal_cents, 0);
      expect(sum).toBe(opt.menu_estimate_cents);
    }
    expect(body.reply).not.toContain("|");
    expect(body.reply).not.toMatch(/（演示）|\(演示\)/);
  });

  it("追问菜单：总价与第一轮相同；不再调 recommend_items", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 10,
          budget_yuan: 1000,
          activities: "eat_only",
        }),
      },
      { content: "好。" },
    ]);
    const first = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "明天10个人吃饭预算1000就吃饭就行",
        contact_name: "阿测",
        contact_phone: "13900001112",
      },
    });
    const firstBody = first.json() as {
      conversation_id: string;
      options: Array<{
        id: string;
        menu_estimate_cents: number;
        restaurant_name: string | null;
      }>;
    };
    const total1 = firstBody.options[0]!.menu_estimate_cents;
    skillCallLog.length = 0;
    const second = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "菜单是什么",
        conversation_id: firstBody.conversation_id,
        contact_name: "阿测",
        contact_phone: "13900001112",
      },
    });
    expect(second.statusCode).toBe(200);
    const secondBody = second.json() as {
      reply: string;
      options: unknown[];
      options_replaced: boolean;
    };
    expect(secondBody.options_replaced).toBe(false);
    expect(secondBody.reply).toContain(String(Math.round(total1 / 100)));
    expect(secondBody.reply).toMatch(/合计/);
    expect(skillCallLog.some((c) => c.skill === "recommend_items")).toBe(false);
  });

  it("说「行」→ 方案页链接；商家写类为 0；订位锁座不增", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 2,
          budget_yuan: 800,
          activities: "eat_only",
        }),
      },
      { content: "这套合适。" },
    ]);
    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "明天两个人就吃饭就行，预算800",
        contact_name: "确认测",
        contact_phone: "13600003333",
      },
    });
    const chatBody = chat.json() as {
      conversation_id: string;
      options: Array<{ id: string }>;
    };
    expect(chatBody.options.length).toBeGreaterThan(0);

    const [resBefore] = await db.select({ value: count() }).from(reservations);
    const [ticBefore] = await db.select({ value: count() }).from(ticketOrders);
    const [planBefore] = await db.select({ value: count() }).from(assistantPlans);

    skillCallLog.length = 0;
    const ok1 = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "行",
        conversation_id: chatBody.conversation_id,
        contact_name: "确认测",
        contact_phone: "13600003333",
      },
    });
    expect(ok1.statusCode).toBe(200);
    const okBody = ok1.json() as { reply: string; plan_url?: string };
    expect(okBody.reply).toMatch(/\/assistant\/plan\//);
    expect(okBody.plan_url).toMatch(/^http:\/\/localhost:3000\/assistant\/plan\//);
    expect(okBody.reply).not.toMatch(/合计[\s\S]{0,40}份/);
    expect(skillCallLog.some((c) => c.skill === "create_reservation_request")).toBe(false);
    expect(skillCallLog.some((c) => c.skill === "hold_seats")).toBe(false);

    const [resAfter] = await db.select({ value: count() }).from(reservations);
    const [ticAfter] = await db.select({ value: count() }).from(ticketOrders);
    expect(Number(resAfter?.value ?? 0)).toBe(Number(resBefore?.value ?? 0));
    expect(Number(ticAfter?.value ?? 0)).toBe(Number(ticBefore?.value ?? 0));

    const planId = okBody.plan_url!.split("/assistant/plan/")[1]!;
    createdPlanIds.push(planId);

    const ok2 = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "ok",
        conversation_id: chatBody.conversation_id,
        contact_name: "确认测",
        contact_phone: "13600003333",
      },
    });
    const ok2Body = ok2.json() as { reply: string; plan_url?: string };
    expect(ok2Body.plan_url).toBe(okBody.plan_url);
    const [planAfter] = await db.select({ value: count() }).from(assistantPlans);
    expect(Number(planAfter?.value ?? 0)).toBe(Number(planBefore?.value ?? 0) + 1);
  });

  it("说「方案 2」点名那套", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 10,
          budget_yuan: 1000,
          activities: "eat_only",
        }),
      },
      { content: "两套。" },
    ]);
    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "明天10人就吃饭预算1000",
        contact_name: "点名",
        contact_phone: "13600004444",
      },
    });
    const chatBody = chat.json() as {
      conversation_id: string;
      options: Array<{ id: string; restaurant_name: string | null }>;
    };
    expect(chatBody.options.length).toBeGreaterThanOrEqual(2);
    const second = chatBody.options[1]!;
    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "方案 2",
        conversation_id: chatBody.conversation_id,
        contact_name: "点名",
        contact_phone: "13600004444",
      },
    });
    const body = res.json() as { plan_url: string };
    const planId = body.plan_url.split("/assistant/plan/")[1]!;
    createdPlanIds.push(planId);
    const [plan] = await db.select().from(assistantPlans).where(eq(assistantPlans.id, planId));
    const selected = plan?.selectedOption as { id?: string; restaurant_name?: string };
    expect(selected.id).toBe(second.id);
  });

  it("还没出方案就说行 → 不生成", async () => {
    const [before] = await db.select({ value: count() }).from(assistantPlans);
    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "行",
        contact_name: "空",
        contact_phone: "13600005555",
      },
    });
    expect(res.json().reply).toMatch(/先告诉我需求/);
    expect(res.json().plan_url).toBeUndefined();
    const [after] = await db.select({ value: count() }).from(assistantPlans);
    expect(Number(after?.value ?? 0)).toBe(Number(before?.value ?? 0));
  });

  it("POST /plans 只建草稿；/book 才写商家", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 2,
          budget_yuan: 500,
          activities: "eat_only",
        }),
      },
      { content: "ok" },
    ]);
    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "明天吃饭两人预算500",
        contact_name: "草稿",
        contact_phone: "13600006666",
      },
    });
    const chatBody = chat.json() as {
      options: unknown[];
      requirements: Record<string, unknown>;
      trace_id: string;
    };
    const [resBefore] = await db.select({ value: count() }).from(reservations);
    const created = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/plans",
      payload: {
        option: chatBody.options[0],
        requirements: chatBody.requirements,
        options: chatBody.options,
        selected_index: 0,
        contact_name: "草稿",
        contact_phone: "13600006666",
        trace_id: chatBody.trace_id,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().status).toBe("draft");
    expect(created.json().reservation_confirm_url).toBeNull();
    const [resMid] = await db.select({ value: count() }).from(reservations);
    expect(Number(resMid?.value ?? 0)).toBe(Number(resBefore?.value ?? 0));
    const planId = (created.json() as { id: string }).id;
    createdPlanIds.push(planId);

    const booked = await assistantApp.inject({
      method: "POST",
      url: `/api/assistant/plans/${planId}/book`,
      payload: { contact_name: "草稿", contact_phone: "13600006666" },
    });
    expect(booked.statusCode).toBe(200);
    expect(booked.json().reservation_confirm_url).toContain("/r/");
    const [resAfter] = await db.select({ value: count() }).from(reservations);
    expect(Number(resAfter?.value ?? 0)).toBe(Number(resBefore?.value ?? 0) + 1);
  });

  it("resolveSelectedOption 点名日料", () => {
    const opts = [
      {
        id: "a",
        restaurant_name: "川味小馆",
      },
      {
        id: "b",
        restaurant_name: "示例日料",
      },
    ] as Parameters<typeof resolveSelectedOption>[1];
    expect(resolveSelectedOption("日料那个", opts, "a")?.id).toBe("b");
  });
});

describe("C21h 菜名无演示后缀", () => {
  it("库内菜名不含（演示）", async () => {
    const rows = await db
      .select({ name: menuItems.name })
      .from(menuItems)
      .where(or(like(menuItems.name, "%（演示）"), like(menuItems.name, "%(演示)")));
    expect(rows).toEqual([]);
  });
});

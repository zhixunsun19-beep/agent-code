/**
 * 真实用户反馈：空手机选方案、退票入口、聊天拒付/指路退票、单路替代文案。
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
  personalPaymentDrafts,
  showtimes,
  ticketOrders,
  walletLedger,
} from "@agent-code/db";
import { eq, gt } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { beijingYmd } from "../src/beijing-time";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { formatAlternativePathsForReply } from "../src/assistant/plan-flow";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { SEED_CENTS } from "../src/personal/wallet";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22ux";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const frozenNow = beijingWallToUtc("2026-10-09", "10:00");
const db = createDb(databaseUrl);
const createdClientIds: string[] = [];
const createdOrderIds: string[] = [];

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

let gateway: ReturnType<typeof buildApp>;
let personalApp: ReturnType<typeof buildApp>;
let clientToken: string;
let clientId: string;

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
    payload: { name: `c22ux-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = create.json() as { id: string; token: string };
  clientId = body.id;
  clientToken = body.token;
  createdClientIds.push(body.id);
  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    personalWebBaseUrl: "http://localhost:3002",
    chatModel: createFakeChatModel(),
    personalClientToken: clientToken,
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

afterAll(async () => {
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.clientId, id));
    await db.delete(personalPaymentDrafts).where(eq(personalPaymentDrafts.clientId, id));
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(personalMemories).where(eq(personalMemories.clientId, id));
    await db.delete(personalCompanions).where(eq(personalCompanions.clientId, id));
    await db.delete(personalProfile).where(eq(personalProfile.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C22 UX 修复", () => {
  it("只有一条替代路时绝不说两条路，并写明日期", () => {
    const reply = formatAlternativePathsForReply({
      reply_prefix: "今晚排不出合适方案。改到明天（2026-10-09）。",
      primary: {
        requirements: {} as never,
        options: [],
        failure_reason: "今晚排不出",
        suggestions: [],
      },
      paths: [
        {
          label: "明天（2026-10-09）用餐",
          relaxed: "改到明天（2026-10-09）",
          result: {
            requirements: {} as never,
            options: [
              {
                id: "a",
                summary_lines: ["2026-10-09 12:30 吃饭"],
                budget_cents: 40000,
                within_budget: true,
                over_budget_cents: 0,
              } as never,
              {
                id: "b",
                summary_lines: ["2026-10-09 13:00 吃饭"],
                budget_cents: 40000,
                within_budget: true,
                over_budget_cents: 0,
              } as never,
            ],
            failure_reason: null,
            suggestions: [],
          },
        },
      ],
    });
    expect(reply).not.toMatch(/两条路/);
    expect(reply).toContain("2026-10-09");
    expect(reply).toContain("方案 1");
    expect(reply).toContain("方案 2");
  });

  it("聊天里直接付/退票立刻短路，不挂起", async () => {
    const pay = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "帮我直接付一下电影票的钱", conversation_id: "ux-pay" },
    });
    expect(pay.statusCode).toBe(200);
    expect((pay.json() as { reply: string }).reply).toMatch(/不能替你扣款|付电影票/);
    expect((pay.json() as { elapsed_ms: number }).elapsed_ms).toBeLessThan(5000);

    const refund = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "帮我退票", conversation_id: "ux-refund" },
    });
    expect(refund.statusCode).toBe(200);
    expect((refund.json() as { reply: string }).reply).toMatch(/还没有已发起的影票|方案页|发起订位/);
  });

  it("空手机可建方案；方案页退票；付款明细；后台已付（虚拟）；钱包只退一次", async () => {
    const [show] = await db
      .select({ id: showtimes.id, startsAt: showtimes.startsAt })
      .from(showtimes)
      .where(gt(showtimes.startsAt, new Date(frozenNow.getTime() + 3 * 60 * 60 * 1000)))
      .limit(1);
    expect(show).toBeTruthy();

    const map = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/get_seat_map`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { showtime_id: show!.id },
    });
    const seats = (
      map.json() as { seats: Array<{ label: string; status: string }> }
    ).seats.filter((seat) => seat.status === "available");
    const pair = [seats[0]?.label, seats[1]?.label].filter(Boolean);
    expect(pair).toHaveLength(2);

    const hold = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        showtime_id: show!.id,
        seats: pair,
        contact_name: "至洵",
        contact_phone: "00000000000",
      },
    });
    expect(hold.statusCode).toBe(201);
    const held = hold.json() as {
      order_id: string;
      total_cents: number;
      confirm_url: string;
      line_items?: Array<{ unit_price_cents: number }>;
    };
    createdOrderIds.push(held.order_id);
    const unit = held.line_items?.[0]?.unit_price_cents ?? Math.round(held.total_cents / 2);

    const token = held.confirm_url.split("/").pop()!;
    await gateway.inject({
      method: "POST",
      url: `/api/tickets/confirm/${token}`,
      payload: { action: "confirm" },
    });

    const draftPlan = await personalApp.inject({
      method: "POST",
      url: "/api/personal/plans",
      payload: {
        option: {
          id: "ux-opt",
          activities: "watch_only",
          cinema_agent_id: CINEMA_AGENT_ID,
          cinema_name: "示例影城（演示用）",
          film_title: "演示片",
          party_size: 2,
          ticket_unit_cents: unit,
          seat_labels: pair,
          summary_lines: ["看电影"],
          total_cents: held.total_cents,
          within_budget: true,
        },
        requirements: {
          date: "2026-10-09",
          party_size: 2,
          budget_yuan: 400,
          activities: "watch_only",
        },
        contact_name: "至洵",
        contact_phone: "",
      },
    });
    expect(draftPlan.statusCode).toBe(201);

    // 没填手机：影院公开说明要求手机号 → 方案页请用户补填，绝不发占位号，也不发起任何订单
    const draftId = (draftPlan.json() as { id: string }).id;
    const noPhone = await personalApp.inject({
      method: "POST",
      url: `/api/personal/plans/${draftId}/book`,
      payload: { contact_name: "至洵", contact_phone: "" },
    });
    expect(noPhone.statusCode).toBe(400);
    expect(noPhone.json()).toMatchObject({ error: "phone_required" });
    expect((noPhone.json() as { message: string }).message).toMatch(/手机号/);
    const fakePhone = await personalApp.inject({
      method: "POST",
      url: `/api/personal/plans/${draftId}/book`,
      payload: { contact_name: "至洵", contact_phone: "00000000000" },
    });
    expect(fakePhone.json()).toMatchObject({ error: "phone_required" });
    const [stillDraft] = await db.select().from(assistantPlans).where(eq(assistantPlans.id, draftId));
    expect(stillDraft!.status).toBe("draft");
    expect(stillDraft!.ticketOrderId).toBeNull();

    const [plan] = await db
      .insert(assistantPlans)
      .values({
        traceId: `ux-${held.order_id}`,
        clientId,
        requirements: {
          date: "2026-10-09",
          party_size: 2,
          budget_yuan: 400,
          order: "eat_then_watch",
          dinner_minutes: 75,
          activities: "watch_only",
        },
        options: [],
        selectedOption: {
          cinema_agent_id: CINEMA_AGENT_ID,
          cinema_name: "示例影城（演示用）",
          film_title: "演示片",
          activities: "watch_only",
          party_size: 2,
          ticket_unit_cents: unit,
          seat_labels: pair,
        },
        ticketOrderId: held.order_id,
        status: "arranged",
      })
      .returning();

    const opened = await personalApp.inject({
      method: "POST",
      url: "/api/personal/ticket-payments",
      payload: { ticket_order_id: held.order_id },
    });
    expect(opened.statusCode).toBe(200);
    const draft = opened.json() as { id: string };
    const preview = await personalApp.inject({
      method: "GET",
      url: `/api/personal/payments/${draft.id}`,
    });
    expect(preview.json()).toMatchObject({
      unit_price_cents: unit,
      party_size: 2,
    });

    const paid = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: {},
    });
    expect(paid.statusCode).toBe(200);

    const ymd = beijingYmd(show!.startsAt);
    const admin = await gateway.inject({
      method: "GET",
      url: `/api/admin/cinema/ticket-orders?date=${ymd}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    const orders = (
      admin.json() as { ticket_orders: Array<{ id: string; payment_label: string | null }> }
    ).ticket_orders;
    expect(orders.find((row) => row.id === held.order_id)?.payment_label).toBe("已付（虚拟）");

    const refund = await personalApp.inject({
      method: "POST",
      url: `/api/personal/plans/${plan!.id}/refund`,
    });
    expect(refund.statusCode).toBe(200);
    const refundUrl = (refund.json() as { ticket_refund_url: string }).ticket_refund_url;
    expect(refundUrl).toMatch(/\/t\//);

    const chatRefund = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: { message: "帮我退票", conversation_id: "ux-refund-2" },
    });
    expect((chatRefund.json() as { reply: string }).reply).toMatch(/方案页|退票/);

    const refundToken = refundUrl.split("/").pop()!;
    // 退票确认页：影院、影片、影厅、场次都有；文案是退票不是付款
    const refundPage = await gateway.inject({ method: "GET", url: `/api/tickets/confirm/${refundToken}` });
    expect(refundPage.statusCode).toBe(200);
    const rp = refundPage.json() as Record<string, unknown>;
    expect(rp.confirm_kind).toBe("refund");
    expect(rp.cinema_name).toBeTruthy();
    expect(rp.film_title).toBeTruthy();
    expect(rp.hall_name).toBeTruthy();
    expect(Number.isNaN(Date.parse(String(rp.starts_at)))).toBe(false);
    expect(rp.contact_name).toBe("至洵");
    expect(String(rp.note)).toMatch(/退回/);
    expect(String(rp.note)).not.toMatch(/用虚拟币付/);

    const doneRefund = await gateway.inject({
      method: "POST",
      url: `/api/tickets/confirm/${refundToken}`,
      payload: { action: "confirm" },
    });
    expect(doneRefund.statusCode).toBe(200);

    // 确认后再打开同一链接：显示「已退票」，不是「链接无效」
    const afterPage = await gateway.inject({ method: "GET", url: `/api/tickets/confirm/${refundToken}` });
    expect(afterPage.statusCode).toBe(200);
    expect(afterPage.json()).toMatchObject({
      status: "refunded",
      action_outcome: "refunded",
      pending_action: null,
      refund_cents: held.total_cents,
    });
    // 再点一次不会重复执行
    const again = await gateway.inject({
      method: "POST",
      url: `/api/tickets/confirm/${refundToken}`,
      payload: { action: "confirm" },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "action_already_done" });

    const viewed = await personalApp.inject({
      method: "GET",
      url: `/api/personal/plans/${plan!.id}`,
    });
    expect(viewed.json()).toMatchObject({ ticket_status: "refunded", refund_cents: held.total_cents });

    const wallet = await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
    expect((wallet.json() as { balance_cents: number }).balance_cents).toBe(SEED_CENTS);
  });
});

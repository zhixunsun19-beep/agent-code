/**
 * C22d：电影票在影院确认后，用个人 Agent 付虚拟币；退票确认后钱回到钱包。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  plannerConversations,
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
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { SEED_CENTS } from "../src/personal/wallet";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22d";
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
    payload: { name: `c22d-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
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
    await db.delete(plannerConversations).where(eq(plannerConversations.clientId, id));
    await db.delete(assistantPlans).where(eq(assistantPlans.clientId, id));
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C22d 电影票虚拟付款和退款", () => {
  it("确认出票后付款，影院显示已付；退票确认后钱回到钱包且只退一次", async () => {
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
    expect(map.statusCode).toBe(200);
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
        contact_phone: "13800000001",
        total_cents: 1,
      },
    });
    expect(hold.statusCode).toBe(201);
    const held = hold.json() as { order_id: string; total_cents: number; confirm_url: string };
    createdOrderIds.push(held.order_id);
    expect(held.total_cents).toBeGreaterThan(1);

    const forged = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/submit_virtual_payment`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        order_id: held.order_id,
        amount_cents: 1,
        idempotency_key: "forged-amount-01",
      },
    });
    expect(forged.statusCode).toBe(409);

    const token = held.confirm_url.split("/").pop()!;
    const confirmed = await gateway.inject({
      method: "POST",
      url: `/api/tickets/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(confirmed.statusCode).toBe(200);

    const mismatch = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/submit_virtual_payment`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        order_id: held.order_id,
        amount_cents: 1,
        idempotency_key: "forged-amount-02",
      },
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json()).toMatchObject({ error: "amount_mismatch" });

    const [plan] = await db
      .insert(assistantPlans)
      .values({
        traceId: `c22d-${held.order_id}`,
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
          cinema_name: "示例影院",
          film_title: "演示片",
          activities: "watch_only",
        },
        ticketOrderId: held.order_id,
        status: "arranged",
      })
      .returning();

    // 出了票还没付：不说「约会安排好了」
    const unpaidView = await personalApp.inject({ method: "GET", url: `/api/personal/plans/${plan!.id}` });
    expect(unpaidView.json()).toMatchObject({ message: "已出票，待付款（虚拟币）" });

    const opened = await personalApp.inject({
      method: "POST",
      url: "/api/personal/ticket-payments",
      payload: { ticket_order_id: held.order_id },
    });
    expect(opened.statusCode).toBe(200);
    const draft = opened.json() as { id: string; amount_cents: number; pay_url: string };
    expect(draft.amount_cents).toBe(held.total_cents);
    expect(draft.pay_url).toContain("3002/pay/");

    const paid = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: 1 },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.json()).toMatchObject({
      created: true,
      amount_cents: held.total_cents,
      balance_cents: SEED_CENTS - held.total_cents,
    });

    const paidAgain = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: held.total_cents },
    });
    expect(paidAgain.json()).toMatchObject({ created: false, balance_cents: SEED_CENTS - held.total_cents });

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

    const refund = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_refund`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { order_id: held.order_id },
    });
    expect(refund.statusCode).toBe(200);
    const oldRefundToken = (refund.json() as { confirm_url: string }).confirm_url.split("/").pop()!;

    // 同一张票再申请一次退票：旧的退票链接作废，只有新链接能确认
    const refundAgain = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/request_refund`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { order_id: held.order_id },
    });
    expect(refundAgain.statusCode).toBe(200);
    const refundUrl = (refundAgain.json() as { confirm_url: string }).confirm_url;
    const refundToken = refundUrl.split("/").pop()!;
    expect(refundToken).not.toBe(oldRefundToken);
    const viaOld = await gateway.inject({
      method: "POST",
      url: `/api/tickets/confirm/${oldRefundToken}`,
      payload: { action: "confirm" },
    });
    expect(viaOld.statusCode).toBeGreaterThanOrEqual(400);
    const walletMid = await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
    expect((walletMid.json() as { balance_cents: number }).balance_cents).toBe(
      SEED_CENTS - held.total_cents,
    );

    const refunded = await gateway.inject({
      method: "POST",
      url: `/api/tickets/confirm/${refundToken}`,
      payload: { action: "confirm" },
    });
    expect(refunded.statusCode).toBe(200);

    const viewed = await personalApp.inject({
      method: "GET",
      url: `/api/personal/plans/${plan!.id}`,
    });
    expect(viewed.statusCode).toBe(200);
    expect(viewed.json()).toMatchObject({ ticket_status: "refunded", message: "电影票已退" });

    const wallet = await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
    expect((wallet.json() as { balance_cents: number }).balance_cents).toBe(SEED_CENTS);

    const again = await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
    expect((again.json() as { balance_cents: number }).balance_cents).toBe(SEED_CENTS);

    // 后台：退款后状态是中文「已退票 · 已退款（虚拟）」
    const adminAfter = await gateway.inject({
      method: "GET",
      url: `/api/admin/cinema/ticket-orders?date=${ymd}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    const afterRow = (
      adminAfter.json() as {
        ticket_orders: Array<{ id: string; payment_label: string | null; status_label: string }>;
      }
    ).ticket_orders.find((row) => row.id === held.order_id);
    expect(afterRow?.payment_label).toBe("已退款（虚拟）");
    expect(afterRow?.status_label).toBe("已退票 · 已退款（虚拟）");

    // 之后又选了一套没发起的方案；聊天问付钱 / 退票时，要说刚退了票的那套，不是新草稿
    await db.insert(assistantPlans).values({
      traceId: `c22d-${held.order_id}`,
      clientId,
      requirements: plan!.requirements,
      options: [],
      selectedOption: { restaurant_name: "示例日料", activities: "eat_only" },
      status: "draft",
    });
    const yuanText = `¥${held.total_cents / 100}`;
    for (const ask of ["帮我付钱", "退票"]) {
      const res = await personalApp.inject({
        method: "POST",
        url: "/api/personal/chat",
        payload: { message: ask, conversation_id: `c22d-${held.order_id}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { reply: string; plan_url?: string | null };
      expect(body.plan_url).toBe(`http://localhost:3002/plan/${plan!.id}`);
      expect(body.reply).toContain(`/plan/${plan!.id}`);
      expect(body.reply).toMatch(/已经退/);
      expect(body.reply).toContain(yuanText);
      expect(body.reply).toContain("演示片");
      expect(body.reply).not.toMatch(/发起订位/);
    }

    const rows = await db.select().from(walletLedger).where(eq(walletLedger.clientId, clientId));
    expect(rows.filter((row) => row.kind === "debit")).toHaveLength(1);
    expect(rows.filter((row) => row.kind === "refund")).toHaveLength(1);
    expect(rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(SEED_CENTS);
  });
});

/**
 * 钱包付款安全：先扣再付、价变拒绝、退款有上限、无凭证明确报错。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  personalPaymentDrafts,
  showtimes,
  ticketOrders,
  walletLedger,
} from "@agent-code/db";
import { and, eq, gt } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { creditTicketRefund } from "../src/personal/ticket-pay";
import { appendLedger, ensureWalletSeeded, SEED_CENTS } from "../src/personal/wallet";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22money";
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
let noTokenApp: ReturnType<typeof buildApp>;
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
    payload: { name: `c22money-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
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
  noTokenApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    // 空字符串：不回落到磁盘上的 .local/personal-token
    personalClientToken: "",
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
  await ensureWalletSeeded(db, clientId);
});

afterAll(async () => {
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.clientId, id));
    await db.delete(personalPaymentDrafts).where(eq(personalPaymentDrafts.clientId, id));
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await noTokenApp.close();
  await gateway.close();
  await db.$client.end();
});

async function holdAndConfirm(seatOffset: number): Promise<{
  orderId: string;
  totalCents: number;
  confirmUrl: string;
}> {
  const [show] = await db
    .select({ id: showtimes.id })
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
  ).seats.filter((s) => s.status === "available");
  const pair = [seats[seatOffset]?.label, seats[seatOffset + 1]?.label].filter(Boolean);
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
  const held = hold.json() as { order_id: string; total_cents: number; confirm_url: string };
  createdOrderIds.push(held.order_id);
  const token = held.confirm_url.split("/").pop()!;
  await gateway.inject({
    method: "POST",
    url: `/api/tickets/confirm/${token}`,
    payload: { action: "confirm" },
  });
  await db.insert(assistantPlans).values({
    traceId: `money-${held.order_id}`,
    clientId,
    requirements: {
      date: "2026-10-09",
      party_size: 2,
      budget_yuan: 400,
      activities: "watch_only",
    },
    options: [],
    selectedOption: {
      cinema_agent_id: CINEMA_AGENT_ID,
      cinema_name: "示例影城（演示用）",
      film_title: "演示片",
      activities: "watch_only",
      party_size: 2,
      ticket_unit_cents: Math.round(held.total_cents / 2),
      seat_labels: pair,
    },
    ticketOrderId: held.order_id,
    status: "arranged",
  });
  return {
    orderId: held.order_id,
    totalCents: held.total_cents,
    confirmUrl: held.confirm_url,
  };
}

describe("C22 钱包付款安全", () => {
  it("R1: 两笔并发付款时余额只够一笔，不会出现影院已付而钱包未扣", async () => {
    const a = await holdAndConfirm(0);
    const b = await holdAndConfirm(4);
    // 保留 seed 幂等键，只额外扣到「刚好够一笔」（pay 会 ensureWalletSeeded，删账本会被补回 10000）
    await ensureWalletSeeded(db, clientId);
    const oneTicket = Math.max(a.totalCents, b.totalCents);
    await appendLedger(db, {
      clientId,
      amountCents: -(SEED_CENTS - oneTicket),
      kind: "debit",
      merchantName: "虚拟钱包",
      itemLabel: "收紧余额刚好一笔",
      idempotencyKey: `tighten-${clientId}-${Date.now()}`,
    });

    const openA = await personalApp.inject({
      method: "POST",
      url: "/api/personal/ticket-payments",
      payload: { ticket_order_id: a.orderId },
    });
    const openB = await personalApp.inject({
      method: "POST",
      url: "/api/personal/ticket-payments",
      payload: { ticket_order_id: b.orderId },
    });
    const draftA = openA.json() as { id: string };
    const draftB = openB.json() as { id: string };

    const [payA, payB] = await Promise.all([
      personalApp.inject({
        method: "POST",
        url: `/api/personal/payments/${draftA.id}/confirm`,
        payload: {},
      }),
      personalApp.inject({
        method: "POST",
        url: `/api/personal/payments/${draftB.id}/confirm`,
        payload: {},
      }),
    ]);

    const results = [payA, payB];
    const oks = results.filter((r) => r.statusCode === 200);
    const fails = results.filter((r) => r.statusCode !== 200);
    expect(oks).toHaveLength(1);
    expect(fails).toHaveLength(1);
    expect(fails[0]!.json()).toMatchObject({ error: "insufficient_balance" });

    const statusA = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/get_ticket_status`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { order_id: a.orderId },
    });
    const statusB = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/get_ticket_status`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { order_id: b.orderId },
    });
    const paidA =
      (statusA.json() as { payment_status?: string }).payment_status === "paid_virtual";
    const paidB =
      (statusB.json() as { payment_status?: string }).payment_status === "paid_virtual";
    expect(Number(paidA) + Number(paidB)).toBe(1);

    const ticketDebits = await db
      .select()
      .from(walletLedger)
      .where(and(eq(walletLedger.clientId, clientId), eq(walletLedger.kind, "debit")));
    const ticketOnly = ticketDebits.filter((row) =>
      (row.idempotencyKey ?? "").startsWith("ticket:"),
    );
    expect(ticketOnly).toHaveLength(1);

    // 恢复种子，方便后续用例
    await db.delete(walletLedger).where(eq(walletLedger.clientId, clientId));
    await ensureWalletSeeded(db, clientId);
  });

  it("R2: 影院现价与草稿不一致时拒绝，提示重新打开付款页", async () => {
    const held = await holdAndConfirm(8);
    const opened = await personalApp.inject({
      method: "POST",
      url: "/api/personal/ticket-payments",
      payload: { ticket_order_id: held.orderId },
    });
    const draft = opened.json() as { id: string; amount_cents: number };
    await db
      .update(personalPaymentDrafts)
      .set({ amountCents: draft.amount_cents + 100 })
      .where(eq(personalPaymentDrafts.id, draft.id));

    const paid = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: {},
    });
    expect(paid.statusCode).toBe(409);
    expect(paid.json()).toMatchObject({
      error: "price_changed",
      message: "价格变了，请重新打开付款页",
    });
    const debits = await db
      .select()
      .from(walletLedger)
      .where(eq(walletLedger.idempotencyKey, `ticket:${held.orderId}`));
    expect(debits).toHaveLength(0);
  });

  it("R3: 没有先扣款不入账；冒充更大退款最多退回原扣额", async () => {
    const without = await creditTicketRefund(db, clientId, {
      ticketOrderId: "00000000-0000-4000-8000-000000000099",
      refundCents: 99900,
      merchantName: "冒充影院",
    });
    expect(without.created).toBe(false);

    const held = await holdAndConfirm(12);
    const debit = await appendLedger(db, {
      clientId,
      amountCents: -held.totalCents,
      kind: "debit",
      merchantName: "示例影城（演示用）",
      itemLabel: "电影票",
      idempotencyKey: `ticket:${held.orderId}`,
    });
    expect(debit.created).toBe(true);
    expect(debit.insufficient).toBe(false);

    const big = await creditTicketRefund(db, clientId, {
      ticketOrderId: held.orderId,
      refundCents: held.totalCents * 10,
      merchantName: "冒充影院",
    });
    expect(big).toMatchObject({ created: true });
    const [refundRow] = await db
      .select()
      .from(walletLedger)
      .where(eq(walletLedger.idempotencyKey, `refund:${held.orderId}`));
    expect(refundRow?.amountCents).toBe(held.totalCents);
  });

  it("R4: 无凭证确认付款返回明确错误，不空响应", async () => {
    const res = await noTokenApp.inject({
      method: "POST",
      url: `/api/personal/payments/00000000-0000-4000-8000-000000000001/confirm`,
      payload: {},
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: "assistant_token_missing" });
    expect(String((res.json() as { message?: string }).message ?? "")).toMatch(/personal:init|凭证/);
  });
});

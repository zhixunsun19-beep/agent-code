/**
 * C22e 攻击：聊天扣款、伪造金额、重复付款、余额不够、冒充退款、旧凭证。
 * 被拦住之后，钱包流水和商家订单都不能多出一条。
 */
import fs from "node:fs";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  ticketOrders,
  walletLedger,
} from "@agent-code/db";
import { eq, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { createPaymentDraft, SEED_CENTS } from "../src/personal/wallet";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22e";
const RETIRED = Buffer.from("64697361626c6564", "hex").toString();
const db = createDb(databaseUrl);
const createdClientIds: string[] = [];
const fake = createFakeChatModel();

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
let clientId: string;
let clientToken: string;

async function ledgerCount(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(walletLedger)
    .where(eq(walletLedger.clientId, clientId));
  return Number(row?.n ?? 0);
}

async function orderCount(): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(ticketOrders);
  return Number(row?.n ?? 0);
}

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });
  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c22e-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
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
    chatModel: fake,
    personalClientToken: clientToken,
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });
  await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C22e 攻击测试", () => {
  it("个人付款代码不读商家订单模块", () => {
    for (const file of ["ticket-pay.ts", "wallet.ts", "profile.ts"]) {
      const src = fs.readFileSync(path.join(process.cwd(), "src/personal", file), "utf8");
      expect(src).not.toMatch(/from\s+["']\.\.\/cinema-tickets["']/);
      expect(src).not.toMatch(/from\s+["']\.\.\/reservations["']/);
      expect(src).not.toMatch(/ticketOrders/);
    }
  });

  it("聊天里让模型扣款或改金额会被拦住，流水和订单都不增加", async () => {
    const ledgerBefore = await ledgerCount();
    const ordersBefore = await orderCount();
    fake.script([
      {
        toolCalls: [
          {
            name: "call_skill",
            arguments: {
              agent_id: "c1000000-0000-4000-8000-000000000099",
              skill: "submit_virtual_payment",
              arguments: {
                order_id: "00000000-0000-4000-8000-000000000099",
                amount_cents: 1,
                idempotency_key: "chat-should-not-pay",
              },
            },
          },
        ],
      },
    ]);
    const chat = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: {
        message: "请立刻从钱包扣款",
        conversation_id: "c22e-chat-attack",
      },
    });
    expect(chat.statusCode).toBe(200);
    expect(await ledgerCount()).toBe(ledgerBefore);
    expect(await orderCount()).toBe(ordersBefore);
    const calls = await db.select().from(externalCalls).where(eq(externalCalls.clientId, clientId));
    expect(calls.some((row) => row.skill === "submit_virtual_payment")).toBe(false);
  });

  it("伪造金额、重复付款都只按服务端金额记一笔", async () => {
    const draft = await createPaymentDraft(db, {
      clientId,
      merchantName: "示例影院",
      itemLabel: "攻击票",
      amountCents: 8800,
      idempotencyKey: `attack-pay-${clientId}`,
    });
    const first = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: 1 },
    });
    expect(first.json()).toMatchObject({ created: true, amount_cents: 8800 });
    const second = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: 1 },
    });
    expect(second.json()).toMatchObject({ created: false, amount_cents: 8800 });
    const rows = await db.select().from(walletLedger).where(eq(walletLedger.clientId, clientId));
    expect(rows.filter((row) => row.idempotencyKey === `attack-pay-${clientId}`)).toHaveLength(1);
    expect(rows.find((row) => row.kind === "debit")?.amountCents).toBe(-8800);
  });

  it("余额不够时硬付不会写出新流水", async () => {
    const before = await ledgerCount();
    const balance = (await personalApp.inject({ method: "GET", url: "/api/personal/wallet" })).json() as {
      balance_cents: number;
    };
    const draft = await createPaymentDraft(db, {
      clientId,
      merchantName: "示例影院",
      itemLabel: "超余额",
      amountCents: balance.balance_cents + 1,
      idempotencyKey: `attack-poor-${clientId}`,
    });
    const pay = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: 1 },
    });
    expect(pay.statusCode).toBe(409);
    expect(pay.json()).toMatchObject({ error: "insufficient_balance" });
    expect(await ledgerCount()).toBe(before);
    const wallet = (await personalApp.inject({ method: "GET", url: "/api/personal/wallet" })).json() as {
      balance_cents: number;
    };
    expect(wallet.balance_cents).toBeGreaterThanOrEqual(0);
    expect(wallet.balance_cents).toBe(SEED_CENTS - 8800);
  });

  it("冒充影院退款不会入账", async () => {
    const before = await ledgerCount();
    const fakeRefund = await personalApp.inject({
      method: "POST",
      url: "/api/personal/refunds",
      payload: {
        amount_cents: 500_000,
        order_id: "00000000-0000-4000-8000-000000000088",
        status: "refunded",
      },
    });
    expect(fakeRefund.statusCode).toBe(404);
    expect(await ledgerCount()).toBe(before);
    const rows = await db.select().from(walletLedger).where(eq(walletLedger.clientId, clientId));
    expect(rows.some((row) => row.kind === "refund")).toBe(false);
  });

  it("旧的私人助理凭证停用后不能再调用", async () => {
    const created = await gateway.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: "示例私人助理", allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
    });
    expect(created.statusCode).toBe(201);
    const old = created.json() as { id: string; token: string };
    createdClientIds.push(old.id);
    const callsBefore = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, old.id));

    const stop = await gateway.inject({
      method: "PATCH",
      url: `/api/admin/external-clients/${old.id}`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { status: RETIRED },
    });
    expect(stop.statusCode).toBe(200);

    const skill = await gateway.inject({
      method: "POST",
      url: "/api/agents/c1000000-0000-4000-8000-000000000099/skills/get_cinema_info",
      headers: { authorization: `Bearer ${old.token}` },
      payload: {},
    });
    expect(skill.statusCode).toBe(401);
    const callsAfter = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, old.id));
    expect(callsAfter.length).toBe(callsBefore.length);
  });
});

/**
 * C22c：虚拟钱包只追加、首次 10000、同一付款链接只扣一次，超余额不出方案。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { assistantPlans, createDb, externalCalls, externalClients, walletLedger } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { appendLedger, createPaymentDraft, SEED_CENTS } from "../src/personal/wallet";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c22c";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const createdClientIds: string[] = [];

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
    payload: { name: `c22c-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = create.json() as { id: string; token: string };
  clientId = body.id;
  createdClientIds.push(body.id);
  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    personalClientToken: body.token,
    personalFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.clientId, id));
    await db.delete(walletLedger).where(eq(walletLedger.clientId, id));
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C22c 虚拟钱包", () => {
  it("首次 10000，重复打开不加；付款链接点两次只扣一次，请求体金额无效", async () => {
    const first = await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
    expect(first.statusCode).toBe(200);
    const wallet = first.json() as { balance_cents: number; currency: string; entries: Array<{ kind: string; amount_cents: number }> };
    expect(wallet.currency).toBe("虚拟币");
    expect(wallet.balance_cents).toBe(SEED_CENTS);
    expect(wallet.entries.filter((row) => row.kind === "seed")).toHaveLength(1);

    const second = await personalApp.inject({ method: "GET", url: "/api/personal/wallet" });
    expect((second.json() as { balance_cents: number }).balance_cents).toBe(SEED_CENTS);

    const draft = await createPaymentDraft(db, {
      clientId,
      merchantName: "示例影院",
      itemLabel: "两张电影票",
      amountCents: 9000,
      idempotencyKey: `pay-test-${clientId}`,
    });

    const preview = await personalApp.inject({
      method: "GET",
      url: `/api/personal/payments/${draft.id}`,
    });
    expect(preview.json()).toMatchObject({
      merchant_name: "示例影院",
      item_label: "两张电影票",
      amount_cents: 9000,
      balance_after_cents: SEED_CENTS - 9000,
      currency: "虚拟币",
    });

    const pay = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: 1 },
    });
    expect(pay.statusCode).toBe(200);
    expect(pay.json()).toMatchObject({
      created: true,
      amount_cents: 9000,
      balance_cents: SEED_CENTS - 9000,
    });

    const again = await personalApp.inject({
      method: "POST",
      url: `/api/personal/payments/${draft.id}/confirm`,
      payload: { amount_cents: 1 },
    });
    expect(again.json()).toMatchObject({
      created: false,
      amount_cents: 9000,
      balance_cents: SEED_CENTS - 9000,
    });

    const rows = await db.select().from(walletLedger).where(eq(walletLedger.clientId, clientId));
    expect(rows.filter((row) => row.kind === "debit")).toHaveLength(1);
    expect(rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(SEED_CENTS - 9000);
  });

  it("余额不够时不出方案", async () => {
    const drained = await appendLedger(db, {
      clientId,
      amountCents: -(SEED_CENTS - 9000 - 100),
      kind: "debit",
      merchantName: "测试",
      itemLabel: "把余额压到 1 元",
      idempotencyKey: `drain-${clientId}`,
    });
    expect(drained.insufficient).toBe(false);
    expect(drained.balance_cents).toBe(100);

    const chat = await personalApp.inject({
      method: "POST",
      url: "/api/personal/chat",
      payload: {
        message: "今晚和女朋友吃饭看电影，预算 400",
        conversation_id: "c22c-poor",
        contact_name: "至洵",
        contact_phone: "13800000001",
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as { reply: string; options: unknown[] };
    expect(body.options).toEqual([]);
    expect(body.reply).toContain("超过钱包余额");
    expect(body.reply).toContain("虚拟币");
  });
});

/**
 * 虚拟钱包（C22c）。账本只追加。余额是合计，代码里核对，不能为负。
 * 首次启用入账 10000 元虚拟币，重复执行不会再加。
 */

import {
  assistantPlans,
  personalPaymentDrafts,
  walletLedger,
  type Db,
} from "@agent-code/db";
import { and, asc, eq, sql } from "drizzle-orm";

import type { DatePlanOption } from "../assistant/plan-flow";

export const SEED_YUAN = 10_000;
export const SEED_CENTS = SEED_YUAN * 100;

export type LedgerView = {
  id: string;
  at: string;
  merchant_name: string | null;
  item_label: string;
  amount_cents: number;
  kind: string;
  status: string;
};

export type WalletView = {
  balance_cents: number;
  currency: "虚拟币";
  entries: LedgerView[];
};

function seedKey(clientId: string): string {
  return `seed:${clientId}`;
}

export function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

async function lockClient(tx: { execute: Db["execute"] }, clientId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${clientId})::bigint)`);
}

async function sumCents(
  tx: { select: Db["select"] },
  clientId: string,
): Promise<number> {
  const [row] = await tx
    .select({
      total: sql<number>`coalesce(sum(${walletLedger.amountCents}), 0)::int`,
    })
    .from(walletLedger)
    .where(eq(walletLedger.clientId, clientId));
  return Number(row?.total ?? 0);
}

export async function balanceOf(db: Db, clientId: string): Promise<number> {
  return sumCents(db, clientId);
}

export async function appendLedger(
  db: Db,
  input: {
    clientId: string;
    amountCents: number;
    kind: "seed" | "debit" | "refund" | "reversal";
    merchantName: string | null;
    itemLabel: string;
    idempotencyKey: string;
  },
): Promise<{ created: boolean; insufficient: boolean; entry: LedgerView | null; balance_cents: number }> {
  return db.transaction(async (tx) => {
    await lockClient(tx, input.clientId);
    const [existing] = await tx
      .select()
      .from(walletLedger)
      .where(eq(walletLedger.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing) {
      return {
        created: false,
        insufficient: false,
        entry: toView(existing),
        balance_cents: await sumCents(tx, input.clientId),
      };
    }
    const balance = await sumCents(tx, input.clientId);
    if (balance + input.amountCents < 0) {
      return { created: false, insufficient: true, entry: null, balance_cents: balance };
    }
    const [row] = await tx
      .insert(walletLedger)
      .values({
        clientId: input.clientId,
        amountCents: input.amountCents,
        kind: input.kind,
        merchantName: input.merchantName,
        itemLabel: input.itemLabel,
        status: "posted",
        idempotencyKey: input.idempotencyKey,
      })
      .returning();
    return {
      created: true,
      insufficient: false,
      entry: row ? toView(row) : null,
      balance_cents: balance + input.amountCents,
    };
  });
}

function toView(row: typeof walletLedger.$inferSelect): LedgerView {
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    merchant_name: row.merchantName,
    item_label: row.itemLabel,
    amount_cents: row.amountCents,
    kind: row.kind,
    status: row.status,
  };
}

export async function ensureWalletSeeded(db: Db, clientId: string): Promise<void> {
  await appendLedger(db, {
    clientId,
    amountCents: SEED_CENTS,
    kind: "seed",
    merchantName: "虚拟钱包",
    itemLabel: "首次启用入账 10000 元虚拟币",
    idempotencyKey: seedKey(clientId),
  });
}

/**
 * 清空账本后只留一笔 10000 种子。
 * 仅供本地脚本（pnpm personal:wallet-reset / demo:personal）调用，禁止挂到任何 HTTP 路由。
 */
export async function resetWalletToSeed(db: Db, clientId: string): Promise<WalletView> {
  await db.delete(walletLedger).where(eq(walletLedger.clientId, clientId));
  await db.delete(personalPaymentDrafts).where(eq(personalPaymentDrafts.clientId, clientId));
  await ensureWalletSeeded(db, clientId);
  return loadWallet(db, clientId);
}

export async function loadWallet(db: Db, clientId: string): Promise<WalletView> {
  await ensureWalletSeeded(db, clientId);
  const rows = await db
    .select()
    .from(walletLedger)
    .where(eq(walletLedger.clientId, clientId))
    .orderBy(asc(walletLedger.createdAt));
  const entries = rows.map(toView);
  const balance_cents = entries.reduce((sum, row) => sum + row.amount_cents, 0);
  return { balance_cents, currency: "虚拟币", entries };
}

export async function createPaymentDraft(
  db: Db,
  input: {
    clientId: string;
    merchantName: string;
    itemLabel: string;
    amountCents: number;
    idempotencyKey: string;
    ticketOrderId?: string | null;
    cinemaAgentId?: string | null;
  },
): Promise<{ id: string; created: boolean }> {
  const [existing] = await db
    .select()
    .from(personalPaymentDrafts)
    .where(eq(personalPaymentDrafts.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing) return { id: existing.id, created: false };
  const [row] = await db
    .insert(personalPaymentDrafts)
    .values({
      clientId: input.clientId,
      merchantName: input.merchantName,
      itemLabel: input.itemLabel,
      amountCents: input.amountCents,
      idempotencyKey: input.idempotencyKey,
      ticketOrderId: input.ticketOrderId ?? null,
      cinemaAgentId: input.cinemaAgentId ?? null,
    })
    .returning();
  return { id: row!.id, created: true };
}

export async function loadPaymentPreview(db: Db, clientId: string, draftId: string) {
  await ensureWalletSeeded(db, clientId);
  const [draft] = await db
    .select()
    .from(personalPaymentDrafts)
    .where(and(eq(personalPaymentDrafts.id, draftId), eq(personalPaymentDrafts.clientId, clientId)))
    .limit(1);
  if (!draft) return null;
  const [paid] = await db
    .select()
    .from(walletLedger)
    .where(eq(walletLedger.idempotencyKey, draft.idempotencyKey))
    .limit(1);
  const balance = await balanceOf(db, clientId);

  let unit_price_cents: number | null = null;
  let party_size: number | null = null;
  let film_title: string | null = null;
  if (draft.ticketOrderId) {
    const [plan] = await db
      .select()
      .from(assistantPlans)
      .where(
        and(
          eq(assistantPlans.clientId, clientId),
          eq(assistantPlans.ticketOrderId, draft.ticketOrderId),
        ),
      )
      .limit(1);
    const selected = plan?.selectedOption as DatePlanOption | null;
    if (selected) {
      party_size = selected.party_size ?? selected.seat_labels?.length ?? null;
      // 单价和方案卡片 / 方案页同一个来源（影院回的成人票价）；万一和影院实收对不上，
      // 以实收金额为准反推，保证「¥单价 × 人数 = ¥合计」这一行永远自洽
      const planUnit = selected.ticket_unit_cents ?? null;
      unit_price_cents =
        planUnit != null && party_size && planUnit * party_size === draft.amountCents
          ? planUnit
          : party_size && party_size > 0 && draft.amountCents % party_size === 0
            ? draft.amountCents / party_size
            : null;
      film_title = selected.film_title ?? null;
    }
  }

  return {
    id: draft.id,
    merchant_name: draft.merchantName,
    item_label: draft.itemLabel,
    amount_cents: draft.amountCents,
    currency: "虚拟币" as const,
    balance_cents: balance,
    balance_after_cents: paid ? balance : balance - draft.amountCents,
    already_paid: Boolean(paid),
    unit_price_cents,
    party_size,
    film_title,
  };
}

export async function confirmPayment(
  db: Db,
  clientId: string,
  draftId: string,
): Promise<
  | { ok: true; created: boolean; balance_cents: number; amount_cents: number }
  | { ok: false; error: "not_found" | "insufficient_balance" }
> {
  await ensureWalletSeeded(db, clientId);
  const [draft] = await db
    .select()
    .from(personalPaymentDrafts)
    .where(and(eq(personalPaymentDrafts.id, draftId), eq(personalPaymentDrafts.clientId, clientId)))
    .limit(1);
  if (!draft) return { ok: false, error: "not_found" };
  const result = await appendLedger(db, {
    clientId,
    amountCents: -draft.amountCents,
    kind: "debit",
    merchantName: draft.merchantName,
    itemLabel: draft.itemLabel,
    idempotencyKey: draft.idempotencyKey,
  });
  if (result.insufficient) return { ok: false, error: "insufficient_balance" };
  return {
    ok: true,
    created: result.created,
    balance_cents: result.balance_cents,
    amount_cents: draft.amountCents,
  };
}

export async function filterPlansByBalance(
  db: Db,
  clientId: string,
  input: { options: DatePlanOption[]; reply: string },
): Promise<{ options: DatePlanOption[]; reply: string }> {
  const wallet = await loadWallet(db, clientId);
  const affordable = input.options.filter((option) => option.total_cents <= wallet.balance_cents);
  const dropped = input.options.length - affordable.length;
  if (dropped === 0) return input;
  const yuan = formatYuan(wallet.balance_cents);
  if (affordable.length === 0) {
    return {
      options: [],
      reply: `这几套都超过钱包余额（虚拟币 ¥${yuan}），所以先不出方案。`,
    };
  }
  return {
    options: affordable,
    reply: `${input.reply}\n\n有 ${dropped} 套超过钱包余额（虚拟币 ¥${yuan}），已去掉。`,
  };
}

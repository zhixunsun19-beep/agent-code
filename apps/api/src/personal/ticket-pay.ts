/**
 * 电影票虚拟付款 / 退款入账（C22d）。
 * 金额只来自影院公开的 get_ticket_status，再交给 submit_virtual_payment。
 * 先锁钱包扣款，再通知影院；影院拒绝则冲回。本文件不读影院订单表。
 */

import { assistantPlans, personalPaymentDrafts, walletLedger, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import type { AssistantHttpClient } from "../assistant/http-client";
import type { DatePlanOption } from "../assistant/plan-flow";
import { appendLedger, createPaymentDraft, ensureWalletSeeded } from "./wallet";

type TicketStatusBody = {
  status?: string;
  payment_status?: string;
  total_cents?: number;
  refund_cents?: number;
};

function debitKey(ticketOrderId: string): string {
  return `ticket:${ticketOrderId}`;
}

function refundKey(ticketOrderId: string): string {
  return `refund:${ticketOrderId}`;
}

function reversalKey(debitIdempotencyKey: string): string {
  return `reversal:${debitIdempotencyKey}`;
}

/** 只在本钱包曾为这张票扣过款时入账，且不超过当时扣款额 */
export async function creditTicketRefund(
  db: Db,
  clientId: string,
  input: { ticketOrderId: string; refundCents: number; merchantName?: string | null },
): Promise<{ created: boolean; reason?: string }> {
  if (!Number.isInteger(input.refundCents) || input.refundCents <= 0) {
    return { created: false, reason: "invalid_amount" };
  }

  const [debit] = await db
    .select()
    .from(walletLedger)
    .where(
      and(
        eq(walletLedger.clientId, clientId),
        eq(walletLedger.idempotencyKey, debitKey(input.ticketOrderId)),
        eq(walletLedger.kind, "debit"),
      ),
    )
    .limit(1);
  if (!debit || debit.amountCents >= 0) {
    return { created: false, reason: "no_prior_debit" };
  }

  const maxRefund = Math.abs(debit.amountCents);
  const creditCents = Math.min(input.refundCents, maxRefund);
  if (creditCents <= 0) {
    return { created: false, reason: "zero_credit" };
  }

  const result = await appendLedger(db, {
    clientId,
    amountCents: creditCents,
    kind: "refund",
    merchantName: input.merchantName ?? "示例影城（演示用）",
    itemLabel: "电影票退款",
    idempotencyKey: refundKey(input.ticketOrderId),
  });
  return { created: result.created };
}

export async function syncRefundsForClient(
  db: Db,
  clientId: string,
  client: AssistantHttpClient,
): Promise<void> {
  const plans = await db
    .select()
    .from(assistantPlans)
    .where(eq(assistantPlans.clientId, clientId));
  for (const plan of plans) {
    if (!plan.ticketOrderId) continue;
    const selected = plan.selectedOption as DatePlanOption | null;
    if (!selected?.cinema_agent_id) continue;
    const res = await client.callSkill(selected.cinema_agent_id, "get_ticket_status", {
      order_id: plan.ticketOrderId,
    });
    if (res.status !== 200) continue;
    const body = res.body as TicketStatusBody;
    if (body.status === "refunded" && typeof body.refund_cents === "number" && body.refund_cents > 0) {
      await creditTicketRefund(db, clientId, {
        ticketOrderId: plan.ticketOrderId,
        refundCents: body.refund_cents,
        merchantName: selected.cinema_name,
      });
    }
  }
}

export async function openTicketPayment(
  db: Db,
  clientId: string,
  orderId: string,
  client: AssistantHttpClient,
): Promise<{ ok: true; id: string; amount_cents: number } | { ok: false; error: string }> {
  const plans = await db
    .select()
    .from(assistantPlans)
    .where(eq(assistantPlans.clientId, clientId));
  const plan = plans.find((row) => row.ticketOrderId === orderId);
  const selected = plan?.selectedOption as DatePlanOption | null;
  if (!plan || !selected?.cinema_agent_id) {
    return { ok: false, error: "plan_not_found" };
  }
  const status = await client.callSkill(selected.cinema_agent_id, "get_ticket_status", {
    order_id: orderId,
  });
  if (status.status !== 200) return { ok: false, error: "ticket_not_found" };
  const body = status.body as TicketStatusBody;
  if (body.status !== "issued") return { ok: false, error: "ticket_not_confirmed" };
  if (typeof body.total_cents !== "number" || body.total_cents <= 0) {
    return { ok: false, error: "amount_missing" };
  }
  const draft = await createPaymentDraft(db, {
    clientId,
    merchantName: selected.cinema_name || "示例影城（演示用）",
    itemLabel: selected.film_title ? `电影票《${selected.film_title}》` : "电影票",
    amountCents: body.total_cents,
    idempotencyKey: debitKey(orderId),
    ticketOrderId: orderId,
    cinemaAgentId: selected.cinema_agent_id,
  });
  // 若草稿金额已过时（同 key 复用旧草稿），要求重新打开
  if (!draft.created) {
    const [existing] = await db
      .select()
      .from(personalPaymentDrafts)
      .where(eq(personalPaymentDrafts.id, draft.id))
      .limit(1);
    if (existing && existing.amountCents !== body.total_cents) {
      await db
        .update(personalPaymentDrafts)
        .set({ amountCents: body.total_cents })
        .where(eq(personalPaymentDrafts.id, existing.id));
    }
  }
  return { ok: true, id: draft.id, amount_cents: body.total_cents };
}

/**
 * 先扣钱包，再通知影院。影院拒绝则冲回。
 * 影院现价与草稿不一致 → price_changed，不扣款。
 */
export async function payDraftWithCinema(
  db: Db,
  clientId: string,
  draftId: string,
  client: AssistantHttpClient,
): Promise<
  | { ok: true; created: boolean; balance_cents: number; amount_cents: number }
  | { ok: false; error: string; message?: string }
> {
  await ensureWalletSeeded(db, clientId);
  const [draft] = await db
    .select()
    .from(personalPaymentDrafts)
    .where(and(eq(personalPaymentDrafts.id, draftId), eq(personalPaymentDrafts.clientId, clientId)))
    .limit(1);
  if (!draft) return { ok: false, error: "not_found" };

  if (!draft.ticketOrderId || !draft.cinemaAgentId) {
    // 非影票草稿：只走钱包
    const ledger = await appendLedger(db, {
      clientId,
      amountCents: -draft.amountCents,
      kind: "debit",
      merchantName: draft.merchantName,
      itemLabel: draft.itemLabel,
      idempotencyKey: draft.idempotencyKey,
    });
    if (ledger.insufficient) return { ok: false, error: "insufficient_balance" };
    return {
      ok: true,
      created: ledger.created,
      balance_cents: ledger.balance_cents,
      amount_cents: draft.amountCents,
    };
  }

  const status = await client.callSkill(draft.cinemaAgentId, "get_ticket_status", {
    order_id: draft.ticketOrderId,
  });
  if (status.status !== 200) return { ok: false, error: "ticket_not_found" };
  const body = status.body as TicketStatusBody;
  if (typeof body.total_cents !== "number" || body.total_cents <= 0) {
    return { ok: false, error: "amount_missing" };
  }
  if (body.total_cents !== draft.amountCents) {
    return {
      ok: false,
      error: "price_changed",
      message: "价格变了，请重新打开付款页",
    };
  }

  // 影院已记付：确保本钱包有对应扣款（幂等），不再二次提交
  if (body.payment_status === "paid_virtual") {
    const ledger = await appendLedger(db, {
      clientId,
      amountCents: -draft.amountCents,
      kind: "debit",
      merchantName: draft.merchantName,
      itemLabel: draft.itemLabel,
      idempotencyKey: draft.idempotencyKey,
    });
    if (ledger.insufficient) return { ok: false, error: "insufficient_balance" };
    return {
      ok: true,
      created: ledger.created,
      balance_cents: ledger.balance_cents,
      amount_cents: draft.amountCents,
    };
  }

  if (body.status !== "issued") {
    return { ok: false, error: "ticket_not_confirmed" };
  }

  // R1：先锁钱包扣款
  const debit = await appendLedger(db, {
    clientId,
    amountCents: -draft.amountCents,
    kind: "debit",
    merchantName: draft.merchantName,
    itemLabel: draft.itemLabel,
    idempotencyKey: draft.idempotencyKey,
  });
  if (debit.insufficient) {
    return { ok: false, error: "insufficient_balance" };
  }

  const paid = await client.callSkill(draft.cinemaAgentId, "submit_virtual_payment", {
    order_id: draft.ticketOrderId,
    amount_cents: draft.amountCents,
    idempotency_key: draft.idempotencyKey,
  });

  if (paid.status !== 200) {
    // 影院拒绝：冲回已扣虚拟币（幂等）
    if (debit.created) {
      await appendLedger(db, {
        clientId,
        amountCents: draft.amountCents,
        kind: "reversal",
        merchantName: draft.merchantName,
        itemLabel: "冲回：影院未收下付款",
        idempotencyKey: reversalKey(draft.idempotencyKey),
      });
    }
    const err = (paid.body as { error?: string }).error ?? "payment_rejected";
    return { ok: false, error: err };
  }

  return {
    ok: true,
    created: debit.created,
    balance_cents: debit.balance_cents,
    amount_cents: draft.amountCents,
  };
}

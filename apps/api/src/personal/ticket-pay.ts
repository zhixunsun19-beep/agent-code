/**
 * 电影票虚拟付款 / 退款入账（C22d）。
 * 金额只来自影院公开的 get_ticket_status，再交给 submit_virtual_payment。
 * 本文件不读影院订单表。
 */

import { assistantPlans, personalPaymentDrafts, walletLedger, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import type { AssistantHttpClient } from "../assistant/http-client";
import type { DatePlanOption } from "../assistant/plan-flow";
import { appendLedger, balanceOf, createPaymentDraft, ensureWalletSeeded } from "./wallet";

type TicketStatusBody = {
  status?: string;
  payment_status?: string;
  total_cents?: number;
  refund_cents?: number;
};

export async function creditTicketRefund(
  db: Db,
  clientId: string,
  input: { ticketOrderId: string; refundCents: number; merchantName?: string | null },
): Promise<{ created: boolean }> {
  if (!Number.isInteger(input.refundCents) || input.refundCents <= 0) {
    return { created: false };
  }
  const result = await appendLedger(db, {
    clientId,
    amountCents: input.refundCents,
    kind: "refund",
    merchantName: input.merchantName ?? "示例影城（演示用）",
    itemLabel: "电影票退款",
    idempotencyKey: `refund:${input.ticketOrderId}`,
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
    idempotencyKey: `ticket:${orderId}`,
    ticketOrderId: orderId,
    cinemaAgentId: selected.cinema_agent_id,
  });
  return { ok: true, id: draft.id, amount_cents: body.total_cents };
}

export async function payDraftWithCinema(
  db: Db,
  clientId: string,
  draftId: string,
  client: AssistantHttpClient,
): Promise<
  | { ok: true; created: boolean; balance_cents: number; amount_cents: number }
  | { ok: false; error: string }
> {
  await ensureWalletSeeded(db, clientId);
  const [draft] = await db
    .select()
    .from(personalPaymentDrafts)
    .where(and(eq(personalPaymentDrafts.id, draftId), eq(personalPaymentDrafts.clientId, clientId)))
    .limit(1);
  if (!draft) return { ok: false, error: "not_found" };

  let amount = draft.amountCents;
  if (draft.ticketOrderId && draft.cinemaAgentId) {
    const status = await client.callSkill(draft.cinemaAgentId, "get_ticket_status", {
      order_id: draft.ticketOrderId,
    });
    if (status.status !== 200) return { ok: false, error: "ticket_not_found" };
    const body = status.body as TicketStatusBody;
    if (typeof body.total_cents !== "number") return { ok: false, error: "amount_missing" };
    amount = body.total_cents;
    if (body.payment_status !== "paid_virtual") {
      if (body.status !== "issued") return { ok: false, error: "ticket_not_confirmed" };
      const [existingPay] = await db
        .select()
        .from(walletLedger)
        .where(eq(walletLedger.idempotencyKey, draft.idempotencyKey))
        .limit(1);
      const balance = await balanceOf(db, clientId);
      if (!existingPay && balance < amount) {
        return { ok: false, error: "insufficient_balance" };
      }
      const paid = await client.callSkill(draft.cinemaAgentId, "submit_virtual_payment", {
        order_id: draft.ticketOrderId,
        amount_cents: amount,
        idempotency_key: draft.idempotencyKey,
      });
      if (paid.status !== 200) {
        const err = (paid.body as { error?: string }).error ?? "payment_rejected";
        return { ok: false, error: err };
      }
    }
  }

  const ledger = await appendLedger(db, {
    clientId,
    amountCents: -amount,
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
    amount_cents: amount,
  };
}

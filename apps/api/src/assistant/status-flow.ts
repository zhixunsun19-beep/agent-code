/**
 * 查方案状态（C21g）：用方案里存的订位/锁座编号查公开接口，状态说中文。
 * 不要求用户报订单号；没有方案时不新建订位。
 */

import { assistantPlans, type Db } from "@agent-code/db";
import { and, desc, eq, isNotNull, or } from "drizzle-orm";

import type { AssistantHttpClient } from "./http-client";
import { refreshPlanStatuses } from "./book-flow";
import type { DatePlanOption } from "./plan-flow";
import { statusToZh } from "./reply-sanitize";

export function looksLikeStatusCheck(message: string): boolean {
  return (
    /订单状态|订位状态|票.*状态|看一下.*状态|查一下.*状态|订上了吗|帮我核对|核对一下|确认一下订上|有没有订上|订上没有/.test(
      message,
    ) || /看一下订单|查订单|查订位/.test(message)
  );
}

export async function findLatestPlanForConversation(
  db: Db,
  input: {
    clientId: string;
    conversationId?: string | null;
    traceId?: string | null;
    /** 个人 Agent：对话对不上时回落到该凭证最近一份方案 */
    fallbackToClientLatest?: boolean;
  },
): Promise<typeof assistantPlans.$inferSelect | null> {
  const keys = [input.conversationId, input.traceId]
    .map((k) => (typeof k === "string" ? k.trim() : ""))
    .filter(Boolean);

  // 先找「真办过事」的方案（发起过订位 / 出票 / 付过 / 退过），最近动过的优先；
  // 只选过、没发起的草稿不能盖过刚退了票的那套
  const active = or(isNotNull(assistantPlans.reservationId), isNotNull(assistantPlans.ticketOrderId));
  for (const key of keys) {
    const [withActivity] = await db
      .select()
      .from(assistantPlans)
      .where(and(eq(assistantPlans.clientId, input.clientId), eq(assistantPlans.traceId, key), active))
      .orderBy(desc(assistantPlans.updatedAt))
      .limit(1);
    if (withActivity) return withActivity;
  }
  if (input.fallbackToClientLatest) {
    const [withActivity] = await db
      .select()
      .from(assistantPlans)
      .where(and(eq(assistantPlans.clientId, input.clientId), active))
      .orderBy(desc(assistantPlans.updatedAt))
      .limit(1);
    if (withActivity) return withActivity;
  }

  for (const key of keys) {
    const [byTrace] = await db
      .select()
      .from(assistantPlans)
      .where(
        and(eq(assistantPlans.clientId, input.clientId), eq(assistantPlans.traceId, key)),
      )
      .orderBy(desc(assistantPlans.createdAt))
      .limit(1);
    if (byTrace) return byTrace;
  }

  if (input.fallbackToClientLatest) {
    const [latest] = await db
      .select()
      .from(assistantPlans)
      .where(eq(assistantPlans.clientId, input.clientId))
      .orderBy(desc(assistantPlans.createdAt))
      .limit(1);
    if (latest) return latest;
  }

  return null;
}

export async function checkPlanStatusForChat(input: {
  db: Db;
  client: AssistantHttpClient;
  clientId: string;
  conversationId?: string | null;
  traceId?: string | null;
  planPublicBase?: string;
  fallbackToClientLatest?: boolean;
}): Promise<{
  reply: string;
  found: boolean;
  skillCalls: string[];
  plan: typeof assistantPlans.$inferSelect | null;
  ticket_status: string | null;
  reservation_status: string | null;
}> {
  const skillCalls: string[] = [];
  const plan = await findLatestPlanForConversation(input.db, {
    clientId: input.clientId,
    conversationId: input.conversationId,
    traceId: input.traceId,
    fallbackToClientLatest: input.fallbackToClientLatest,
  });

  if (!plan || (!plan.reservationId && !plan.ticketOrderId)) {
    return {
      reply: "你还没在方案页发起订位。要订的话请先选一套方案，在方案页点按钮。",
      found: false,
      skillCalls,
      plan: plan ?? null,
      ticket_status: null,
      reservation_status: null,
    };
  }

  const selected = plan.selectedOption as DatePlanOption | null;
  if (!selected) {
    return {
      reply: "你还没在方案页发起订位。要订的话请先选一套方案，在方案页点按钮。",
      found: false,
      skillCalls,
      plan,
      ticket_status: null,
      reservation_status: null,
    };
  }

  if (plan.reservationId) skillCalls.push("get_reservation_status");
  if (plan.ticketOrderId) skillCalls.push("get_ticket_status");

  const refreshed = await refreshPlanStatuses({
    client: input.client,
    restaurantAgentId: selected.restaurant_agent_id,
    cinemaAgentId: selected.cinema_agent_id,
    reservationId: plan.reservationId,
    ticketOrderId: plan.ticketOrderId,
  });

  const parts: string[] = ["先说结论："];
  if (refreshed.reservation_status) {
    parts.push(`订位状态是「${statusToZh(refreshed.reservation_status)}」。`);
  }
  if (refreshed.ticket_status) {
    parts.push(`影票状态是「${statusToZh(refreshed.ticket_status)}」。`);
  }
  if (!refreshed.reservation_status && !refreshed.ticket_status) {
    parts.push("暂时没查到最新状态，稍后再试一次。");
  } else if (
    refreshed.reservation_status === "pending_confirm" ||
    refreshed.ticket_status === "pending_confirm"
  ) {
    parts.push("还需要你在确认链接里点一下确认。");
  }

  return {
    reply: parts.join(""),
    found: true,
    skillCalls,
    plan,
    ticket_status: refreshed.ticket_status,
    reservation_status: refreshed.reservation_status,
  };
}

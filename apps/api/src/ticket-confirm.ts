/**
 * 真人确认出票 / 退票 / 改签接口 —— 不在外部能力白名单里。
 * 只认确认链接里的令牌。
 */

import type { Db } from "@agent-code/db";
import { generateQrPng } from "@agent-code/qr";
import type { FastifyInstance } from "fastify";

import {
  applyExchangeByActionToken,
  applyRefundByActionToken,
  cancelPendingActionByToken,
  loadOrderByActionToken,
} from "./cinema-refund-exchange";
import {
  cancelTicketOrderByToken,
  confirmTicketOrderByToken,
  loadTicketOrderByConfirmToken,
  loadTicketOrderDetailById,
  ticketConfirmGetError,
} from "./cinema-tickets";

export type TicketConfirmOptions = {
  db: Db;
  now?: () => Date;
};

function maskPhone(phone: string | null | undefined): string {
  return (phone ?? "").replace(/(1\d{2})\d{4}(\d{4})/, "$1****$2");
}

function yuan(cents: number): string {
  const v = cents / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

/** 退票 / 改签链接：做完或撤回后仍能看到结果 */
function actionOutcome(order: {
  status: string;
  pendingAction: string | null;
  exchangeToOrderId: string | null;
}): "pending" | "refunded" | "exchanged" | "withdrawn" {
  if (order.pendingAction) return "pending";
  if (order.status === "refunded") return order.exchangeToOrderId ? "exchanged" : "refunded";
  return "withdrawn";
}

export function registerTicketConfirmRoutes(
  app: FastifyInstance,
  options: TicketConfirmOptions,
): void {
  const { db } = options;
  const now = options.now ?? (() => new Date());

  app.get<{ Params: { token: string } }>(
    "/api/tickets/confirm/:token",
    {
      schema: {
        params: {
          type: "object",
          required: ["token"],
          additionalProperties: false,
          properties: { token: { type: "string", minLength: 8, maxLength: 200 } },
        },
      },
    },
    async (request, reply) => {
      // 先查出票令牌，再查退/改动作令牌
      const loaded = await loadTicketOrderByConfirmToken(db, request.params.token, now());
      if (loaded.ok) {
        const { view } = loaded;
        const row = view.order;
        const body: Record<string, unknown> = {
          order_id: row.id,
          status: row.status,
          cinema_name: view.cinemaName,
          film_title: view.filmTitle,
          rating_note: view.ratingNote,
          hall_name: view.hallName,
          language: view.language,
          format: view.format,
          starts_at: view.startsAt.toISOString(),
          ends_at: view.endsAt.toISOString(),
          seats: row.seats,
          seat_count: row.seatCount,
          line_items: row.lineItems ?? [],
          total_cents: row.totalCents,
          contact_name: row.contactName,
          contact_phone: maskPhone(row.contactPhone),
          note: "用虚拟币付，不是真钱",
          confirm_kind: "issue",
        };
        if (row.status === "issued" && row.pickupCode) {
          body.pickup_code = row.pickupCode;
          const png = await generateQrPng(row.pickupCode);
          body.pickup_qr_data_url = `data:image/png;base64,${png.toString("base64")}`;
        }
        return body;
      }

      const actionOrder = await loadOrderByActionToken(db, request.params.token);
      if (actionOrder) {
        const detail = await loadTicketOrderDetailById(db, actionOrder.id);
        const outcome = actionOutcome(actionOrder);
        const kind =
          actionOrder.pendingAction ??
          (outcome === "exchanged" ? "exchange" : outcome === "refunded" ? "refund" : "refund");
        const paid = actionOrder.paymentStatus === "paid_virtual";
        const refundNote = paid
          ? `确认后退票释放座位，票款 ¥${yuan(actionOrder.totalCents)} 退回你的虚拟钱包（不是真钱）`
          : "确认后退票释放座位、取票码作废；这张票还没付款，不涉及退钱";
        const doneNote =
          outcome === "refunded"
            ? paid
              ? `已退票，票款 ¥${yuan(actionOrder.totalCents)} 退回虚拟钱包`
              : "已退票，座位已释放（这张票没付过款，不涉及退钱）"
            : outcome === "exchanged"
              ? "已改签，旧票作废，新票已出"
              : outcome === "withdrawn"
                ? "已撤回申请，原票仍然有效"
                : null;
        reply.code(200).send({
          order_id: actionOrder.id,
          status: actionOrder.status,
          pending_action: actionOrder.pendingAction,
          action_outcome: outcome,
          cinema_name: detail?.cinemaName ?? "",
          film_title: detail?.filmTitle ?? "",
          hall_name: detail?.hallName ?? "",
          language: detail?.language ?? "",
          format: detail?.format ?? "",
          starts_at: detail?.startsAt.toISOString() ?? null,
          ends_at: detail?.endsAt.toISOString() ?? null,
          seats: actionOrder.seats,
          seat_count: actionOrder.seatCount,
          line_items: actionOrder.lineItems ?? [],
          total_cents: actionOrder.totalCents,
          payment_status: actionOrder.paymentStatus,
          refund_cents: paid && outcome === "refunded" ? actionOrder.totalCents : 0,
          contact_name: actionOrder.contactName,
          contact_phone: maskPhone(actionOrder.contactPhone),
          exchange_to_order_id: actionOrder.exchangeToOrderId,
          note:
            doneNote ??
            (kind === "refund" ? refundNote : "确认后旧票作废、新票出票（差价不收不退）"),
          confirm_kind: kind,
        });
        return;
      }

      const error = ticketConfirmGetError(loaded.reason);
      reply.code(error.status).send(error.body);
    },
  );

  app.post<{ Params: { token: string }; Body: { action?: string } }>(
    "/api/tickets/confirm/:token",
    {
      schema: {
        params: {
          type: "object",
          required: ["token"],
          additionalProperties: false,
          properties: { token: { type: "string", minLength: 8, maxLength: 200 } },
        },
        body: {
          type: "object",
          required: ["action"],
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["confirm", "cancel"] },
          },
        },
      },
    },
    async (request, reply) => {
      const action = request.body.action;
      const actionOrder = await loadOrderByActionToken(db, request.params.token);
      if (actionOrder && !actionOrder.pendingAction) {
        // 已经做完或撤回：同一链接再点不会重复执行
        reply.code(409).send({
          error: "action_already_done",
          status: actionOrder.status,
          message: "这一步已经处理过了，不会重复操作",
          action_outcome: actionOutcome(actionOrder),
        });
        return;
      }
      if (actionOrder?.pendingAction === "refund") {
        const outcome =
          action === "confirm"
            ? await applyRefundByActionToken(db, request.params.token, now())
            : await cancelPendingActionByToken(db, request.params.token, now());
        reply.code(outcome.status).send(outcome.body);
        return;
      }
      if (actionOrder?.pendingAction === "exchange") {
        const outcome =
          action === "confirm"
            ? await applyExchangeByActionToken(db, request.params.token, now())
            : await cancelPendingActionByToken(db, request.params.token, now());
        reply.code(outcome.status).send(outcome.body);
        return;
      }

      const outcome =
        action === "confirm"
          ? await confirmTicketOrderByToken(db, request.params.token, now())
          : await cancelTicketOrderByToken(db, request.params.token, now());
      reply.code(outcome.status).send(outcome.body);
    },
  );
}

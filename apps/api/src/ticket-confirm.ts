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
  ticketConfirmGetError,
} from "./cinema-tickets";

export type TicketConfirmOptions = {
  db: Db;
  now?: () => Date;
};

function maskPhone(phone: string): string {
  return phone.replace(/(1\d{2})\d{4}(\d{4})/, "$1****$2");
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
          note: "演示用：可用虚拟币支付，不是真钱",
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
        reply.code(200).send({
          order_id: actionOrder.id,
          status: actionOrder.status,
          pending_action: actionOrder.pendingAction,
          seats: actionOrder.seats,
          seat_count: actionOrder.seatCount,
          line_items: actionOrder.lineItems ?? [],
          total_cents: actionOrder.totalCents,
          exchange_to_order_id: actionOrder.exchangeToOrderId,
          note:
            actionOrder.pendingAction === "refund"
              ? "确认退票后座位释放、取票码作废（演示不退款）"
              : "确认改签后旧票作废、新票出票（差价不收不退）",
          confirm_kind: actionOrder.pendingAction,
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

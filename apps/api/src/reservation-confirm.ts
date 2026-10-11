/**
 * 真人确认订位接口 —— 不在外部能力白名单里，也不接受外部凭证当确认依据。
 * 只认确认链接里的令牌。
 */

import { restaurants, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { tokenLookupErrorResponse } from "./human-confirm";
import {
  applyReservationCancelByActionToken,
  dismissReservationCancelByActionToken,
  loadReservationByActionToken,
} from "./reservation-cancel";
import {
  cancelReservationByToken,
  confirmReservationByToken,
  loadReservationByConfirmToken,
} from "./reservations";

export type ReservationConfirmOptions = {
  db: Db;
  now?: () => Date;
};

function maskPhone(phone: string | null | undefined): string {
  return (phone ?? "").replace(/(1\d{2})\d{4}(\d{4})/, "$1****$2");
}

export function registerReservationConfirmRoutes(
  app: FastifyInstance,
  options: ReservationConfirmOptions,
): void {
  const { db } = options;
  const now = options.now ?? (() => new Date());

  app.get<{ Params: { token: string } }>(
    "/api/reservations/confirm/:token",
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
      const actionRow = await loadReservationByActionToken(db, request.params.token);
      if (actionRow) {
        const [restaurant] = await db
          .select({ name: restaurants.name })
          .from(restaurants)
          .where(eq(restaurants.id, actionRow.restaurantId))
          .limit(1);
        return {
          reservation_id: actionRow.id,
          status: actionRow.status,
          restaurant_name: restaurant?.name ?? "",
          reserved_for: actionRow.reservedFor.toISOString(),
          party_size: actionRow.partySize,
          contact_name: actionRow.contactName,
          contact_phone: maskPhone(actionRow.contactPhone),
          note: actionRow.note,
          pending_action: actionRow.pendingAction,
          confirm_kind: "cancel",
          // 已处理过的取消链接：显示结果，不再给按钮
          action_outcome: actionRow.pendingAction
            ? "pending"
            : actionRow.status === "cancelled"
              ? "cancelled"
              : "kept",
        };
      }

      const loaded = await loadReservationByConfirmToken(db, request.params.token, now());
      if (!loaded.ok) {
        const error = tokenLookupErrorResponse(loaded.reason, {
          notFound: "reservation_not_found",
          expired: "reservation_expired",
        });
        reply.code(error.status).send(error.body);
        return;
      }

      const row = loaded.reservation;
      return {
        reservation_id: row.id,
        status: row.status,
        restaurant_name: loaded.restaurantName,
        reserved_for: row.reservedFor.toISOString(),
        party_size: row.partySize,
        contact_name: row.contactName,
        contact_phone: maskPhone(row.contactPhone),
        note: row.note,
      };
    },
  );

  app.post<{ Params: { token: string }; Body: { action?: string } }>(
    "/api/reservations/confirm/:token",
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
      const actionRow = await loadReservationByActionToken(db, request.params.token);
      if (actionRow && actionRow.pendingAction === "cancel") {
        const outcome =
          request.body.action === "confirm"
            ? await applyReservationCancelByActionToken(db, request.params.token, now())
            : await dismissReservationCancelByActionToken(db, request.params.token, now());
        reply.code(outcome.status).send(outcome.body);
        return;
      }
      if (actionRow) {
        reply.code(409).send({
          error: "action_already_done",
          status: actionRow.status,
          message: "这一步已经处理过了，不会重复操作",
        });
        return;
      }

      const action = request.body.action;
      const outcome =
        action === "confirm"
          ? await confirmReservationByToken(db, request.params.token, now())
          : await cancelReservationByToken(db, request.params.token, now());
      reply.code(outcome.status).send(outcome.body);
    },
  );
}

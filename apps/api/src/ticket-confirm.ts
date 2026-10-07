/**
 * 真人确认出票接口 —— 不在外部能力白名单里，也不接受外部凭证当确认依据。
 * 只认确认链接里的令牌。镜像订位确认 API 形状。
 */

import type { Db } from "@agent-code/db";
import { generateQrPng } from "@agent-code/qr";
import type { FastifyInstance } from "fastify";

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
      const loaded = await loadTicketOrderByConfirmToken(db, request.params.token, now());
      if (!loaded.ok) {
        const error = ticketConfirmGetError(loaded.reason);
        reply.code(error.status).send(error.body);
        return;
      }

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
        note: "演示用，不收费",
      };
      if (row.status === "issued" && row.pickupCode) {
        body.pickup_code = row.pickupCode;
        // C19e：二维码只放取票码，不放个人信息
        const png = await generateQrPng(row.pickupCode);
        body.pickup_qr_data_url = `data:image/png;base64,${png.toString("base64")}`;
      }
      return body;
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
      const outcome =
        action === "confirm"
          ? await confirmTicketOrderByToken(db, request.params.token, now())
          : await cancelTicketOrderByToken(db, request.params.token, now());
      reply.code(outcome.status).send(outcome.body);
    },
  );
}

import type { Db } from "@agent-code/db";
import type { FastifyInstance } from "fastify";

import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";
import { beijingYmd, parseYmd } from "./beijing-time";
import { adminCancelReservation, listReservationsForAdmin } from "./reservations";

export function registerAdminReservationOnScope(scope: FastifyInstance, db: Db): void {
  scope.get<{ Querystring: { date?: string } }>(
    "/reservations",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
        },
      },
    },
    async (request) => {
      const ymd = parseYmd(request.query.date ?? "") ?? beijingYmd();
      const rows = await listReservationsForAdmin(db, DEFAULT_SEED_RESTAURANT_ID, ymd);
      return { date: ymd, timezone: "UTC+8", reservations: rows };
    },
  );

  scope.post<{ Params: { id: string } }>(
    "/reservations/:id/cancel",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (request, reply) => {
      const outcome = await adminCancelReservation(db, request.params.id);
      reply.code(outcome.status).send(outcome.body);
    },
  );
}

/**
 * 商家后台「影院」Tab：场次座位占用一览 + 影票订单列表 / 取消已出票。
 * 不做影片 / 场次 CRUD。
 */

import {
  cinemas,
  films,
  halls,
  showtimes,
  ticketOrders,
  type Db,
} from "@agent-code/db";
import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { beijingDayUtcRange, beijingYmd, parseYmd } from "./beijing-time";
import {
  computeShowEndsAt,
  DEFAULT_TRAILER_MINUTES,
} from "./cinema-schedule";
import {
  adminCancelIssuedTicket,
  expirePendingTicketOrders,
  loadOccupiedSeatsFromOrders,
} from "./cinema-tickets";

/** 种子演示影城 */
export const DEFAULT_SEED_CINEMA_ID = "a1000000-0000-4000-8000-000000000001";

function maskContactPhone(phone: string): string {
  return phone.replace(/(1\d{2})\d{4}(\d{4})/, "$1****$2");
}

export async function listShowtimesForAdmin(
  db: Db,
  cinemaId: string,
  ymd: string,
  now: Date = new Date(),
): Promise<Array<Record<string, unknown>>> {
  await expirePendingTicketOrders(db, { cinemaId }, now);
  const { start, end } = beijingDayUtcRange(ymd);

  const rows = await db
    .select({
      id: showtimes.id,
      filmTitle: films.title,
      durationMinutes: films.durationMinutes,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      priceCents: showtimes.priceCents,
      isOnSale: showtimes.isOnSale,
      language: showtimes.language,
      format: showtimes.format,
      rowCount: halls.rowCount,
      seatsPerRow: halls.seatsPerRow,
      blockedSeats: halls.blockedSeats,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(showtimes)
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .innerJoin(cinemas, eq(cinemas.id, halls.cinemaId))
    .where(
      and(
        eq(halls.cinemaId, cinemaId),
        gte(showtimes.startsAt, start),
        lt(showtimes.startsAt, end),
      ),
    )
    .orderBy(asc(showtimes.startsAt));

  const result: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const occupied = await loadOccupiedSeatsFromOrders(db, row.id, now);
    const blocked = new Set((row.blockedSeats ?? []).map((s) => s.toUpperCase()));
    const capacity = row.rowCount * row.seatsPerRow - blocked.size;
    const sold = occupied.sold.size;
    const held = occupied.held.size;
    const remaining = Math.max(0, capacity - sold - held);
    const endsAt = computeShowEndsAt(
      row.startsAt,
      row.durationMinutes,
      row.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
    );
    result.push({
      id: row.id,
      film_title: row.filmTitle,
      hall_name: row.hallName,
      language: row.language,
      format: row.format,
      starts_at: row.startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      price_cents: row.priceCents,
      is_on_sale: row.isOnSale,
      sold,
      held,
      remaining,
      capacity,
    });
  }
  return result;
}

export async function listTicketOrdersForAdmin(
  db: Db,
  cinemaId: string,
  ymd: string,
  now: Date = new Date(),
): Promise<Array<Record<string, unknown>>> {
  await expirePendingTicketOrders(db, { cinemaId }, now);
  const { start, end } = beijingDayUtcRange(ymd);

  const rows = await db
    .select({
      order: ticketOrders,
      filmTitle: films.title,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
    })
    .from(ticketOrders)
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(
      and(
        eq(ticketOrders.cinemaId, cinemaId),
        gte(showtimes.startsAt, start),
        lt(showtimes.startsAt, end),
      ),
    )
    .orderBy(desc(ticketOrders.createdAt));

  return rows.map(({ order, filmTitle, hallName, startsAt }) => ({
    id: order.id,
    status: order.status,
    showtime_id: order.showtimeId,
    film_title: filmTitle,
    hall_name: hallName,
    starts_at: startsAt.toISOString(),
    seats: order.seats,
    seat_count: order.seatCount,
    total_cents: order.totalCents,
    contact_name: order.contactName,
    contact_phone: maskContactPhone(order.contactPhone),
    source_client_id: order.sourceClientId,
    pickup_code: order.status === "issued" ? order.pickupCode : null,
    created_at: order.createdAt.toISOString(),
  }));
}

export function registerAdminCinemaOnScope(scope: FastifyInstance, db: Db): void {
  scope.get<{ Querystring: { date?: string } }>(
    "/cinema/showtimes",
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
      const [cinema] = await db
        .select({ id: cinemas.id, name: cinemas.name })
        .from(cinemas)
        .where(eq(cinemas.id, DEFAULT_SEED_CINEMA_ID))
        .limit(1);
      const rows = await listShowtimesForAdmin(db, DEFAULT_SEED_CINEMA_ID, ymd);
      return {
        date: ymd,
        timezone: "UTC+8",
        cinema_id: cinema?.id ?? DEFAULT_SEED_CINEMA_ID,
        cinema_name: cinema?.name ?? null,
        showtimes: rows,
      };
    },
  );

  scope.get<{ Querystring: { date?: string } }>(
    "/cinema/ticket-orders",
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
      const rows = await listTicketOrdersForAdmin(db, DEFAULT_SEED_CINEMA_ID, ymd);
      return { date: ymd, timezone: "UTC+8", ticket_orders: rows };
    },
  );

  scope.post<{ Params: { id: string } }>(
    "/cinema/ticket-orders/:id/cancel",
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
      const outcome = await adminCancelIssuedTicket(db, request.params.id);
      reply.code(outcome.status).send(outcome.body);
    },
  );
}

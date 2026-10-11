/**
 * 商家后台「影院」Tab：场次占用一览、影票订单、影片/场次排片（C19b）。
 * 排片 / 改价只在后台，要 ADMIN_TOKEN；不进外部能力注册表。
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
import { checkInByPickupCode, lookupTicketByPickupCode } from "./cinema-checkin";
import { parsePricingConfig, type CinemaPricingConfig } from "./cinema-pricing";
import { adminRefundIssuedTicket } from "./cinema-refund-exchange";
import {
  computeShowEndsAt,
  DEFAULT_TRAILER_MINUTES,
  isShowtimeFormat,
  isShowtimeLanguage,
} from "./cinema-schedule";
import {
  deleteShowtimeIfEmpty,
  validateAndCreateShowtime,
  validateAndUpdateShowtime,
} from "./cinema-scheduling";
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
    payment_status: order.paymentStatus,
    payment_label:
      order.paymentStatus === "paid_virtual"
        ? order.status === "refunded"
          ? "已退款（虚拟）"
          : order.status === "issued"
            ? "已付（虚拟）"
            : null
        : null,
    status_label: ticketOrderStatusLabel(order.status, order.paymentStatus),
    created_at: order.createdAt.toISOString(),
  }));
}

/** 后台订单列表的中文状态：出票状态 + 虚拟币付款情况 */
export function ticketOrderStatusLabel(status: string, paymentStatus: string | null): string {
  const base: Record<string, string> = {
    pending_confirm: "待顾客确认",
    issued: "已出票",
    cancelled: "已取消",
    expired: "已过期",
    refunded: "已退票",
  };
  const label = base[status] ?? "处理中";
  if (paymentStatus === "paid_virtual") {
    if (status === "issued") return `${label} · 已付（虚拟）`;
    if (status === "refunded") return `${label} · 已退款（虚拟）`;
  }
  if (status === "issued") return `${label} · 未付款`;
  return label;
}

function serializeFilm(row: typeof films.$inferSelect): Record<string, unknown> {
  return {
    id: row.id,
    title: row.title,
    duration_minutes: row.durationMinutes,
    genre_tags: row.genreTags,
    synopsis: row.synopsis,
    rating_note: row.ratingNote,
    is_showing: row.isShowing,
  };
}

export function registerAdminCinemaOnScope(scope: FastifyInstance, db: Db): void {
  const cinemaId = DEFAULT_SEED_CINEMA_ID;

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
        .where(eq(cinemas.id, cinemaId))
        .limit(1);
      const rows = await listShowtimesForAdmin(db, cinemaId, ymd);
      return {
        date: ymd,
        timezone: "UTC+8",
        cinema_id: cinema?.id ?? cinemaId,
        cinema_name: cinema?.name ?? null,
        showtimes: rows,
      };
    },
  );

  scope.get("/cinema/pricing", async () => {
    const [cinema] = await db
      .select({
        pricingConfig: cinemas.pricingConfig,
        stopSaleMinutesBefore: cinemas.stopSaleMinutesBefore,
        refundMinutesBefore: cinemas.refundMinutesBefore,
        trailerMinutes: cinemas.trailerMinutes,
        cleanupMinutes: cinemas.cleanupMinutes,
      })
      .from(cinemas)
      .where(eq(cinemas.id, cinemaId))
      .limit(1);
    return {
      pricing: parsePricingConfig(cinema?.pricingConfig),
      stop_sale_minutes_before: cinema?.stopSaleMinutesBefore ?? 15,
      refund_minutes_before: cinema?.refundMinutesBefore ?? 30,
      trailer_minutes: cinema?.trailerMinutes ?? 15,
      cleanup_minutes: cinema?.cleanupMinutes ?? 15,
    };
  });

  scope.put<{ Body: { pricing?: CinemaPricingConfig } }>(
    "/cinema/pricing",
    {
      schema: {
        body: {
          type: "object",
          required: ["pricing"],
          additionalProperties: false,
          properties: {
            pricing: { type: "object", additionalProperties: true },
          },
        },
      },
    },
    async (request, reply) => {
      const pricing = parsePricingConfig(request.body.pricing);
      const [row] = await db
        .update(cinemas)
        .set({ pricingConfig: pricing, updatedAt: new Date() })
        .where(eq(cinemas.id, cinemaId))
        .returning({ pricingConfig: cinemas.pricingConfig });
      if (!row) {
        reply.code(404).send({ error: "cinema_not_found" });
        return;
      }
      reply.code(200).send({ pricing: parsePricingConfig(row.pricingConfig) });
    },
  );

  scope.get("/cinema/halls", async () => {
    const rows = await db
      .select()
      .from(halls)
      .where(eq(halls.cinemaId, cinemaId))
      .orderBy(asc(halls.name));
    return {
      halls: rows.map((row) => ({
        id: row.id,
        name: row.name,
        row_count: row.rowCount,
        seats_per_row: row.seatsPerRow,
        blocked_seats: row.blockedSeats,
        supported_formats: row.supportedFormats,
      })),
    };
  });

  scope.get("/cinema/films", async () => {
    const rows = await db.select().from(films).orderBy(asc(films.title));
    return { films: rows.map(serializeFilm) };
  });

  scope.post<{
    Body: {
      title?: string;
      duration_minutes?: number;
      genre_tags?: string[];
      synopsis?: string;
      rating_note?: string;
      is_showing?: boolean;
    };
  }>(
    "/cinema/films",
    {
      schema: {
        body: {
          type: "object",
          required: ["title", "duration_minutes"],
          additionalProperties: false,
          properties: {
            title: { type: "string", minLength: 1, maxLength: 80 },
            duration_minutes: { type: "integer", minimum: 1, maximum: 600 },
            genre_tags: { type: "array", items: { type: "string" }, maxItems: 10 },
            synopsis: { type: "string", maxLength: 500 },
            rating_note: { type: "string", maxLength: 80 },
            is_showing: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const [row] = await db
        .insert(films)
        .values({
          title: body.title!.trim(),
          durationMinutes: body.duration_minutes!,
          genreTags: body.genre_tags ?? [],
          synopsis: body.synopsis ?? "",
          ratingNote: body.rating_note ?? "",
          isShowing: body.is_showing ?? true,
        })
        .returning();
      reply.code(201).send(serializeFilm(row!));
    },
  );

  scope.patch<{
    Params: { id: string };
    Body: {
      title?: string;
      duration_minutes?: number;
      genre_tags?: string[];
      synopsis?: string;
      rating_note?: string;
      is_showing?: boolean;
    };
  }>(
    "/cinema/films/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            title: { type: "string", minLength: 1, maxLength: 80 },
            duration_minutes: { type: "integer", minimum: 1, maximum: 600 },
            genre_tags: { type: "array", items: { type: "string" }, maxItems: 10 },
            synopsis: { type: "string", maxLength: 500 },
            rating_note: { type: "string", maxLength: 80 },
            is_showing: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const [existing] = await db
        .select()
        .from(films)
        .where(eq(films.id, request.params.id))
        .limit(1);
      if (!existing) {
        reply.code(404).send({ error: "film_not_found" });
        return;
      }
      const [row] = await db
        .update(films)
        .set({
          title: body.title?.trim() ?? existing.title,
          durationMinutes: body.duration_minutes ?? existing.durationMinutes,
          genreTags: body.genre_tags ?? existing.genreTags,
          synopsis: body.synopsis ?? existing.synopsis,
          ratingNote: body.rating_note ?? existing.ratingNote,
          isShowing: body.is_showing ?? existing.isShowing,
          updatedAt: new Date(),
        })
        .where(eq(films.id, request.params.id))
        .returning();
      reply.code(200).send(serializeFilm(row!));
    },
  );

  /** 下架：不真删；未来无人买的场次外部会因 is_showing=false 查不到 */
  scope.post<{ Params: { id: string } }>(
    "/cinema/films/:id/delist",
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
      const [row] = await db
        .update(films)
        .set({ isShowing: false, updatedAt: new Date() })
        .where(eq(films.id, request.params.id))
        .returning();
      if (!row) {
        reply.code(404).send({ error: "film_not_found" });
        return;
      }
      reply.code(200).send(serializeFilm(row));
    },
  );

  scope.post<{
    Body: {
      film_id?: string;
      hall_id?: string;
      starts_at?: string;
      price_cents?: number;
      language?: string;
      format?: string;
      is_on_sale?: boolean;
    };
  }>(
    "/cinema/showtimes",
    {
      schema: {
        body: {
          type: "object",
          required: ["film_id", "hall_id", "starts_at", "price_cents", "language", "format"],
          additionalProperties: false,
          properties: {
            film_id: { type: "string", format: "uuid" },
            hall_id: { type: "string", format: "uuid" },
            starts_at: { type: "string", minLength: 1 },
            price_cents: { type: "integer", minimum: 0 },
            language: { type: "string", enum: ["mandarin", "original"] },
            format: { type: "string", enum: ["2D", "3D", "IMAX"] },
            is_on_sale: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const startsAt = new Date(body.starts_at!);
      if (!isShowtimeLanguage(body.language) || !isShowtimeFormat(body.format)) {
        reply.code(400).send({ error: "invalid_arguments" });
        return;
      }
      const outcome = await validateAndCreateShowtime(db, cinemaId, {
        filmId: body.film_id!,
        hallId: body.hall_id!,
        startsAt,
        priceCents: body.price_cents!,
        language: body.language,
        format: body.format,
        isOnSale: body.is_on_sale,
      });
      if (!outcome.ok) {
        reply.code(outcome.error.status).send(outcome.error.body);
        return;
      }
      const [extra] = await db
        .select({
          filmTitle: films.title,
          durationMinutes: films.durationMinutes,
          hallName: halls.name,
          trailerMinutes: cinemas.trailerMinutes,
        })
        .from(showtimes)
        .innerJoin(films, eq(films.id, showtimes.filmId))
        .innerJoin(halls, eq(halls.id, showtimes.hallId))
        .innerJoin(cinemas, eq(cinemas.id, halls.cinemaId))
        .where(eq(showtimes.id, outcome.row.id))
        .limit(1);
      const endsAt = computeShowEndsAt(
        outcome.row.startsAt,
        extra!.durationMinutes,
        extra!.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
      );
      reply.code(201).send({
        id: outcome.row.id,
        film_id: outcome.row.filmId,
        film_title: extra!.filmTitle,
        hall_id: outcome.row.hallId,
        hall_name: extra!.hallName,
        language: outcome.row.language,
        format: outcome.row.format,
        starts_at: outcome.row.startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        price_cents: outcome.row.priceCents,
        is_on_sale: outcome.row.isOnSale,
      });
    },
  );

  scope.patch<{
    Params: { id: string };
    Body: {
      film_id?: string;
      hall_id?: string;
      starts_at?: string;
      price_cents?: number;
      language?: string;
      format?: string;
      is_on_sale?: boolean;
    };
  }>(
    "/cinema/showtimes/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            film_id: { type: "string", format: "uuid" },
            hall_id: { type: "string", format: "uuid" },
            starts_at: { type: "string", minLength: 1 },
            price_cents: { type: "integer", minimum: 0 },
            language: { type: "string", enum: ["mandarin", "original"] },
            format: { type: "string", enum: ["2D", "3D", "IMAX"] },
            is_on_sale: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const patch: Parameters<typeof validateAndUpdateShowtime>[3] = {};
      if (body.film_id) patch.filmId = body.film_id;
      if (body.hall_id) patch.hallId = body.hall_id;
      if (body.starts_at) patch.startsAt = new Date(body.starts_at);
      if (body.price_cents !== undefined) patch.priceCents = body.price_cents;
      if (body.language !== undefined) {
        if (!isShowtimeLanguage(body.language)) {
          reply.code(400).send({ error: "invalid_arguments" });
          return;
        }
        patch.language = body.language;
      }
      if (body.format !== undefined) {
        if (!isShowtimeFormat(body.format)) {
          reply.code(400).send({ error: "invalid_arguments" });
          return;
        }
        patch.format = body.format;
      }
      if (body.is_on_sale !== undefined) patch.isOnSale = body.is_on_sale;

      const outcome = await validateAndUpdateShowtime(db, cinemaId, request.params.id, patch);
      if (!outcome.ok) {
        reply.code(outcome.error.status).send(outcome.error.body);
        return;
      }
      reply.code(200).send({
        id: outcome.row.id,
        film_id: outcome.row.filmId,
        hall_id: outcome.row.hallId,
        language: outcome.row.language,
        format: outcome.row.format,
        starts_at: outcome.row.startsAt.toISOString(),
        price_cents: outcome.row.priceCents,
        is_on_sale: outcome.row.isOnSale,
      });
    },
  );

  scope.post<{ Params: { id: string } }>(
    "/cinema/showtimes/:id/stop-sale",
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
      const outcome = await validateAndUpdateShowtime(db, cinemaId, request.params.id, {
        isOnSale: false,
      });
      if (!outcome.ok) {
        reply.code(outcome.error.status).send(outcome.error.body);
        return;
      }
      reply.code(200).send({ id: outcome.row.id, is_on_sale: false });
    },
  );

  scope.delete<{ Params: { id: string } }>(
    "/cinema/showtimes/:id",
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
      const outcome = await deleteShowtimeIfEmpty(db, cinemaId, request.params.id);
      if (!outcome.ok) {
        reply.code(outcome.error.status).send(outcome.error.body);
        return;
      }
      reply.code(200).send({ ok: true });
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
      const rows = await listTicketOrdersForAdmin(db, cinemaId, ymd);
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

  /** 商家直接退票（无需顾客确认） */
  scope.post<{ Params: { id: string } }>(
    "/cinema/ticket-orders/:id/refund",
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
      const outcome = await adminRefundIssuedTicket(db, request.params.id);
      reply.code(outcome.status).send(outcome.body);
    },
  );

  /** 检票：按取票码查询（扫码枪 = 往输入框打字） */
  scope.get<{ Querystring: { pickup_code?: string } }>(
    "/cinema/checkin",
    {
      schema: {
        querystring: {
          type: "object",
          required: ["pickup_code"],
          additionalProperties: false,
          properties: {
            pickup_code: { type: "string", minLength: 6, maxLength: 6 },
          },
        },
      },
    },
    async (request, reply) => {
      const outcome = await lookupTicketByPickupCode(
        db,
        cinemaId,
        String(request.query.pickup_code ?? ""),
      );
      reply.code(outcome.status).send(outcome.body);
    },
  );

  scope.post<{ Body: { pickup_code?: string } }>(
    "/cinema/checkin",
    {
      schema: {
        body: {
          type: "object",
          required: ["pickup_code"],
          additionalProperties: false,
          properties: {
            pickup_code: { type: "string", minLength: 6, maxLength: 6 },
          },
        },
      },
    },
    async (request, reply) => {
      const outcome = await checkInByPickupCode(
        db,
        cinemaId,
        String(request.body.pickup_code ?? ""),
      );
      reply.code(outcome.status).send(outcome.body);
    },
  );
}

/**
 * 入场检票核销（C19e）。仅后台 ADMIN_TOKEN；不进外部能力注册表。
 * 窗口：开场前 30 分钟 → 散场。
 */

import {
  cinemas,
  films,
  halls,
  showtimes,
  ticketOrders,
  type Db,
  type TicketLineItem,
} from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import {
  computeShowEndsAt,
  DEFAULT_TRAILER_MINUTES,
} from "./cinema-schedule";

const CHECKIN_OPEN_BEFORE_MS = 30 * 60 * 1000;

export async function lookupTicketByPickupCode(
  db: Db,
  cinemaId: string,
  pickupCode: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const code = pickupCode.trim();
  if (!/^\d{6}$/.test(code)) {
    return { status: 400, body: { error: "invalid_pickup_code" } };
  }

  const [row] = await db
    .select({
      order: ticketOrders,
      filmTitle: films.title,
      durationMinutes: films.durationMinutes,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      language: showtimes.language,
      format: showtimes.format,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(ticketOrders)
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .innerJoin(cinemas, eq(cinemas.id, ticketOrders.cinemaId))
    .where(and(eq(ticketOrders.cinemaId, cinemaId), eq(ticketOrders.pickupCode, code)))
    .limit(1);

  if (!row) {
    return { status: 404, body: { error: "ticket_not_found" } };
  }

  const endsAt = computeShowEndsAt(
    row.startsAt,
    row.durationMinutes,
    row.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
  );
  const lineItems = (row.order.lineItems ?? []) as TicketLineItem[];
  const idCheckTypes = lineItems
    .filter((i) => i.ticket_type === "student" || i.ticket_type === "child")
    .map((i) => i.ticket_type);

  return {
    status: 200,
    body: {
      order_id: row.order.id,
      status: row.order.status,
      pickup_code: code,
      film_title: row.filmTitle,
      hall_name: row.hallName,
      language: row.language,
      format: row.format,
      starts_at: row.startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      seats: row.order.seats,
      line_items: lineItems,
      id_check_required: idCheckTypes.length > 0,
      id_check_types: idCheckTypes,
      checked_in_at: row.order.checkedInAt?.toISOString() ?? null,
      window: {
        opens_at: new Date(row.startsAt.getTime() - CHECKIN_OPEN_BEFORE_MS).toISOString(),
        closes_at: endsAt.toISOString(),
      },
      now: now.toISOString(),
    },
  };
}

export async function checkInByPickupCode(
  db: Db,
  cinemaId: string,
  pickupCode: string,
  now: Date = new Date(),
  source = "admin",
): Promise<{ status: number; body: Record<string, unknown> }> {
  const looked = await lookupTicketByPickupCode(db, cinemaId, pickupCode, now);
  if (looked.status !== 200) {
    return looked;
  }

  const body = looked.body;
  const status = String(body.status);

  if (status === "refunded" || status === "cancelled" || status === "expired") {
    return { status: 409, body: { error: "ticket_not_valid", status } };
  }
  if (status !== "issued") {
    return { status: 409, body: { error: "ticket_not_issued", status } };
  }
  if (body.checked_in_at) {
    return {
      status: 409,
      body: {
        error: "already_checked_in",
        message: `已检过（${body.checked_in_at}）`,
        checked_in_at: body.checked_in_at,
      },
    };
  }

  const opensAt = new Date(String(body.window && (body.window as { opens_at: string }).opens_at));
  const closesAt = new Date(String(body.window && (body.window as { closes_at: string }).closes_at));
  if (now.getTime() < opensAt.getTime()) {
    return {
      status: 400,
      body: { error: "checkin_too_early", message: "还没到检票时间（开场前 30 分钟起）" },
    };
  }
  if (now.getTime() > closesAt.getTime()) {
    return {
      status: 400,
      body: { error: "checkin_too_late", message: "已散场，不能核销" },
    };
  }

  const orderId = String(body.order_id);
  const [updated] = await db
    .update(ticketOrders)
    .set({
      checkedInAt: now,
      checkedInSource: source,
      updatedAt: now,
    })
    .where(and(eq(ticketOrders.id, orderId), eq(ticketOrders.status, "issued")))
    .returning();

  if (!updated?.checkedInAt) {
    return { status: 409, body: { error: "checkin_failed" } };
  }

  return {
    status: 200,
    body: {
      order_id: updated.id,
      pickup_code: pickupCode.trim(),
      checked_in_at: updated.checkedInAt.toISOString(),
      checked_in_source: updated.checkedInSource,
      ok: true,
    },
  };
}

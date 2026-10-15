/**
 * 影票锁座 / 出票（C18d）。
 * 防超卖：事务内对 showtime 行 FOR UPDATE，再检查座位与 pending_confirm/issued 重叠；
 * issued 座位永久占用，cancelled/expired 释放。
 */

import { randomInt } from "node:crypto";

import {
  cinemas,
  films,
  halls,
  showtimes,
  ticketOrders,
  ticketSeats,
  type Db,
  type TicketLineItem,
  type TicketOrder,
} from "@agent-code/db";
import { and, eq, inArray, lt, sql } from "drizzle-orm";

import {
  buildLineItems,
  isTicketType,
  parsePricingConfig,
  sumLineItems,
  ticketTypeIdNote,
  type TicketType,
} from "./cinema-pricing";
import {
  computeShowEndsAt,
  DEFAULT_TRAILER_MINUTES,
} from "./cinema-schedule";
import {
  isStopSale,
  seatKindForLabel,
  validateCoupleSeats,
  wouldLeaveOrphanSeats,
} from "./cinema-seat-rules";
import {
  isSeatInHall,
  setOccupiedSeatsLoader,
  type OccupiedSeats,
} from "./cinema-seats";
import {
  applyIdempotentCancel,
  applyIdempotentConfirm,
  buildConfirmUrl,
  expiresInSeconds,
  generateConfirmToken,
  hashConfirmToken,
  pendingCutoff,
  TICKET_PENDING_TTL_MS,
  tokenLookupErrorResponse,
} from "./human-confirm";

export { TICKET_PENDING_TTL_MS } from "./human-confirm";

const TICKET_CONFIRM_ERRORS = {
  notFound: "ticket_order_not_found",
  expired: "ticket_order_expired",
} as const;

function normalizeSeats(seats: string[]): string[] {
  return seats.map((s) => s.trim().toUpperCase());
}

function generatePickupCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function maskPhone(phone: string): string {
  return phone.replace(/(1\d{2})\d{4}(\d{4})/, "$1****$2");
}

/** 懒过期：超时的 pending_confirm → expired（读写时调用） */
export async function expirePendingTicketOrders(
  db: Db,
  scope?: { cinemaId?: string; showtimeId?: string; orderId?: string },
  now: Date = new Date(),
): Promise<string[]> {
  const cutoff = pendingCutoff(now, TICKET_PENDING_TTL_MS);
  const conditions = [
    eq(ticketOrders.status, "pending_confirm"),
    lt(ticketOrders.createdAt, cutoff),
  ];
  if (scope?.cinemaId) {
    conditions.push(eq(ticketOrders.cinemaId, scope.cinemaId));
  }
  if (scope?.showtimeId) {
    conditions.push(eq(ticketOrders.showtimeId, scope.showtimeId));
  }
  if (scope?.orderId) {
    conditions.push(eq(ticketOrders.id, scope.orderId));
  }

  const expired = await db
    .update(ticketOrders)
    .set({
      status: "expired",
      expiredAt: sql`(${ticketOrders.createdAt} + interval '10 minutes')`,
      updatedAt: now,
    })
    .where(and(...conditions))
    .returning({ id: ticketOrders.id, exchangeFromOrderId: ticketOrders.exchangeFromOrderId });

  // 改签锁座过期：清掉原票上的 pending_action，原票不变
  for (const row of expired) {
    // C25b：座位跟着状态一起释放，否则过期锁会一直占着座位
    await db
      .update(ticketSeats)
      .set({ active: false })
      .where(
        and(eq(ticketSeats.ticketOrderId, row.id), eq(ticketSeats.active, true)),
      );
    if (row.exchangeFromOrderId) {
      await db
        .update(ticketOrders)
        .set({
          pendingAction: null,
          actionTokenHash: null,
          exchangeToOrderId: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(ticketOrders.id, row.exchangeFromOrderId),
            eq(ticketOrders.pendingAction, "exchange"),
          ),
        );
    }
  }

  return expired.map((row) => row.id);
}

/** 某场次当前占用座位（held = pending_confirm，sold = issued） */
export async function loadOccupiedSeatsFromOrders(
  db: Db,
  showtimeId: string,
  now: Date = new Date(),
): Promise<OccupiedSeats> {
  await expirePendingTicketOrders(db, { showtimeId }, now);

  const rows = await db
    .select({
      seats: ticketOrders.seats,
      status: ticketOrders.status,
    })
    .from(ticketOrders)
    .where(
      and(
        eq(ticketOrders.showtimeId, showtimeId),
        inArray(ticketOrders.status, ["pending_confirm", "issued"]),
      ),
    );

  const held = new Set<string>();
  const sold = new Set<string>();
  for (const row of rows) {
    const target = row.status === "issued" ? sold : held;
    for (const seat of row.seats) {
      target.add(seat.toUpperCase());
    }
  }
  return { held, sold };
}

/** 注册座位图占用加载器（启动时调用一次） */
export function wireTicketOccupiedSeatsLoader(): void {
  setOccupiedSeatsLoader(loadOccupiedSeatsFromOrders);
}

function seatsOverlap(a: string[], b: Set<string>): boolean {
  return a.some((seat) => b.has(seat));
}

async function collectOccupyingSeats(
  db: Db,
  showtimeId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ seats: ticketOrders.seats })
    .from(ticketOrders)
    .where(
      and(
        eq(ticketOrders.showtimeId, showtimeId),
        inArray(ticketOrders.status, ["pending_confirm", "issued"]),
      ),
    );
  const occupied = new Set<string>();
  for (const row of rows) {
    for (const seat of row.seats) {
      occupied.add(seat.toUpperCase());
    }
  }
  return occupied;
}

export async function holdSeats(
  db: Db,
  input: {
    cinemaId: string;
    clientId: string;
    showtimeId: string;
    seats: string[];
    /** 与 seats 等长；缺省按普通票（adult） */
    ticketTypes?: string[];
    contactName: string;
    contactPhone: string;
    webBaseUrl: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  const seats = normalizeSeats(input.seats);

  if (seats.length < 1 || seats.length > 6) {
    return { status: 400, body: { error: "invalid_seat_count" } };
  }
  if (new Set(seats).size !== seats.length) {
    return { status: 400, body: { error: "duplicate_seats" } };
  }
  if (!input.contactName.trim() || !input.contactPhone.trim()) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  let ticketTypes: TicketType[];
  if (input.ticketTypes === undefined || input.ticketTypes.length === 0) {
    ticketTypes = seats.map(() => "adult");
  } else if (input.ticketTypes.length !== seats.length) {
    return { status: 400, body: { error: "invalid_ticket_types" } };
  } else {
    ticketTypes = [];
    for (const raw of input.ticketTypes) {
      if (!isTicketType(raw)) {
        return { status: 400, body: { error: "unknown_ticket_type", ticket_type: raw } };
      }
      ticketTypes.push(raw);
    }
  }

  const token = generateConfirmToken();
  const tokenHash = hashConfirmToken(token);
  const phone = input.contactPhone.trim();
  const name = input.contactName.trim();
  const seatsKey = [...seats].sort().join(",");

  try {
    const created = await db.transaction(async (tx) => {
      // 锁场次行，避免同场次座位并发超卖
      await tx.execute(sql`select id from showtimes where id = ${input.showtimeId} for update`);

      await expirePendingTicketOrders(tx as unknown as Db, { showtimeId: input.showtimeId }, now);

      // C21g 判重：同一调用方、同一场次、同样座位、未过期 pending → 返回原条
      // 字段：sourceClientId + showtimeId + seats（集合相等）+ status=pending_confirm
      const pendingSameShow = await tx
        .select()
        .from(ticketOrders)
        .where(
          and(
            eq(ticketOrders.showtimeId, input.showtimeId),
            eq(ticketOrders.sourceClientId, input.clientId),
            eq(ticketOrders.status, "pending_confirm"),
          ),
        );
      const existing = pendingSameShow.find((row) => {
        const key = [...(row.seats ?? [])].map((s) => s.toUpperCase()).sort().join(",");
        return key === seatsKey;
      });
      if (existing) {
        await tx
          .update(ticketOrders)
          .set({ confirmTokenHash: tokenHash, updatedAt: now })
          .where(eq(ticketOrders.id, existing.id));
        return {
          ok: true as const,
          row: { ...existing, confirmTokenHash: tokenHash },
          deduped: true as const,
        };
      }

      const [show] = await tx
        .select({
          id: showtimes.id,
          cinemaId: halls.cinemaId,
          startsAt: showtimes.startsAt,
          priceCents: showtimes.priceCents,
          isOnSale: showtimes.isOnSale,
          rowCount: halls.rowCount,
          seatsPerRow: halls.seatsPerRow,
          blockedSeats: halls.blockedSeats,
          couplePairs: halls.couplePairs,
          accessibleSeats: halls.accessibleSeats,
          pricingConfig: cinemas.pricingConfig,
          stopSaleMinutesBefore: cinemas.stopSaleMinutesBefore,
        })
        .from(showtimes)
        .innerJoin(halls, eq(halls.id, showtimes.hallId))
        .innerJoin(cinemas, eq(cinemas.id, halls.cinemaId))
        .where(eq(showtimes.id, input.showtimeId))
        .limit(1);

      if (!show || show.cinemaId !== input.cinemaId) {
        return { ok: false as const, error: "showtime_not_found", status: 404 };
      }
      if (!show.isOnSale) {
        return { ok: false as const, error: "showtime_not_on_sale", status: 409 };
      }
      if (show.startsAt.getTime() <= now.getTime()) {
        return { ok: false as const, error: "showtime_started", status: 409 };
      }
      if (isStopSale(show.startsAt, now, show.stopSaleMinutesBefore ?? 15)) {
        return {
          ok: false as const,
          error: "stop_sale",
          status: 400,
          message: `开场前 ${show.stopSaleMinutesBefore ?? 15} 分钟已停售`,
        };
      }

      for (const seat of seats) {
        if (!isSeatInHall(seat, show.rowCount, show.seatsPerRow, show.blockedSeats ?? [])) {
          return { ok: false as const, error: "seat_unavailable", status: 409 };
        }
      }

      const couplePairs = (show.couplePairs as string[][]) ?? [];
      const couple = validateCoupleSeats(seats, couplePairs);
      if (!couple.ok) {
        return {
          ok: false as const,
          error: couple.error,
          status: 400,
          message: couple.message,
        };
      }

      const occupied = await collectOccupyingSeats(tx as unknown as Db, input.showtimeId);
      if (seatsOverlap(seats, occupied)) {
        return { ok: false as const, error: "seat_held_or_sold", status: 409 };
      }

      const hallMeta = {
        rowCount: show.rowCount,
        seatsPerRow: show.seatsPerRow,
        blockedSeats: show.blockedSeats ?? [],
        couplePairs,
        accessibleSeats: show.accessibleSeats ?? [],
      };
      const orphan = wouldLeaveOrphanSeats(hallMeta, occupied, seats);
      if (orphan.orphan) {
        return {
          ok: false as const,
          error: "orphan_seat",
          status: 400,
          message: `不留孤座：将产生孤座 ${orphan.orphans.join(",")}`,
          orphans: orphan.orphans,
          suggestions: orphan.suggestions,
        };
      }

      // 服务端计价；忽略客户端任何价格字段
      const pricing = parsePricingConfig(show.pricingConfig);
      const lineItems = buildLineItems(
        seats,
        ticketTypes,
        show.priceCents,
        show.startsAt,
        pricing,
      );
      const totalCents = sumLineItems(lineItems);

      const [row] = await tx
        .insert(ticketOrders)
        .values({
          cinemaId: input.cinemaId,
          showtimeId: input.showtimeId,
          seats,
          seatCount: seats.length,
          totalCents,
          lineItems,
          contactName: name,
          contactPhone: phone,
          status: "pending_confirm",
          confirmTokenHash: tokenHash,
          sourceClientId: input.clientId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // C25b：同一事务里写占座明细。数据库用部分唯一索引兜底一座一票，
      // 撞了 23505 说明并发下有人刚好抢到同一个座 —— 交给外层转成 409 seat_taken。
      // 上面的 FOR UPDATE + 重叠检查保留（给出友好报错），唯一索引是最后防线。
      await tx.insert(ticketSeats).values(
        seats.map((seat) => ({
          ticketOrderId: row!.id,
          showtimeId: input.showtimeId,
          seat,
          active: true,
        })),
      );

      return { ok: true as const, row: row!, deduped: false as const };
    });

    if (!created.ok) {
      const body: Record<string, unknown> = { error: created.error };
      if ("message" in created && created.message) body.message = created.message;
      if ("orphans" in created) body.orphans = created.orphans;
      if ("suggestions" in created) body.suggestions = created.suggestions;
      return { status: created.status, body };
    }

    const lineItems = (created.row.lineItems ?? []) as TicketLineItem[];
    const notes = [
      ...new Set(
        lineItems
          .map((item) => ticketTypeIdNote(item.ticket_type))
          .filter((n): n is string => Boolean(n)),
      ),
    ];

    // 无障碍座提醒（锁座成功时）
    const [hallForNote] = await db
      .select({
        accessibleSeats: halls.accessibleSeats,
        blockedSeats: halls.blockedSeats,
        couplePairs: halls.couplePairs,
        rowCount: halls.rowCount,
        seatsPerRow: halls.seatsPerRow,
      })
      .from(showtimes)
      .innerJoin(halls, eq(halls.id, showtimes.hallId))
      .where(eq(showtimes.id, input.showtimeId))
      .limit(1);
    const accessibleNotes: string[] = [];
    if (hallForNote) {
      const meta = {
        rowCount: hallForNote.rowCount,
        seatsPerRow: hallForNote.seatsPerRow,
        blockedSeats: hallForNote.blockedSeats ?? [],
        couplePairs: (hallForNote.couplePairs as string[][]) ?? [],
        accessibleSeats: hallForNote.accessibleSeats ?? [],
      };
      for (const seat of created.row.seats) {
        if (seatKindForLabel(seat, meta) === "accessible") {
          accessibleNotes.push("请确认确有需要");
          break;
        }
      }
    }

    return {
      status: created.deduped ? 200 : 201,
      body: {
        order_id: created.row.id,
        status: "pending_confirm",
        seats: created.row.seats,
        seat_count: created.row.seatCount,
        line_items: lineItems,
        total_cents: created.row.totalCents,
        confirm_url: buildConfirmUrl(input.webBaseUrl, "t", token),
        expires_in_seconds: expiresInSeconds(TICKET_PENDING_TTL_MS),
        note: "用虚拟币付，不是真钱",
        id_notes: notes,
        accessible_notes: accessibleNotes,
        ...(created.deduped ? { deduped: true } : {}),
      },
    };
  } catch (error) {
    // C25b：撞部分唯一索引（23505）= 并发下这个座位刚被别人锁走 → 409，不是 500。
    if (isUniqueViolation(error)) {
      return {
        status: 409,
        body: { error: "seat_taken", message: "这个座刚被别人锁了，请重新选座" },
      };
    }
    throw error;
  }
}

/**
 * C25b：识别 Postgres 唯一约束冲突（SQLSTATE 23505）。
 *
 * 为什么要专门判：锁座事务里 `ticket_seats` 撞唯一索引时，
 * 这是**正常的并发结果**（有人刚好抢到同一个座），应该回 409 让顾客重选；
 * 不识别就会冒成 500。
 */
export function isUniqueViolation(error: unknown): boolean {
  let candidate: unknown = error;
  // postgres.js 把原始错误挂在 cause / 原对象上
  for (let i = 0; i < 3 && candidate && typeof candidate === "object"; i += 1) {
    const obj = candidate as { code?: unknown; cause?: unknown; constraint_name?: unknown };
    if (obj.code === "23505") {
      return true;
    }
    candidate = obj.cause;
  }
  return false;
}

/**
 * C25b：释放某订单占用的座位（置 active=false），让座位可以再次被锁。
 *
 * 必须和改订单状态在**同一个事务**里调用，避免「状态已变但座位还占着」。
 * 已经释放过是幂等的。
 */
export async function releaseTicketSeats(
  db: Db,
  ticketOrderId: string,
): Promise<number> {
  const released = await db
    .update(ticketSeats)
    .set({ active: false })
    .where(and(eq(ticketSeats.ticketOrderId, ticketOrderId), eq(ticketSeats.active, true)))
    .returning({ id: ticketSeats.id });
  return released.length;
}

export async function getTicketStatusForClient(
  db: Db,
  input: { orderId: string; clientId: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  await expirePendingTicketOrders(db, { orderId: input.orderId }, now);

  const [row] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.id, input.orderId))
    .limit(1);

  if (!row || row.sourceClientId !== input.clientId) {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }

  const body: Record<string, unknown> = {
    order_id: row.id,
    status: row.status,
    showtime_id: row.showtimeId,
    seats: row.seats,
    seat_count: row.seatCount,
    line_items: row.lineItems ?? [],
    total_cents: row.totalCents,
    contact_name: row.contactName,
    contact_phone: maskPhone(row.contactPhone),
    confirmed_at: row.confirmedAt?.toISOString() ?? null,
    cancelled_at: row.cancelledAt?.toISOString() ?? null,
    expired_at: row.expiredAt?.toISOString() ?? null,
  };

  if (row.status === "issued" && row.pickupCode) {
    body.pickup_code = row.pickupCode;
  }
  if (row.pendingAction) {
    body.pending_action = row.pendingAction;
  }
  if (row.exchangeToOrderId) {
    body.exchange_to_order_id = row.exchangeToOrderId;
  }
  if (row.exchangeFromOrderId) {
    body.exchange_from_order_id = row.exchangeFromOrderId;
  }
  body.payment_status = row.paymentStatus;
  body.paid_cents = row.paymentStatus === "paid_virtual" ? row.totalCents : 0;
  body.refund_cents =
    row.status === "refunded" && row.paymentStatus === "paid_virtual" ? row.totalCents : 0;

  return { status: 200, body };
}

/** 已出票、未付款的订单记一笔虚拟付款。金额必须等于服务端票价。同一防重复编号只记一次。 */
export async function submitVirtualPayment(
  db: Db,
  input: {
    orderId: string;
    clientId: string;
    amountCents: number;
    idempotencyKey: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  const key = input.idempotencyKey.trim();
  if (!key || key.length > 120 || !Number.isInteger(input.amountCents)) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(ticketOrders)
      .where(eq(ticketOrders.id, input.orderId))
      .limit(1);
    if (!row || row.sourceClientId !== input.clientId) {
      return { status: 404, body: { error: "ticket_order_not_found" } };
    }
    if (row.paymentStatus === "paid_virtual" && row.paymentIdempotencyKey === key) {
      return {
        status: 200,
        body: {
          order_id: row.id,
          payment_status: "paid_virtual",
          amount_cents: row.totalCents,
          currency: "虚拟币",
          deduped: true,
        },
      };
    }
    if (row.status !== "issued") {
      return { status: 409, body: { error: "ticket_not_confirmed" } };
    }
    if (row.paymentStatus !== "unpaid") {
      return { status: 409, body: { error: "already_paid" } };
    }
    if (input.amountCents !== row.totalCents) {
      return { status: 400, body: { error: "amount_mismatch", server_amount_cents: row.totalCents } };
    }

    const [updated] = await tx
      .update(ticketOrders)
      .set({
        paymentStatus: "paid_virtual",
        paymentIdempotencyKey: key,
        paidAt: now,
        updatedAt: now,
      })
      .where(and(eq(ticketOrders.id, row.id), eq(ticketOrders.paymentStatus, "unpaid")))
      .returning();
    if (!updated) {
      return { status: 409, body: { error: "already_paid" } };
    }
    return {
      status: 200,
      body: {
        order_id: updated.id,
        payment_status: "paid_virtual",
        amount_cents: updated.totalCents,
        currency: "虚拟币",
        deduped: false,
      },
    };
  });
}

export type TicketOrderConfirmView = {
  order: typeof ticketOrders.$inferSelect;
  cinemaName: string;
  filmTitle: string;
  hallName: string;
  startsAt: Date;
  endsAt: Date;
  language: string;
  format: string;
  ratingNote: string;
};

/** 按订单编号取完整展示信息（影院、影片、影厅、场次）；退票 / 改签确认页也用 */
export async function loadTicketOrderDetailById(
  db: Db,
  orderId: string,
): Promise<TicketOrderConfirmView | null> {
  const [matched] = await db
    .select({
      order: ticketOrders,
      cinemaName: cinemas.name,
      filmTitle: films.title,
      ratingNote: films.ratingNote,
      durationMinutes: films.durationMinutes,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      language: showtimes.language,
      format: showtimes.format,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(ticketOrders)
    .innerJoin(cinemas, eq(cinemas.id, ticketOrders.cinemaId))
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(ticketOrders.id, orderId))
    .limit(1);
  if (!matched) return null;
  return {
    order: matched.order,
    cinemaName: matched.cinemaName,
    filmTitle: matched.filmTitle,
    hallName: matched.hallName,
    startsAt: matched.startsAt,
    endsAt: computeShowEndsAt(
      matched.startsAt,
      matched.durationMinutes,
      matched.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
    ),
    language: matched.language,
    format: matched.format,
    ratingNote: matched.ratingNote,
  };
}

export async function loadTicketOrderByConfirmToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<
  | { ok: true; view: TicketOrderConfirmView }
  | { ok: false; reason: "not_found" | "expired" }
> {
  const tokenHash = hashConfirmToken(token);
  const [matched] = await db
    .select({
      order: ticketOrders,
      cinemaName: cinemas.name,
      filmTitle: films.title,
      ratingNote: films.ratingNote,
      durationMinutes: films.durationMinutes,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
      language: showtimes.language,
      format: showtimes.format,
      trailerMinutes: cinemas.trailerMinutes,
    })
    .from(ticketOrders)
    .innerJoin(cinemas, eq(cinemas.id, ticketOrders.cinemaId))
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(ticketOrders.confirmTokenHash, tokenHash))
    .limit(1);

  if (!matched) {
    return { ok: false, reason: "not_found" };
  }

  await expirePendingTicketOrders(db, { orderId: matched.order.id }, now);
  const [fresh] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.id, matched.order.id))
    .limit(1);

  if (!fresh) {
    return { ok: false, reason: "not_found" };
  }
  if (fresh.status === "expired") {
    return { ok: false, reason: "expired" };
  }

  const endsAt = computeShowEndsAt(
    matched.startsAt,
    matched.durationMinutes,
    matched.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
  );

  return {
    ok: true,
    view: {
      order: fresh,
      cinemaName: matched.cinemaName,
      filmTitle: matched.filmTitle,
      hallName: matched.hallName,
      startsAt: matched.startsAt,
      endsAt,
      language: matched.language,
      format: matched.format,
      ratingNote: matched.ratingNote,
    },
  };
}

export async function confirmTicketOrderByToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const loaded = await loadTicketOrderByConfirmToken(db, token, now);

  return applyIdempotentConfirm({
    loaded: loaded.ok ? { ok: true, entity: loaded.view.order } : loaded,
    targetStatus: "issued",
    idField: "order_id",
    errors: TICKET_CONFIRM_ERRORS,
    apply: async (row) => {
      const pickupCode = generatePickupCode();
      const [updated] = await db
        .update(ticketOrders)
        .set({
          status: "issued",
          pickupCode,
          confirmedAt: now,
          updatedAt: now,
        })
        .where(and(eq(ticketOrders.id, row.id), eq(ticketOrders.status, "pending_confirm")))
        .returning();
      return updated ?? null;
    },
    recheck: async (id) => {
      const [again] = await db.select().from(ticketOrders).where(eq(ticketOrders.id, id)).limit(1);
      return again ?? null;
    },
    buildSuccessBody: (row) => ({
      order_id: row.id,
      status: "issued",
      pickup_code: row.pickupCode,
    }),
  });
}

export async function cancelTicketOrderByToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const loaded = await loadTicketOrderByConfirmToken(db, token, now);

  return applyIdempotentCancel({
    loaded: loaded.ok ? { ok: true, entity: loaded.view.order } : loaded,
    idField: "order_id",
    errors: TICKET_CONFIRM_ERRORS,
    // 仅待确认可取消（已出票不通过确认页退票）
    cancellableStatuses: ["pending_confirm"],
    apply: async (row) => {
      // C25b：改状态和释放座位同一事务，避免「状态已取消但座位还占着」
      const updated = await db.transaction(async (tx): Promise<TicketOrder | null> => {
        const [row2] = await tx
          .update(ticketOrders)
          .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
          .where(and(eq(ticketOrders.id, row.id), eq(ticketOrders.status, "pending_confirm")))
          .returning();
        if (!row2) return null;
        await tx
          .update(ticketSeats)
          .set({ active: false })
          .where(and(eq(ticketSeats.ticketOrderId, row.id), eq(ticketSeats.active, true)));
        return row2;
      });
      return updated;
    },
    buildSuccessBody: (row) => ({ order_id: row.id, status: "cancelled" }),
  });
}

export function ticketConfirmGetError(
  reason: "not_found" | "expired",
): { status: number; body: { error: string } } {
  return tokenLookupErrorResponse(reason, TICKET_CONFIRM_ERRORS);
}

/**
 * 商家后台取消已出票订单，释放座位（pending_confirm 请走确认页取消）。
 */
export async function adminCancelIssuedTicket(
  db: Db,
  orderId: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [row] = await db.select().from(ticketOrders).where(eq(ticketOrders.id, orderId)).limit(1);
  if (!row) {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }
  if (row.status !== "issued") {
    return { status: 409, body: { error: "invalid_status" } };
  }

  // C25b：改状态和释放座位同一事务
  const updated = await db.transaction(async (tx): Promise<TicketOrder | null> => {
    const [row2] = await tx
      .update(ticketOrders)
      .set({
        status: "cancelled",
        cancelledAt: now,
        updatedAt: now,
        pickupCode: null,
      })
      .where(and(eq(ticketOrders.id, orderId), eq(ticketOrders.status, "issued")))
      .returning();
    if (!row2) return null;
    await tx
      .update(ticketSeats)
      .set({ active: false })
      .where(and(eq(ticketSeats.ticketOrderId, orderId), eq(ticketSeats.active, true)));
    return row2;
  });

  return {
    status: 200,
    body: { id: updated?.id ?? orderId, status: "cancelled" },
  };
}

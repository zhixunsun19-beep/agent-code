/**
 * 退票 / 改签（C19f）。真人确认后才生效；确认前原票照常有效。
 */

import { randomInt } from "node:crypto";

import {
  cinemas,
  halls,
  showtimes,
  ticketOrders,
  ticketSeats,
  type Db,
  type TicketOrder,
} from "@agent-code/db";
import { and, eq, inArray, sql } from "drizzle-orm";

import {
  buildLineItems,
  isTicketType,
  parsePricingConfig,
  sumLineItems,
  type TicketType,
} from "./cinema-pricing";
import {
  isStopSale,
  validateCoupleSeats,
  wouldLeaveOrphanSeats,
} from "./cinema-seat-rules";
import { isSeatInHall } from "./cinema-seats";
import { expirePendingTicketOrders } from "./cinema-tickets";
import {
  buildConfirmUrl,
  expiresInSeconds,
  generateConfirmToken,
  hashConfirmToken,
  TICKET_PENDING_TTL_MS,
} from "./human-confirm";

function generatePickupCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function normalizeSeats(seats: string[]): string[] {
  return seats.map((s) => s.trim().toUpperCase());
}

async function loadIssuedOwnedOrder(
  db: Db,
  orderId: string,
  clientId: string,
  now: Date,
) {
  await expirePendingTicketOrders(db, { orderId }, now);
  const [row] = await db
    .select({
      order: ticketOrders,
      startsAt: showtimes.startsAt,
      refundMinutesBefore: cinemas.refundMinutesBefore,
      cinemaId: ticketOrders.cinemaId,
    })
    .from(ticketOrders)
    .innerJoin(showtimes, eq(showtimes.id, ticketOrders.showtimeId))
    .innerJoin(cinemas, eq(cinemas.id, ticketOrders.cinemaId))
    .where(eq(ticketOrders.id, orderId))
    .limit(1);

  if (!row || row.order.sourceClientId !== clientId) {
    return { ok: false as const, status: 404, error: "ticket_order_not_found" };
  }
  if (row.order.status !== "issued") {
    return { ok: false as const, status: 409, error: "invalid_status" };
  }
  if (row.order.checkedInAt) {
    return { ok: false as const, status: 409, error: "already_checked_in" };
  }
  const deadline = row.startsAt.getTime() - (row.refundMinutesBefore ?? 30) * 60 * 1000;
  if (now.getTime() > deadline) {
    return { ok: false as const, status: 400, error: "refund_window_closed" };
  }
  return { ok: true as const, row };
}

export async function requestRefund(
  db: Db,
  input: {
    orderId: string;
    clientId: string;
    webBaseUrl: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  const loaded = await loadIssuedOwnedOrder(db, input.orderId, input.clientId, now);
  if (!loaded.ok) {
    return { status: loaded.status, body: { error: loaded.error } };
  }

  const token = generateConfirmToken();
  const tokenHash = hashConfirmToken(token);
  const [updated] = await db
    .update(ticketOrders)
    .set({
      pendingAction: "refund",
      actionTokenHash: tokenHash,
      updatedAt: now,
    })
    .where(and(eq(ticketOrders.id, input.orderId), eq(ticketOrders.status, "issued")))
    .returning();

  if (!updated) {
    return { status: 409, body: { error: "invalid_status" } };
  }

  return {
    status: 200,
    body: {
      order_id: updated.id,
      status: "issued",
      pending_action: "refund",
      confirm_url: buildConfirmUrl(input.webBaseUrl, "t", token),
      expires_in_seconds: expiresInSeconds(TICKET_PENDING_TTL_MS),
      note: "确认前原票仍有效；确认后退票释放座位，已用虚拟币付过的票款退回钱包",
    },
  };
}

export async function applyRefundByActionToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const tokenHash = hashConfirmToken(token);
  const [row] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.actionTokenHash, tokenHash))
    .limit(1);
  if (!row || row.pendingAction !== "refund") {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }
  if (row.status !== "issued") {
    return { status: 409, body: { error: "invalid_status" } };
  }

  // C25b：退票释放座位，与改状态同一事务
  const updated = await db.transaction(async (tx): Promise<TicketOrder | null> => {
    const [row2] = await tx
      .update(ticketOrders)
      .set({
        status: "refunded",
        pickupCode: null,
        pendingAction: null,
        // 令牌留着：确认后再打开同一链接能看到「已退票」，而不是「链接无效」。
        // 动作已清空，令牌再也触发不了任何操作。
        cancelledAt: now,
        updatedAt: now,
      })
      .where(and(eq(ticketOrders.id, row.id), eq(ticketOrders.status, "issued")))
      .returning();
    if (!row2) return null;
    await tx
      .update(ticketSeats)
      .set({ active: false })
      .where(and(eq(ticketSeats.ticketOrderId, row.id), eq(ticketSeats.active, true)));
    return row2;
  });

  return {
    status: 200,
    body: { order_id: updated?.id ?? row.id, status: "refunded" },
  };
}

/** 商家后台直接退票（无需顾客确认） */
export async function adminRefundIssuedTicket(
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
  // C25b：退票释放座位，与改状态同一事务
  const updated = await db.transaction(async (tx): Promise<TicketOrder | null> => {
    const [row2] = await tx
      .update(ticketOrders)
      .set({
        status: "refunded",
        pickupCode: null,
        pendingAction: null,
        actionTokenHash: null,
        exchangeToOrderId: null,
        cancelledAt: now,
        updatedAt: now,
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
  return { status: 200, body: { id: updated?.id ?? orderId, status: "refunded" } };
}

export async function requestExchange(
  db: Db,
  input: {
    orderId: string;
    clientId: string;
    newShowtimeId: string;
    seats: string[];
    ticketTypes?: string[];
    webBaseUrl: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  const seats = normalizeSeats(input.seats);
  const loaded = await loadIssuedOwnedOrder(db, input.orderId, input.clientId, now);
  if (!loaded.ok) {
    return { status: loaded.status, body: { error: loaded.error } };
  }
  if (seats.length !== loaded.row.order.seatCount) {
    return { status: 400, body: { error: "seat_count_mismatch" } };
  }

  let ticketTypes: TicketType[];
  if (!input.ticketTypes || input.ticketTypes.length === 0) {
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
  const holdToken = generateConfirmToken();
  const holdTokenHash = hashConfirmToken(holdToken);

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select id from showtimes where id = ${input.newShowtimeId} for update`);
      await expirePendingTicketOrders(tx as unknown as Db, { showtimeId: input.newShowtimeId }, now);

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
        .where(eq(showtimes.id, input.newShowtimeId))
        .limit(1);

      if (!show || show.cinemaId !== loaded.row.cinemaId) {
        return { ok: false as const, status: 404, error: "showtime_not_found" };
      }
      if (!show.isOnSale) {
        return { ok: false as const, status: 409, error: "showtime_not_on_sale" };
      }
      if (show.startsAt.getTime() <= now.getTime()) {
        return { ok: false as const, status: 409, error: "showtime_started" };
      }
      if (isStopSale(show.startsAt, now, show.stopSaleMinutesBefore ?? 15)) {
        return { ok: false as const, status: 400, error: "stop_sale" };
      }

      for (const seat of seats) {
        if (!isSeatInHall(seat, show.rowCount, show.seatsPerRow, show.blockedSeats ?? [])) {
          return { ok: false as const, status: 409, error: "seat_unavailable" };
        }
      }
      const couplePairs = (show.couplePairs as string[][]) ?? [];
      const couple = validateCoupleSeats(seats, couplePairs);
      if (!couple.ok) {
        return { ok: false as const, status: 400, error: couple.error };
      }

      const occRows = await tx
        .select({ seats: ticketOrders.seats })
        .from(ticketOrders)
        .where(
          and(
            eq(ticketOrders.showtimeId, input.newShowtimeId),
            inArray(ticketOrders.status, ["pending_confirm", "issued"]),
          ),
        );
      const occupied = new Set<string>();
      for (const r of occRows) {
        for (const s of r.seats) occupied.add(s.toUpperCase());
      }
      if (seats.some((s) => occupied.has(s))) {
        return { ok: false as const, status: 409, error: "seat_held_or_sold" };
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
        return { ok: false as const, status: 400, error: "orphan_seat" };
      }

      const pricing = parsePricingConfig(show.pricingConfig);
      const lineItems = buildLineItems(seats, ticketTypes, show.priceCents, show.startsAt, pricing);
      const totalCents = sumLineItems(lineItems);

      const [newOrder] = await tx
        .insert(ticketOrders)
        .values({
          cinemaId: loaded.row.cinemaId,
          showtimeId: input.newShowtimeId,
          seats,
          seatCount: seats.length,
          totalCents,
          lineItems,
          contactName: loaded.row.order.contactName,
          contactPhone: loaded.row.order.contactPhone,
          status: "pending_confirm",
          confirmTokenHash: holdTokenHash,
          sourceClientId: input.clientId,
          exchangeFromOrderId: input.orderId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      // C25b：改签的新单同样要写占座明细，走的是同一个部分唯一索引
      await tx.insert(ticketSeats).values(
        seats.map((seat) => ({
          ticketOrderId: newOrder!.id,
          showtimeId: input.newShowtimeId,
          seat,
          active: true,
        })),
      );

      const [orig] = await tx
        .update(ticketOrders)
        .set({
          pendingAction: "exchange",
          actionTokenHash: tokenHash,
          exchangeToOrderId: newOrder!.id,
          updatedAt: now,
        })
        .where(eq(ticketOrders.id, input.orderId))
        .returning();

      return {
        ok: true as const,
        newOrder: newOrder!,
        orig: orig!,
        lineItems,
        oldTotal: loaded.row.order.totalCents,
      };
    });

    if (!result.ok) {
      return { status: result.status, body: { error: result.error } };
    }

    const priceDiff = result.newOrder.totalCents - result.oldTotal;
    return {
      status: 200,
      body: {
        order_id: result.orig.id,
        new_order_id: result.newOrder.id,
        pending_action: "exchange",
        old_total_cents: result.oldTotal,
        new_total_cents: result.newOrder.totalCents,
        price_diff_cents: priceDiff,
        new_line_items: result.lineItems,
        confirm_url: buildConfirmUrl(input.webBaseUrl, "t", token),
        expires_in_seconds: expiresInSeconds(TICKET_PENDING_TTL_MS),
        note: "确认前原票仍有效；差价仅展示不收不退；演示用",
      },
    };
  } catch (error) {
    throw error;
  }
}

export async function applyExchangeByActionToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const tokenHash = hashConfirmToken(token);
  const [orig] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.actionTokenHash, tokenHash))
    .limit(1);
  if (!orig || orig.pendingAction !== "exchange" || !orig.exchangeToOrderId) {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }

  try {
    const outcome = await db.transaction(async (tx) => {
      // 锁两行
      await tx.execute(sql`select id from ticket_orders where id = ${orig.id} for update`);
      await tx.execute(
        sql`select id from ticket_orders where id = ${orig.exchangeToOrderId} for update`,
      );

      const [freshOrig] = await tx
        .select()
        .from(ticketOrders)
        .where(eq(ticketOrders.id, orig.id))
        .limit(1);
      const [freshNew] = await tx
        .select()
        .from(ticketOrders)
        .where(eq(ticketOrders.id, orig.exchangeToOrderId!))
        .limit(1);

      if (!freshOrig || freshOrig.status !== "issued" || freshOrig.pendingAction !== "exchange") {
        return { ok: false as const, error: "invalid_status" };
      }
      if (!freshNew || freshNew.status !== "pending_confirm") {
        return { ok: false as const, error: "exchange_hold_invalid" };
      }

      const pickupCode = generatePickupCode();
      const [issued] = await tx
        .update(ticketOrders)
        .set({
          status: "issued",
          pickupCode,
          confirmedAt: now,
          updatedAt: now,
        })
        .where(
          and(eq(ticketOrders.id, freshNew.id), eq(ticketOrders.status, "pending_confirm")),
        )
        .returning();
      if (!issued) {
        return { ok: false as const, error: "exchange_issue_failed" };
      }

      const [refunded] = await tx
        .update(ticketOrders)
        .set({
          status: "refunded",
          pickupCode: null,
          pendingAction: null,
          // 令牌留着只供查看结果（动作已清空）
          cancelledAt: now,
          updatedAt: now,
        })
        .where(and(eq(ticketOrders.id, freshOrig.id), eq(ticketOrders.status, "issued")))
        .returning();
      if (!refunded) {
        // 人为制造失败时整事务回滚
        throw new Error("exchange_refund_failed");
      }

      // C25b：改签确认后旧票 refunded → 释放旧座位（新票的 active 行保持不变）
      await tx
        .update(ticketSeats)
        .set({ active: false })
        .where(and(eq(ticketSeats.ticketOrderId, freshOrig.id), eq(ticketSeats.active, true)));

      return { ok: true as const, issued, refunded };
    });

    if (!outcome.ok) {
      return { status: 409, body: { error: outcome.error } };
    }
    return {
      status: 200,
      body: {
        old_order_id: outcome.refunded.id,
        old_status: "refunded",
        new_order_id: outcome.issued.id,
        new_status: "issued",
        pickup_code: outcome.issued.pickupCode,
      },
    };
  } catch {
    return { status: 409, body: { error: "exchange_failed_rolled_back" } };
  }
}

/** 测试用：在改签事务里强制失败 */
export async function applyExchangeByActionTokenForceFail(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const tokenHash = hashConfirmToken(token);
  const [orig] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.actionTokenHash, tokenHash))
    .limit(1);
  if (!orig?.exchangeToOrderId) {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }

  try {
    await db.transaction(async (tx) => {
      await tx
        .update(ticketOrders)
        .set({ status: "issued", pickupCode: generatePickupCode(), confirmedAt: now })
        .where(eq(ticketOrders.id, orig.exchangeToOrderId!));
      throw new Error("forced_exchange_failure");
    });
  } catch {
    // rolled back
  }

  const [againOrig] = await db.select().from(ticketOrders).where(eq(ticketOrders.id, orig.id)).limit(1);
  const [againNew] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.id, orig.exchangeToOrderId))
    .limit(1);
  return {
    status: 409,
    body: {
      error: "exchange_failed_rolled_back",
      old_status: againOrig?.status,
      new_status: againNew?.status,
    },
  };
}

export async function loadOrderByActionToken(
  db: Db,
  token: string,
): Promise<typeof ticketOrders.$inferSelect | null> {
  const tokenHash = hashConfirmToken(token);
  const [row] = await db
    .select()
    .from(ticketOrders)
    .where(eq(ticketOrders.actionTokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

export async function cancelPendingActionByToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = await loadOrderByActionToken(db, token);
  if (!row) {
    return { status: 404, body: { error: "ticket_order_not_found" } };
  }
  if (row.pendingAction === "exchange" && row.exchangeToOrderId) {
    // C25b：撤回改签 → 新单 cancelled → 释放它占的座位
    await db.transaction(async (tx): Promise<void> => {
      await tx
        .update(ticketOrders)
        .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
        .where(
          and(
            eq(ticketOrders.id, row.exchangeToOrderId!),
            eq(ticketOrders.status, "pending_confirm"),
          ),
        );
      await tx
        .update(ticketSeats)
        .set({ active: false })
        .where(
          and(
            eq(ticketSeats.ticketOrderId, row.exchangeToOrderId!),
            eq(ticketSeats.active, true),
          ),
        );
    });
  }
  await db
    .update(ticketOrders)
    .set({
      pendingAction: null,
      // 令牌留着只供查看（动作已撤回，再点什么都不会发生）
      exchangeToOrderId: null,
      updatedAt: now,
    })
    .where(eq(ticketOrders.id, row.id));
  return { status: 200, body: { order_id: row.id, pending_action: null, withdrawn: true } };
}

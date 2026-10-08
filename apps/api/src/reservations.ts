/**
 * 订位：可订时段、发起待确认、懒过期、真人确认/取消。
 * 业务日与时段一律按 UTC+8。
 * 确认令牌 / 懒过期 / 幂等确认取消走共享 human-confirm 框架。
 */

import {
  reservations,
  restaurants,
  tables,
  type Db,
} from "@agent-code/db";
import { and, count, eq, gt, inArray, lt, sql } from "drizzle-orm";

import { beijingYmd, parseYmd } from "./beijing-time";
import {
  applyIdempotentCancel,
  applyIdempotentConfirm,
  buildConfirmUrl,
  expiresInSeconds,
  generateConfirmToken,
  hashConfirmToken,
  pendingCutoff,
  RESERVATION_PENDING_TTL_MS,
} from "./human-confirm";

export {
  generateConfirmToken,
  hashConfirmToken,
  RESERVATION_PENDING_TTL_MS,
} from "./human-confirm";

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const SLOT_MS = 30 * 60 * 1000;

const RESERVATION_CONFIRM_ERRORS = {
  notFound: "reservation_not_found",
  expired: "reservation_expired",
} as const;

/** 北京日历日 + HH:mm → UTC Date */
export function beijingWallTimeToUtc(ymd: string, hm: string): Date | null {
  const day = parseYmd(ymd);
  if (!day) {
    return null;
  }
  const match = /^(\d{2}):(\d{2})$/.exec(hm);
  if (!match) {
    return null;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    return null;
  }
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, hour, minute) - BEIJING_OFFSET_MS);
}

export function utcToBeijingHm(date: Date): string {
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  const h = String(shifted.getUTCHours()).padStart(2, "0");
  const m = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

/** 解析 opening_hours；支持 mon-sun / 单日 key */
export function resolveOpeningRange(
  openingHours: Record<string, string> | null | undefined,
  ymd: string,
): { startHm: string; endHm: string } | null {
  if (!openingHours) {
    return null;
  }
  const date = parseYmd(ymd);
  if (!date) {
    return null;
  }
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
  const keys = [
    ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][dow],
    "mon-sun",
    "daily",
  ];

  for (const key of keys) {
    if (!key) {
      continue;
    }
    const raw = openingHours[key];
    if (!raw) {
      continue;
    }
    const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(raw.trim());
    if (match) {
      return { startHm: match[1]!, endHm: match[2]! };
    }
  }
  return null;
}

export function buildSlotsForDay(
  ymd: string,
  openingHours: Record<string, string> | null | undefined,
  now: Date,
): Date[] {
  const range = resolveOpeningRange(openingHours, ymd);
  if (!range) {
    return [];
  }
  const start = beijingWallTimeToUtc(ymd, range.startHm);
  const end = beijingWallTimeToUtc(ymd, range.endHm);
  if (!start || !end || end <= start) {
    return [];
  }

  const slots: Date[] = [];
  for (let t = start.getTime(); t < end.getTime(); t += SLOT_MS) {
    if (t > now.getTime()) {
      slots.push(new Date(t));
    }
  }
  return slots;
}

/** 懒过期：把超时的 pending_confirm 标成 expired（读写时调用） */
export async function expirePendingReservations(
  db: Db,
  scope?: { restaurantId?: string; reservationId?: string },
  now: Date = new Date(),
): Promise<string[]> {
  const cutoff = pendingCutoff(now, RESERVATION_PENDING_TTL_MS);
  const conditions = [
    eq(reservations.status, "pending_confirm"),
    lt(reservations.createdAt, cutoff),
  ];
  if (scope?.restaurantId) {
    conditions.push(eq(reservations.restaurantId, scope.restaurantId));
  }
  if (scope?.reservationId) {
    conditions.push(eq(reservations.id, scope.reservationId));
  }

  const expired = await db
    .update(reservations)
    .set({
      status: "expired",
      expiredAt: sql`(${reservations.createdAt} + interval '15 minutes')`,
      updatedAt: now,
    })
    .where(and(...conditions))
    .returning({ id: reservations.id });

  return expired.map((row) => row.id);
}

async function countTables(db: Db, restaurantId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(tables)
    .where(eq(tables.restaurantId, restaurantId));
  return Number(row?.value ?? 0);
}

/** 占位中的状态：已确认 + 未过期待确认 */
async function countOccupying(
  db: Db,
  restaurantId: string,
  reservedFor: Date,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(reservations)
    .where(
      and(
        eq(reservations.restaurantId, restaurantId),
        eq(reservations.reservedFor, reservedFor),
        inArray(reservations.status, ["confirmed", "pending_confirm"]),
      ),
    );
  return Number(row?.value ?? 0);
}

export async function listAvailableSlots(
  db: Db,
  restaurantId: string,
  ymd: string,
  partySize: number,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (partySize < 1 || partySize > 20) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }
  if (!parseYmd(ymd)) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }

  await expirePendingReservations(db, { restaurantId }, now);

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!restaurant) {
    return { status: 404, body: { error: "restaurant_not_found" } };
  }

  if (!restaurant.isOpen) {
    return {
      status: 200,
      body: { date: ymd, party_size: partySize, slots: [], reason: "closed" },
    };
  }

  const tableCount = await countTables(db, restaurantId);
  const candidates = buildSlotsForDay(ymd, restaurant.openingHours, now);
  const available: string[] = [];

  for (const slot of candidates) {
    const occupying = await countOccupying(db, restaurantId, slot);
    if (occupying < tableCount) {
      available.push(slot.toISOString());
    }
  }

  return {
    status: 200,
    body: {
      date: ymd,
      party_size: partySize,
      table_count: tableCount,
      slots: available,
      timezone: "UTC+8",
    },
  };
}

export async function createReservationRequest(
  db: Db,
  input: {
    restaurantId: string;
    clientId: string;
    partySize: number;
    reservedForIso: string;
    contactName: string;
    contactPhone: string;
    note?: string;
    webBaseUrl: string;
    now?: Date;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  const {
    restaurantId,
    clientId,
    partySize,
    reservedForIso,
    contactName,
    contactPhone,
    note,
    webBaseUrl,
  } = input;

  if (partySize < 1 || partySize > 20) {
    return { status: 400, body: { error: "invalid_party_size" } };
  }
  if (!contactName.trim() || !contactPhone.trim()) {
    return { status: 400, body: { error: "invalid_arguments" } };
  }
  if (note && note.length > 100) {
    return { status: 400, body: { error: "invalid_note" } };
  }

  const reservedFor = new Date(reservedForIso);
  if (Number.isNaN(reservedFor.getTime()) || reservedFor.getTime() <= now.getTime()) {
    return { status: 400, body: { error: "slot_unavailable" } };
  }

  const token = generateConfirmToken();
  const tokenHash = hashConfirmToken(token);
  const phone = contactPhone.trim();
  const name = contactName.trim();

  try {
    const created = await db.transaction(async (tx) => {
      // 锁餐厅行，避免同一时段超订
      await tx.execute(
        sql`select id from restaurants where id = ${restaurantId} for update`,
      );

      await expirePendingReservations(tx as unknown as Db, { restaurantId }, now);

      // C21g 判重：同一调用方、同一家店、同一时间、同一电话，已有「等确认」则返回原条
      // 字段：sourceClientId + restaurantId + reservedFor + contactPhone + status=pending_confirm
      const [existing] = await tx
        .select()
        .from(reservations)
        .where(
          and(
            eq(reservations.restaurantId, restaurantId),
            eq(reservations.reservedFor, reservedFor),
            eq(reservations.contactPhone, phone),
            eq(reservations.status, "pending_confirm"),
            eq(reservations.sourceClientId, clientId),
          ),
        )
        .limit(1);

      if (existing) {
        // 库中只存哈希，无法还原原确认链接明文；换发令牌并更新哈希，编号不变
        await tx
          .update(reservations)
          .set({ confirmTokenHash: tokenHash, updatedAt: now })
          .where(eq(reservations.id, existing.id));
        return { row: { ...existing, confirmTokenHash: tokenHash }, deduped: true as const };
      }

      const [restaurant] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);

      if (!restaurant || !restaurant.isOpen) {
        return { error: "slot_unavailable" as const };
      }

      const ymd = beijingYmd(reservedFor);
      const slots = buildSlotsForDay(ymd, restaurant.openingHours, now);
      const slotOk = slots.some((slot) => slot.getTime() === reservedFor.getTime());
      if (!slotOk) {
        return { error: "slot_unavailable" as const };
      }

      const tableCount = await countTables(tx as unknown as Db, restaurantId);
      const occupying = await countOccupying(tx as unknown as Db, restaurantId, reservedFor);
      if (occupying >= tableCount) {
        return { error: "slot_full" as const };
      }

      const [row] = await tx
        .insert(reservations)
        .values({
          restaurantId,
          partySize,
          reservedFor,
          contactName: name,
          contactPhone: phone,
          note: note?.trim() || null,
          status: "pending_confirm",
          confirmTokenHash: tokenHash,
          sourceClientId: clientId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return { row, deduped: false as const };
    });

    if ("error" in created) {
      return { status: 409, body: { error: created.error } };
    }

    return {
      status: created.deduped ? 200 : 201,
      body: {
        reservation_id: created.row!.id,
        status: "pending_confirm",
        confirm_url: buildConfirmUrl(webBaseUrl, "r", token),
        reserved_for: created.row!.reservedFor.toISOString(),
        party_size: created.row!.partySize,
        expires_in_seconds: expiresInSeconds(RESERVATION_PENDING_TTL_MS),
        ...(created.deduped ? { deduped: true } : {}),
      },
    };
  } catch (error) {
    throw error;
  }
}

export async function getReservationStatusForClient(
  db: Db,
  input: { reservationId: string; clientId: string; now?: Date },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const now = input.now ?? new Date();
  await expirePendingReservations(db, { reservationId: input.reservationId }, now);

  const [row] = await db
    .select()
    .from(reservations)
    .where(eq(reservations.id, input.reservationId))
    .limit(1);

  if (!row || row.sourceClientId !== input.clientId) {
    return { status: 404, body: { error: "reservation_not_found" } };
  }

  return {
    status: 200,
    body: {
      reservation_id: row.id,
      status: row.status,
      reserved_for: row.reservedFor.toISOString(),
      party_size: row.partySize,
      contact_name: row.contactName,
      // 对外状态查询也打码电话
      contact_phone: row.contactPhone.replace(/(1\d{2})\d{4}(\d{4})/, "$1****$2"),
      note: row.note,
      confirmed_at: row.confirmedAt?.toISOString() ?? null,
      cancelled_at: row.cancelledAt?.toISOString() ?? null,
      expired_at: row.expiredAt?.toISOString() ?? null,
    },
  };
}

export async function loadReservationByConfirmToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<
  | { ok: true; reservation: typeof reservations.$inferSelect; restaurantName: string }
  | { ok: false; reason: "not_found" | "expired" }
> {
  const tokenHash = hashConfirmToken(token);
  const [matched] = await db
    .select({
      reservation: reservations,
      restaurantName: restaurants.name,
    })
    .from(reservations)
    .innerJoin(restaurants, eq(restaurants.id, reservations.restaurantId))
    .where(eq(reservations.confirmTokenHash, tokenHash))
    .limit(1);

  if (!matched) {
    return { ok: false, reason: "not_found" };
  }

  await expirePendingReservations(db, { reservationId: matched.reservation.id }, now);
  const [fresh] = await db
    .select()
    .from(reservations)
    .where(eq(reservations.id, matched.reservation.id))
    .limit(1);

  if (!fresh) {
    return { ok: false, reason: "not_found" };
  }
  if (fresh.status === "expired") {
    return { ok: false, reason: "expired" };
  }

  return { ok: true, reservation: fresh, restaurantName: matched.restaurantName };
}

export async function confirmReservationByToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const loaded = await loadReservationByConfirmToken(db, token, now);

  return applyIdempotentConfirm({
    loaded: loaded.ok ? { ok: true, entity: loaded.reservation } : loaded,
    targetStatus: "confirmed",
    idField: "reservation_id",
    errors: RESERVATION_CONFIRM_ERRORS,
    apply: async (row) => {
      const [updated] = await db
        .update(reservations)
        .set({ status: "confirmed", confirmedAt: now, updatedAt: now })
        .where(and(eq(reservations.id, row.id), eq(reservations.status, "pending_confirm")))
        .returning();
      return updated ?? null;
    },
    recheck: async (id) => {
      const [again] = await db.select().from(reservations).where(eq(reservations.id, id)).limit(1);
      return again ?? null;
    },
    buildSuccessBody: (row) => ({ reservation_id: row.id, status: "confirmed" }),
  });
}

export async function cancelReservationByToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const loaded = await loadReservationByConfirmToken(db, token, now);

  return applyIdempotentCancel({
    loaded: loaded.ok ? { ok: true, entity: loaded.reservation } : loaded,
    idField: "reservation_id",
    errors: RESERVATION_CONFIRM_ERRORS,
    cancellableStatuses: ["pending_confirm", "confirmed"],
    apply: async (row) => {
      const [updated] = await db
        .update(reservations)
        .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
        .where(
          and(
            eq(reservations.id, row.id),
            inArray(reservations.status, ["pending_confirm", "confirmed"]),
          ),
        )
        .returning();
      return updated ?? null;
    },
    buildSuccessBody: (row) => ({ reservation_id: row.id, status: "cancelled" }),
  });
}

export async function listReservationsForAdmin(
  db: Db,
  restaurantId: string,
  ymd: string,
  now: Date = new Date(),
): Promise<Array<Record<string, unknown>>> {
  await expirePendingReservations(db, { restaurantId }, now);
  const dayStart = beijingWallTimeToUtc(ymd, "00:00");
  const next = parseYmd(ymd);
  if (!dayStart || !next) {
    return [];
  }
  const [y, m, d] = next.split("-").map(Number) as [number, number, number];
  const nextDay = new Date(Date.UTC(y, m - 1, d + 1));
  const nextYmd = `${nextDay.getUTCFullYear()}-${String(nextDay.getUTCMonth() + 1).padStart(2, "0")}-${String(nextDay.getUTCDate()).padStart(2, "0")}`;
  const dayEnd = beijingWallTimeToUtc(nextYmd, "00:00");
  if (!dayEnd) {
    return [];
  }

  const rows = await db
    .select()
    .from(reservations)
    .where(
      and(
        eq(reservations.restaurantId, restaurantId),
        gt(reservations.reservedFor, new Date(dayStart.getTime() - 1)),
        lt(reservations.reservedFor, dayEnd),
      ),
    )
    .orderBy(reservations.reservedFor);

  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    reserved_for: row.reservedFor.toISOString(),
    party_size: row.partySize,
    contact_name: row.contactName,
    contact_phone: row.contactPhone,
    note: row.note,
    source_client_id: row.sourceClientId,
    created_at: row.createdAt.toISOString(),
  }));
}

export async function adminCancelReservation(
  db: Db,
  reservationId: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [row] = await db
    .select()
    .from(reservations)
    .where(eq(reservations.id, reservationId))
    .limit(1);
  if (!row) {
    return { status: 404, body: { error: "reservation_not_found" } };
  }
  if (row.status !== "confirmed") {
    return { status: 409, body: { error: "invalid_status" } };
  }
  const [updated] = await db
    .update(reservations)
    .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
    .where(and(eq(reservations.id, reservationId), eq(reservations.status, "confirmed")))
    .returning();
  return {
    status: 200,
    body: { id: updated?.id ?? reservationId, status: "cancelled" },
  };
}


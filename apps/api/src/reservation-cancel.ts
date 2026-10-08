/**
 * 订位取消发起（C21c）：仅本凭证、已确认、到店前；真人再确认后生效。
 */

import { reservations, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import {
  buildConfirmUrl,
  expiresInSeconds,
  generateConfirmToken,
  hashConfirmToken,
  RESERVATION_PENDING_TTL_MS,
} from "./human-confirm";
import { expirePendingReservations } from "./reservations";

export async function requestReservationCancel(
  db: Db,
  input: {
    reservationId: string;
    clientId: string;
    webBaseUrl: string;
    now?: Date;
  },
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
  if (row.status !== "confirmed") {
    return { status: 409, body: { error: "invalid_status" } };
  }
  if (row.reservedFor.getTime() <= now.getTime()) {
    return { status: 400, body: { error: "already_past_arrival" } };
  }

  const token = generateConfirmToken();
  const tokenHash = hashConfirmToken(token);
  const [updated] = await db
    .update(reservations)
    .set({
      pendingAction: "cancel",
      actionTokenHash: tokenHash,
      updatedAt: now,
    })
    .where(and(eq(reservations.id, input.reservationId), eq(reservations.status, "confirmed")))
    .returning();

  if (!updated) {
    return { status: 409, body: { error: "invalid_status" } };
  }

  return {
    status: 200,
    body: {
      reservation_id: updated.id,
      status: "confirmed",
      pending_action: "cancel",
      confirm_url: buildConfirmUrl(input.webBaseUrl, "r", token),
      expires_in_seconds: expiresInSeconds(RESERVATION_PENDING_TTL_MS),
      note: "确认前订位仍有效；确认后取消",
    },
  };
}

export async function loadReservationByActionToken(
  db: Db,
  token: string,
): Promise<(typeof reservations.$inferSelect) | null> {
  const tokenHash = hashConfirmToken(token);
  const [row] = await db
    .select()
    .from(reservations)
    .where(eq(reservations.actionTokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

export async function applyReservationCancelByActionToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = await loadReservationByActionToken(db, token);
  if (!row || row.pendingAction !== "cancel") {
    return { status: 404, body: { error: "reservation_not_found" } };
  }
  if (row.status !== "confirmed") {
    return { status: 409, body: { error: "invalid_status" } };
  }

  const [updated] = await db
    .update(reservations)
    .set({
      status: "cancelled",
      cancelledAt: now,
      pendingAction: null,
      actionTokenHash: null,
      updatedAt: now,
    })
    .where(and(eq(reservations.id, row.id), eq(reservations.status, "confirmed")))
    .returning();

  if (!updated) {
    return { status: 409, body: { error: "invalid_status" } };
  }
  return { status: 200, body: { reservation_id: updated.id, status: "cancelled" } };
}

/** 用户点「不要了」：撤销取消申请，订位保持 confirmed */
export async function dismissReservationCancelByActionToken(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = await loadReservationByActionToken(db, token);
  if (!row || row.pendingAction !== "cancel") {
    return { status: 404, body: { error: "reservation_not_found" } };
  }
  await db
    .update(reservations)
    .set({ pendingAction: null, actionTokenHash: null, updatedAt: now })
    .where(eq(reservations.id, row.id));
  return {
    status: 200,
    body: { reservation_id: row.id, status: row.status, pending_action: null },
  };
}

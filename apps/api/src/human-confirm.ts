/**
 * 共享真人确认框架：随机令牌（只存哈希）、确认 URL、可配置懒过期、
 * 幂等确认/取消、按令牌哈希查找与友好错误。
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 订位待确认 TTL */
export const RESERVATION_PENDING_TTL_MS = 15 * 60 * 1000;
/** 影票锁座待确认 TTL */
export const TICKET_PENDING_TTL_MS = 10 * 60 * 1000;

export function generateConfirmToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashConfirmToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function confirmTokenHashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/** `${webBaseUrl}/${pathPrefix}/${token}`；pathPrefix 如 `r` / `t` */
export function buildConfirmUrl(
  webBaseUrl: string,
  pathPrefix: string,
  token: string,
): string {
  const base = webBaseUrl.replace(/\/$/, "");
  const prefix = pathPrefix.replace(/^\/+|\/+$/g, "");
  return `${base}/${prefix}/${token}`;
}

export function pendingCutoff(now: Date, ttlMs: number): Date {
  return new Date(now.getTime() - ttlMs);
}

export function expiresInSeconds(ttlMs: number): number {
  return Math.floor(ttlMs / 1000);
}

export type TokenLookupFailure = { ok: false; reason: "not_found" | "expired" };
export type TokenLookupSuccess<T> = { ok: true; entity: T };
export type TokenLookupResult<T> = TokenLookupSuccess<T> | TokenLookupFailure;

export type ConfirmErrorNames = {
  notFound: string;
  expired: string;
};

export function tokenLookupErrorResponse(
  reason: "not_found" | "expired",
  errors: ConfirmErrorNames,
): { status: number; body: { error: string } } {
  return {
    status: reason === "expired" ? 410 : 404,
    body: { error: reason === "expired" ? errors.expired : errors.notFound },
  };
}

export type ConfirmActionResult = {
  status: number;
  body: Record<string, unknown>;
};

/**
 * 幂等确认：已是目标状态 → 200；pending_confirm → 执行 apply；其它 → 409。
 * apply 返回 null 表示并发下状态已变，调用方可通过 recheck 再判。
 */
export async function applyIdempotentConfirm<T extends { id: string; status: string }>(options: {
  loaded: TokenLookupResult<T>;
  targetStatus: string;
  pendingStatus?: string;
  idField: string;
  errors: ConfirmErrorNames;
  apply: (entity: T) => Promise<T | null>;
  recheck?: (id: string) => Promise<T | null>;
  buildSuccessBody: (entity: T) => Record<string, unknown>;
}): Promise<ConfirmActionResult> {
  const pendingStatus = options.pendingStatus ?? "pending_confirm";

  if (!options.loaded.ok) {
    return tokenLookupErrorResponse(options.loaded.reason, options.errors);
  }

  const entity = options.loaded.entity;
  if (entity.status === options.targetStatus) {
    return { status: 200, body: options.buildSuccessBody(entity) };
  }
  if (entity.status !== pendingStatus) {
    return { status: 409, body: { error: "invalid_status" } };
  }

  const updated = await options.apply(entity);
  if (updated) {
    return { status: 200, body: options.buildSuccessBody(updated) };
  }

  if (options.recheck) {
    const again = await options.recheck(entity.id);
    if (again?.status === options.targetStatus) {
      return { status: 200, body: options.buildSuccessBody(again) };
    }
  }

  return { status: 409, body: { error: "invalid_status" } };
}

/**
 * 幂等取消：已 cancelled → 200；允许从 pendingStatuses 取消；其它 → 409。
 */
export async function applyIdempotentCancel<T extends { id: string; status: string }>(options: {
  loaded: TokenLookupResult<T>;
  idField: string;
  errors: ConfirmErrorNames;
  cancellableStatuses: string[];
  apply: (entity: T) => Promise<T | null>;
  buildSuccessBody: (entity: T) => Record<string, unknown>;
}): Promise<ConfirmActionResult> {
  if (!options.loaded.ok) {
    return tokenLookupErrorResponse(options.loaded.reason, options.errors);
  }

  const entity = options.loaded.entity;
  if (entity.status === "cancelled") {
    return { status: 200, body: options.buildSuccessBody(entity) };
  }
  if (!options.cancellableStatuses.includes(entity.status)) {
    return { status: 409, body: { error: "invalid_status" } };
  }

  const updated = await options.apply(entity);
  return {
    status: 200,
    body: options.buildSuccessBody(updated ?? entity),
  };
}

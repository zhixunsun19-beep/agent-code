import { createHash } from "node:crypto";

export const VISITOR_COOKIE = "visitor_id";

export function isVisitorIdShape(value: string | undefined | null): boolean {
  if (!value) return false;
  return /^[A-Za-z0-9_-]{32,64}$/.test(value);
}

/** 服务端只存 sha256，不存 cookie 原文 */
export function hashVisitorId(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function readVisitorIdFromCookieHeader(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const [name, ...rest] = part.trim().split("=");
    if (name === VISITOR_COOKIE) {
      const value = rest.join("=").trim();
      return isVisitorIdShape(value) ? value : null;
    }
  }
  return null;
}

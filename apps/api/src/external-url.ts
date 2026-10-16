/**
 * C27b：薄店家外链校验 —— 只允许 http/https，拒绝 javascript:、data:、相对路径等。
 */

export function isAllowedExternalUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  // 拒绝带用户名密码的 URL（少见且易踩坑）
  if (parsed.username || parsed.password) {
    return false;
  }
  return true;
}

/** 规范化外链；空串 / null / undefined → null；非法 → 抛错文案用的 null + false */
export function normalizeExternalUrl(
  value: unknown,
): { ok: true; url: string | null } | { ok: false } {
  if (value === null || value === undefined || value === "") {
    return { ok: true, url: null };
  }
  if (!isAllowedExternalUrl(value)) {
    return { ok: false };
  }
  return { ok: true, url: String(value).trim() };
}

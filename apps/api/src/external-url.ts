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

/** C33b：localhost / 内网 / 回环 / 链路本地 等主机名（对外输出时一律剥掉） */
export function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  // IPv6
  if (host.includes(":")) {
    return (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80") ||
      host.startsWith("::ffff:")
    );
  }
  // 纯数字主机（含十进制整数形式 IP，如 2130706433）一律当内网处理
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    const parts = host.split(".").map((x) => Number(x));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  return false;
}

/** C33b：对外输出用 —— http/https 且不是内网 / localhost */
export function isSafePublicUrl(value: unknown): value is string {
  if (!isAllowedExternalUrl(value)) return false;
  try {
    return !isPrivateOrLocalHost(new URL(value.trim()).hostname);
  } catch {
    return false;
  }
}

/**
 * C33b：写入用 —— 只允许 https，且域名在白名单（微信/抖音/美团/淘宝官方域名）里。
 */
export function isAllowlistedMiniappUrl(
  value: unknown,
  allowlist: readonly string[],
): value is string {
  if (!isSafePublicUrl(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.port && parsed.port !== "443") return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  return allowlist.some((d) => host === d || host.endsWith(`.${d}`));
}

/** C33b：写入时用的规范化（白名单版）；空 → null */
export function normalizeMiniappUrl(
  value: unknown,
  allowlist: readonly string[],
): { ok: true; url: string | null } | { ok: false } {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
    return { ok: true, url: null };
  }
  if (!isAllowlistedMiniappUrl(value, allowlist)) {
    return { ok: false };
  }
  return { ok: true, url: String(value).trim() };
}

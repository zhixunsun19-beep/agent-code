/**
 * API_TRUST_PROXY 解析（从 index.ts 抽出来，方便单测）。
 *
 * 默认 "loopback"：只信任直连对端是本机回环地址的 X-Forwarded-For（本机 Next 转发）。
 * - "off" / "false" / "none" / 空串 → false（完全不信代理）；
 * - 逗号分隔的列表，每项是 proxy-addr 认的 "loopback" / "linklocal" / "uniquelocal"，或 IP / CIDR 网段；
 * - "true" / "1" / "yes" / "*" / "all" 一律**拒绝启动**并报错：它们等于信任所有人，限速能被伪造的头绕过；
 * - 其他看不懂的写法同样报错，不静默当成某个字符串。
 */
import { isIP } from "node:net";

export class TrustProxyConfigError extends Error {}

const KEYWORDS = new Set(["loopback", "linklocal", "uniquelocal"]);
const OFF = new Set(["", "off", "false", "none", "no", "0"]);
const TRUST_EVERYONE = new Set(["true", "1", "yes", "on", "*", "all"]);

function isValidEntry(entry: string): boolean {
  if (KEYWORDS.has(entry)) return true;
  const [addr, prefix, ...rest] = entry.split("/");
  if (rest.length > 0 || !addr) return false;
  const family = isIP(addr);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

/** 前缀长度为 0 的网段（0.0.0.0/0、::/0）覆盖全部地址，等于信任任何来源 */
function isMatchAll(entry: string): boolean {
  const [, prefix] = entry.split("/");
  return prefix !== undefined && Number(prefix) === 0;
}

export function resolveTrustProxy(raw: string | undefined): false | string[] {
  const value = (raw ?? "loopback").trim().toLowerCase();
  if (OFF.has(value)) return false;
  if (TRUST_EVERYONE.has(value)) {
    throw new TrustProxyConfigError(
      `API_TRUST_PROXY=${raw} 等于信任任何来源的 X-Forwarded-For，限速会被伪造的头绕过，已拒绝。` +
        `请填 "loopback"（默认）、"off"，或受信代理的地址 / 网段（逗号分隔，如 "loopback,10.0.0.0/8"）。`,
    );
  }
  const entries = value.split(",").map((part) => part.trim());
  const matchAll = entries.filter((entry) => isValidEntry(entry) && isMatchAll(entry));
  if (matchAll.length > 0) {
    throw new TrustProxyConfigError(
      `API_TRUST_PROXY 里的 ${matchAll.map((m) => JSON.stringify(m)).join("、")} 覆盖所有地址，等于信任任何来源的 X-Forwarded-For，` +
        `限速会被伪造的头绕过，已拒绝。请只填受信代理的具体地址或较小的网段。`,
    );
  }
  const bad = entries.filter((entry) => !isValidEntry(entry));
  if (bad.length > 0) {
    throw new TrustProxyConfigError(
      `API_TRUST_PROXY 里有看不懂的项：${bad.map((b) => JSON.stringify(b)).join("、")}。` +
        `只接受 loopback / linklocal / uniquelocal、IP 或 IP/掩码，逗号分隔；关闭请填 off。`,
    );
  }
  return entries;
}

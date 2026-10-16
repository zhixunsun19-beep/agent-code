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

/** IPv4 地址在 IPv6 空间里的映射位置：::ffff:0:0/96 */
const MAPPED_BASE = 0xffffn << 32n;
const MAPPED_END = MAPPED_BASE | 0xffffffffn;
const ALL_END = (1n << 128n) - 1n;

/** 把 IPv4 / IPv6 文本解析成 128 位整数（IPv4 按映射位置 ::ffff:a.b.c.d 放） */
function toBigInt(addr: string): bigint | null {
  const family = isIP(addr);
  if (family === 4) {
    const [a, b, c, d] = addr.split(".").map(Number) as [number, number, number, number];
    return MAPPED_BASE | (BigInt(a) << 24n) | (BigInt(b) << 16n) | (BigInt(c) << 8n) | BigInt(d);
  }
  if (family !== 6) return null;
  let text = addr.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  // 末尾的 IPv4 写法（::ffff:1.2.3.4）换成两组十六进制
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const [a, b, c, d] = tail.split(".").map(Number) as [number, number, number, number];
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest, ...more] = text.split("::");
  if (more.length > 0) return null;
  const headParts = head ? head.split(":") : [];
  const restParts = rest === undefined ? [] : rest ? rest.split(":") : [];
  const missing = 8 - headParts.length - restParts.length;
  if (rest === undefined ? missing !== 0 : missing < 0) return null;
  const groups = [...headParts, ...Array(rest === undefined ? 0 : missing).fill("0"), ...restParts];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) value = (value << 16n) | BigInt(parseInt(g || "0", 16));
  return value;
}

/** 条目 → 128 位空间里的闭区间；关键字（loopback 等）不是任意网段，返回 null */
function toRange(entry: string): [bigint, bigint] | null {
  if (KEYWORDS.has(entry)) return null;
  const [addr, prefix] = entry.split("/") as [string, string | undefined];
  const value = toBigInt(addr);
  if (value === null) return null;
  const isV4 = isIP(addr) === 4;
  const bits = prefix === undefined ? 128 : Number(prefix) + (isV4 ? 96 : 0);
  const host = 128n - BigInt(bits);
  const mask = (1n << host) - 1n;
  const start = value & ~mask & ALL_END;
  return [start, start | mask];
}

/** 并集是否覆盖整个 [lo, hi] */
function covers(ranges: Array<[bigint, bigint]>, lo: bigint, hi: bigint): boolean {
  const sorted = [...ranges].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  let next = lo; // 还没被覆盖的最小地址
  for (const [start, end] of sorted) {
    if (start > next) break;
    if (end >= next) next = end + 1n;
    if (next > hi) return true;
  }
  return next > hi;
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
  const bad = entries.filter((entry) => !isValidEntry(entry));
  if (bad.length > 0) {
    throw new TrustProxyConfigError(
      `API_TRUST_PROXY 里有看不懂的项：${bad.map((b) => JSON.stringify(b)).join("、")}。` +
        `只接受 loopback / linklocal / uniquelocal、IP 或 IP/掩码，逗号分隔；关闭请填 off。`,
    );
  }
  // 逐项 /0 的、拆开写的（0.0.0.0/1,128.0.0.0/1）、IPv4 映射写法（::ffff:0:0/96）……
  // 只要这些条目合起来覆盖「全部 IPv4」或「全部地址」，就等于信任任何来源，拒绝启动。
  const ranges = entries.map(toRange).filter((r): r is [bigint, bigint] => r !== null);
  if (covers(ranges, 0n, ALL_END) || covers(ranges, MAPPED_BASE, MAPPED_END)) {
    throw new TrustProxyConfigError(
      `API_TRUST_PROXY=${JSON.stringify(entries.join(","))} 合起来覆盖了所有 IPv4（或所有）地址，等于信任任何来源的 X-Forwarded-For，` +
        `限速会被伪造的头绕过，已拒绝。请只填受信代理的具体地址或较小的网段。`,
    );
  }
  return entries;
}

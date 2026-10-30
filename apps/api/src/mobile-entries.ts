/**
 * C36a：手机入口。平台 + 给人看的文案 + 站内搜索词；url 可空。
 * 没有确认过的白名单链接就不填 url，禁止编造。
 */

import type { MobileEntry, MobileEntryPlatform } from "@agent-code/db";

import { isAllowlistedMiniappUrl, normalizeMiniappUrl } from "./external-url";
import { MINIAPP_DOMAIN_ALLOWLIST } from "./shop-onboard-rules";

export const MOBILE_PLATFORMS = ["wechat_mp", "meituan", "taobao", "douyin", "app"] as const;

export const MOBILE_ENTRY_LIMITS = {
  maxItems: 6,
  maxLabelChars: 40,
  maxHintChars: 80,
} as const;

const PLATFORM_LABEL: Record<MobileEntryPlatform, string> = {
  wechat_mp: "微信",
  meituan: "美团",
  taobao: "淘宝",
  douyin: "抖音",
  app: "手机 App",
};

function chars(s: string): number {
  return [...s].length;
}

export function platformFromHostname(hostname: string): MobileEntryPlatform {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "meituan.com" || host.endsWith(".meituan.com")) return "meituan";
  if (
    host === "douyin.com" ||
    host.endsWith(".douyin.com") ||
    host === "iesdouyin.com" ||
    host.endsWith(".iesdouyin.com")
  ) {
    return "douyin";
  }
  if (
    host === "taobao.com" ||
    host.endsWith(".taobao.com") ||
    host === "tmall.com" ||
    host.endsWith(".tmall.com") ||
    host === "tb.cn" ||
    host.endsWith(".tb.cn")
  ) {
    return "taobao";
  }
  return "wechat_mp";
}

/** 旧 external_url 读成一条入口；不在白名单（含 javascript:）则当没有。 */
export function entryFromLegacyUrl(url: string | null | undefined, name: string): MobileEntry | null {
  const norm = normalizeMiniappUrl(url, MINIAPP_DOMAIN_ALLOWLIST);
  if (!norm.ok || !norm.url) return null;
  let platform: MobileEntryPlatform = "wechat_mp";
  try {
    platform = platformFromHostname(new URL(norm.url).hostname);
  } catch {
    platform = "wechat_mp";
  }
  const hint = name.trim() || "店铺";
  return {
    platform,
    label: "店铺外链",
    search_hint: [...hint].slice(0, MOBILE_ENTRY_LIMITS.maxHintChars).join(""),
    url: norm.url,
    verified: false,
  };
}

/**
 * 写入校验。整段空数组合法（占位店没有手机入口）。
 * 有 url 则必须过现有域名白名单，否则失败（接口回 400）。
 */
export function validateMobileEntries(
  raw: unknown,
  options: { allowVerified?: boolean } = {},
): { ok: true; entries: MobileEntry[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, entries: [] };
  if (!Array.isArray(raw)) return { ok: false, error: "手机入口必须是数组" };
  if (raw.length > MOBILE_ENTRY_LIMITS.maxItems) {
    return { ok: false, error: `手机入口最多 ${MOBILE_ENTRY_LIMITS.maxItems} 条` };
  }
  const entries: MobileEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "手机入口格式不对" };
    }
    const row = item as Record<string, unknown>;
    const platform = row.platform;
    if (typeof platform !== "string" || !(MOBILE_PLATFORMS as readonly string[]).includes(platform)) {
      return { ok: false, error: "platform 只能是 wechat_mp、meituan、taobao、douyin、app" };
    }
    const label = typeof row.label === "string" ? row.label.trim() : "";
    const hint = typeof row.search_hint === "string" ? row.search_hint.trim() : "";
    if (!label || !hint) return { ok: false, error: "label 和 search_hint 必填" };
    if (chars(label) > MOBILE_ENTRY_LIMITS.maxLabelChars) {
      return { ok: false, error: `label 最多 ${MOBILE_ENTRY_LIMITS.maxLabelChars} 字` };
    }
    if (chars(hint) > MOBILE_ENTRY_LIMITS.maxHintChars) {
      return { ok: false, error: `search_hint 最多 ${MOBILE_ENTRY_LIMITS.maxHintChars} 字` };
    }
    const entry: MobileEntry = {
      platform: platform as MobileEntryPlatform,
      label,
      search_hint: hint,
    };
    if (row.url !== undefined && row.url !== null && row.url !== "") {
      const norm = normalizeMiniappUrl(row.url, MINIAPP_DOMAIN_ALLOWLIST);
      if (!norm.ok || !norm.url) return { ok: false, error: "url 不在白名单" };
      entry.url = norm.url;
    }
    if (row.verified === true) {
      if (!options.allowVerified) return { ok: false, error: "店主不能自行标记外链已核验" };
      if (!entry.url) return { ok: false, error: "已核验必须带白名单 https，无核实 URL 不编链接" };
      entry.verified = true;
    } else {
      entry.verified = false;
    }
    entries.push(entry);
  }
  return { ok: true, entries };
}

/** 读库：有结构化入口就用它（脏 url 剥掉）；否则把旧 external_url 读成一条。 */
export function readMobileEntries(
  stored: unknown,
  legacyUrl: string | null | undefined,
  name: string,
): MobileEntry[] {
  if (Array.isArray(stored) && stored.length > 0) {
    const out: MobileEntry[] = [];
    for (const item of stored) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const platform = row.platform;
      const label = typeof row.label === "string" ? row.label.trim() : "";
      const hint = typeof row.search_hint === "string" ? row.search_hint.trim() : "";
      if (typeof platform !== "string" || !(MOBILE_PLATFORMS as readonly string[]).includes(platform)) continue;
      if (!label || !hint) continue;
      const entry: MobileEntry = {
        platform: platform as MobileEntryPlatform,
        label,
        search_hint: hint,
        verified: row.verified === true,
      };
      if (row.url !== undefined && row.url !== null && row.url !== "") {
        const norm = normalizeMiniappUrl(row.url, MINIAPP_DOMAIN_ALLOWLIST);
        if (norm.ok && norm.url) entry.url = norm.url;
      }
      out.push(entry);
    }
    if (out.length > 0) return out;
  }
  const legacy = entryFromLegacyUrl(legacyUrl, name);
  return legacy ? [legacy] : [];
}

export function platformSpoken(platform: MobileEntryPlatform): string {
  return PLATFORM_LABEL[platform];
}

/** 仅运营已核验且过白名单的 https 可点。 */
export function clickableEntryUrl(entry: MobileEntry): string | null {
  if (entry.verified !== true) return null;
  if (entry.url && isAllowlistedMiniappUrl(entry.url, MINIAPP_DOMAIN_ALLOWLIST)) return entry.url;
  return null;
}

/** 对外展示：未核验的 url 剥掉，只留搜法文案。 */
export function publicizeMobileEntries(entries: MobileEntry[]): MobileEntry[] {
  return entries.map((entry) => {
    const clickable = clickableEntryUrl(entry);
    const out: MobileEntry = {
      platform: entry.platform,
      label: entry.label,
      search_hint: entry.search_hint,
      verified: entry.verified === true,
    };
    if (clickable) out.url = clickable;
    return out;
  });
}

export function clickableShopUrl(entries: MobileEntry[]): string | null {
  for (const entry of entries) {
    const url = clickableEntryUrl(entry);
    if (url) return url;
  }
  return null;
}

/** 给人看的一句。有已核验白名单 url 才带链接；否则只说去哪个 App 搜什么。 */
export function entryPlainText(entry: MobileEntry): string {
  const url = clickableEntryUrl(entry);
  if (url) {
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      host = "";
    }
    const demo =
      host === "example.com" ||
      host.endsWith(".example.com") ||
      /演示|demo/i.test(entry.label) ||
      /演示|demo/i.test(entry.search_hint);
    return demo ? `${entry.label}：${url}（演示链接，非真实下单）` : `${entry.label}：${url}`;
  }
  if (entry.label) return entry.label;
  return `请打开${platformSpoken(entry.platform)}搜：${entry.search_hint}`;
}

export function formatMobileGuidance(entries: MobileEntry[], limit = 3): string {
  return entries.slice(0, limit).map((entry) => entryPlainText(entry)).join("；");
}

export const NO_MOBILE_ENTRY_HINT = "这家还没挂手机入口，我不能编链接";

/** C43b：未核入口统一句；有 verified 只出链，无则搜索引导，不编 https。 */
export const UNVERIFIED_PURCHASE_LINE = "暂无已核验的官方购买入口";
export const UNOFFICIAL_SEARCH_GUIDE =
  "请到品牌官方渠道或美团等平台搜索该店，没有核验过的链接我不会编";
export const UNNAMED_WRITE_GUIDE =
  "请先问某家店在哪或怎么买；我不会代下单、预约或代付，也不会编购买链接";

export function verifiedEntryUrls(entries: MobileEntry[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    const url = clickableEntryUrl(entry);
    if (url) out.push(url);
  }
  return out;
}

/** 无 verified：统一未核句 + 品牌官方/美团等搜索引导（不写假 https）。 */
export function formatUnverifiedPurchaseGuidance(entries: MobileEntry[], limit = 3): string {
  const search = formatMobileGuidance(
    entries.filter((entry) => !clickableEntryUrl(entry)),
    limit,
  );
  if (search) return `${UNVERIFIED_PURCHASE_LINE}。${search}`;
  return `${UNVERIFIED_PURCHASE_LINE}。${UNOFFICIAL_SEARCH_GUIDE}`;
}

/** 有 verified 只出已核验入口文案（含演示标注）；否则走未核搜索引导。 */
export function formatNamedPurchaseGuidance(entries: MobileEntry[]): string {
  const verified = entries.filter((entry) => Boolean(clickableEntryUrl(entry)));
  if (verified.length > 0) return verified.map((entry) => entryPlainText(entry)).join("；");
  return formatUnverifiedPurchaseGuidance(entries);
}

/**
 * C40a：组装可回复 URL。只收运营已核验且可点的 https。
 * 未核验的 entry.url / 裸 external_url 一律不进名单，避免误 paint。
 */
export function collectAllowedReplyUrls(
  merchants: Array<{
    external_url?: string | null;
    mobile_entries?: MobileEntry[];
  }>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const merchant of merchants) {
    for (const entry of merchant.mobile_entries ?? []) {
      const url = clickableEntryUrl(entry);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

/** 顾客可见正文：只保留本轮已核验白名单 https，其余 http(s) 剥掉。 */
export function stripUnverifiedHttpUrls(text: string, allowed: Iterable<string>): string {
  const allow = [...allowed].filter((url) => url.length > 0);
  const stripped = text.replace(/https?:\/\/[^\s)）】>，。；"'<>]+/gi, (match) => {
    let url = match;
    while (/[),.;，。；]+$/.test(url)) url = url.slice(0, -1);
    if (allow.some((item) => url === item || url.startsWith(item) || item.startsWith(url))) return match;
    return "";
  });
  return stripped.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([。；;！!？?])/g, "$1").trim();
}

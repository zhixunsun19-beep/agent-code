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
  };
}

/**
 * 写入校验。整段空数组合法（占位店没有手机入口）。
 * 有 url 则必须过现有域名白名单，否则失败（接口回 400）。
 */
export function validateMobileEntries(
  raw: unknown,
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
      };
      if (typeof row.url === "string" && isAllowlistedMiniappUrl(row.url, MINIAPP_DOMAIN_ALLOWLIST)) {
        entry.url = row.url.trim();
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

/** 给人看的一句。有白名单 url 才带链接；否则只说去哪个 App 搜什么。 */
export function entryPlainText(entry: MobileEntry): string {
  if (entry.url && isAllowlistedMiniappUrl(entry.url, MINIAPP_DOMAIN_ALLOWLIST)) {
    return `${entry.label}：${entry.url}`;
  }
  if (entry.label) return entry.label;
  return `请打开${platformSpoken(entry.platform)}搜：${entry.search_hint}`;
}

export function formatMobileGuidance(entries: MobileEntry[], limit = 3): string {
  return entries.slice(0, limit).map((entry) => entryPlainText(entry)).join("；");
}

export const NO_MOBILE_ENTRY_HINT = "这家还没挂手机入口，我不能编链接";

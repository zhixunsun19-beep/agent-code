/**
 * C49b：3003 店卡行动。有已核验白名单 https 才可跳；否则只给搜索引导，不编假链。
 */
export type ShopCardEntry = {
  platform: string;
  label: string;
  search_hint: string;
  verified?: boolean;
  url?: string | null;
};

export type ShopCardMerchant = {
  id: string;
  name: string;
  type?: string;
  tags?: string[];
  external_url?: string | null;
  mobile_entries?: ShopCardEntry[];
  floor_label?: string | null;
  shop_category?: string | null;
  logo_url?: string | null;
};

export function shopCardHref(
  merchant: ShopCardMerchant,
  allow: (url: unknown) => boolean,
): string | null {
  if (merchant.external_url && allow(merchant.external_url)) {
    return merchant.external_url;
  }
  for (const entry of merchant.mobile_entries ?? []) {
    if (entry.verified && entry.url && allow(entry.url)) {
      return entry.url;
    }
  }
  return null;
}

export function shopCardSearchHints(merchant: ShopCardMerchant): string[] {
  const hints = (merchant.mobile_entries ?? [])
    .filter((entry) => !entry.verified || !entry.url)
    .map((entry) => entry.label.trim() || (entry.search_hint ? `去搜：${entry.search_hint}` : ""))
    .filter((label) => label.length > 0);
  if (hints.length > 0) return hints;
  return [`去微信/美团/淘宝搜：${merchant.name}`];
}

export const SHOP_CARD_ACTION_LABEL = "去官网 / 小程序看看";

export const CATEGORY_TONES: Record<string, string> = {
  服装: "bg-rose-100 text-rose-800",
  运动鞋: "bg-sky-100 text-sky-800",
  球鞋: "bg-sky-100 text-sky-800",
  运动: "bg-sky-100 text-sky-800",
  餐饮: "bg-amber-100 text-amber-900",
  茶饮: "bg-amber-100 text-amber-900",
  咖啡: "bg-amber-100 text-amber-900",
  美妆: "bg-fuchsia-100 text-fuchsia-800",
  数码: "bg-indigo-100 text-indigo-800",
  首饰: "bg-yellow-100 text-yellow-900",
  影院: "bg-violet-100 text-violet-800",
};

export const DEFAULT_CATEGORY_TONE = "bg-teal-800 text-white";

export function shopCardCategory(merchant: {
  type?: string;
  shop_category?: string | null;
  tags?: string[];
}): string {
  if (merchant.type === "restaurant") return "餐饮";
  if (merchant.type === "cinema") return "影院";
  if (merchant.shop_category && merchant.shop_category.trim()) return merchant.shop_category.trim();
  const tag = (merchant.tags ?? []).find((item) => item.trim().length > 0);
  return tag ?? "其他";
}

export function shopCardTone(category: string): string {
  return CATEGORY_TONES[category] ?? DEFAULT_CATEGORY_TONE;
}

/** 店名首字（中文或字母数字）；没有可用字符时用「店」，不用人形占位。 */
export function monogramInitial(name: string): string {
  const chars = [...name.trim()];
  for (const ch of chars) {
    if (/[\s"'「」『』（）()【】\[\]·.,，。、]/u.test(ch)) continue;
    return ch.toUpperCase();
  }
  return "店";
}

export function isTrustedLogoUrl(url: string | null | undefined, allow: (value: unknown) => boolean): url is string {
  return Boolean(url && url.startsWith("https://") && allow(url) && url.length <= 2000);
}

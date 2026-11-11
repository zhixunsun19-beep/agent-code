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
  floor?: number | null;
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

const LOCAL_LOGO = /^\/logos\/[a-z0-9][a-z0-9._-]*\.(png|svg|webp|jpe?g)$/i;

/** 只接受本站 /logos/ 静态资源，不外链品牌官网图。 */
export function isLocalLogoPath(url: string | null | undefined): url is string {
  return typeof url === "string" && LOCAL_LOGO.test(url);
}

export function isTrustedLogoUrl(url: string | null | undefined, _allow?: (value: unknown) => boolean): url is string {
  return isLocalLogoPath(url);
}

export const CATEGORY_GROUP_ORDER = [
  "服装",
  "运动鞋",
  "球鞋",
  "运动",
  "美妆",
  "首饰",
  "数码",
  "茶饮",
  "咖啡",
  "餐饮",
  "影院",
  "其他",
] as const;

export type ShopCardGroup = {
  category: string;
  merchants: ShopCardMerchant[];
};

/** 已知楼层按数字从低到高（地下为负）；楼层待确认排在组内最后。不编造楼层。 */
export function shopCardFloorRank(merchant: { floor?: number | null }): number {
  return typeof merchant.floor === "number" && Number.isFinite(merchant.floor)
    ? merchant.floor
    : Number.POSITIVE_INFINITY;
}

function categoryGroupRank(category: string): number {
  if (category === "其他") return CATEGORY_GROUP_ORDER.length + 1;
  const index = CATEGORY_GROUP_ORDER.indexOf(category as (typeof CATEGORY_GROUP_ORDER)[number]);
  return index === -1 ? CATEGORY_GROUP_ORDER.length : index;
}

export function groupShopCards(merchants: ShopCardMerchant[]): ShopCardGroup[] {
  const buckets = new Map<string, ShopCardMerchant[]>();
  for (const merchant of merchants) {
    const category = shopCardCategory(merchant);
    const list = buckets.get(category) ?? [];
    list.push(merchant);
    buckets.set(category, list);
  }
  return [...buckets.keys()]
    .sort((left, right) => {
      const delta = categoryGroupRank(left) - categoryGroupRank(right);
      if (delta !== 0) return delta;
      return left.localeCompare(right, "zh");
    })
    .map((category) => ({
      category,
      merchants: [...(buckets.get(category) ?? [])].sort((left, right) => {
        const delta = shopCardFloorRank(left) - shopCardFloorRank(right);
        if (delta !== 0) return delta;
        return left.name.localeCompare(right.name, "zh");
      }),
    }));
}

export const ASK_THIS_SHOP = "问问这家";

/** 后端已有 followups；只接受非空短句，不含链接。 */
export function parseFollowups(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const text = entry.trim();
    if (!text || /https?:\/\//i.test(text) || text.length > 80) continue;
    items.push(text);
  }
  return items;
}

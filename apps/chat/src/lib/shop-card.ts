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
  external_url?: string | null;
  mobile_entries?: ShopCardEntry[];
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

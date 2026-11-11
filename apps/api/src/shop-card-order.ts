/**
 * C51b：店卡展示顺序必须与 3003 业态分组、组内楼层排序一致，
 * 「第二家」按这个顺序解析，而不是种子表行号或未分组前的内部顺序。
 */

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

export type DisplayMerchant = {
  name: string;
  type?: string;
  tags?: string[];
  shop_category?: string | null;
  floor?: number | null;
};

export function displayShopCategory(merchant: DisplayMerchant): string {
  if (merchant.type === "restaurant") return "餐饮";
  if (merchant.type === "cinema") return "影院";
  if (merchant.shop_category && merchant.shop_category.trim()) return merchant.shop_category.trim();
  const tag = (merchant.tags ?? []).find((item) => item.trim().length > 0);
  return tag ?? "其他";
}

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

/** 按业态分组、组内已知楼层从低到高（待确认最后），再展平为用户可见顺序。 */
export function orderMerchantsForDisplay<T extends DisplayMerchant>(merchants: T[]): T[] {
  const buckets = new Map<string, T[]>();
  for (const merchant of merchants) {
    const category = displayShopCategory(merchant);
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
    .flatMap((category) =>
      [...(buckets.get(category) ?? [])].sort((left, right) => {
        const delta = shopCardFloorRank(left) - shopCardFloorRank(right);
        if (delta !== 0) return delta;
        return left.name.localeCompare(right.name, "zh");
      }),
    );
}

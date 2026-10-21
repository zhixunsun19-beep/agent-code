/**
 * C32a：点名一家薄店（店名 / 唯一品类），不走对比。
 * 多家同名不乱选；「有没有服装和首饰店」这类只问有没有的句子不进对比。
 */

import { asksExistenceOnly, detectCategory } from "./mall-memory";
import { baseName, findNamedMerchants } from "./mall-ask-rules";

export type NamedShopLike = {
  id: string;
  name: string;
  type: string;
  tags?: string[];
};

export type NamedShopResolution<T extends NamedShopLike> =
  | { kind: "none"; shops: T[] }
  | { kind: "one"; shops: T[] }
  | { kind: "many"; shops: T[] }
  | { kind: "ambiguous"; shops: T[] };

export { asksExistenceOnly };

/** 用户点名要商场去问那一家（问问 / 问一下 / 帮我问） */
export function asksNamedShopAsk(text: string): boolean {
  if (asksExistenceOnly(text)) return false;
  return /(问问|问一下|帮我问)/.test(text);
}

function genericOnly<T extends NamedShopLike>(merchants: T[]): T[] {
  return merchants.filter((m) => m.type === "generic");
}

function categoryHits<T extends NamedShopLike>(category: string, merchants: T[]): T[] {
  return merchants.filter((m) => {
    const tags = m.tags ?? [];
    return tags.includes(category) || m.name.includes(category);
  });
}

/**
 * 点名解析：店名精确/包含（沿用 findNamedMerchants 别名）；
 * 「首饰店」这类唯一品类也能直达；多家同名 → ambiguous。
 */
export function resolveNamedGenericShops<T extends NamedShopLike>(
  question: string,
  merchants: T[],
): NamedShopResolution<T> {
  const generics = genericOnly(merchants);
  const named = findNamedMerchants(question, generics);

  const grouped = new Map<string, T[]>();
  for (const shop of named) {
    const key = baseName(shop.name);
    const list = grouped.get(key) ?? [];
    list.push(shop);
    grouped.set(key, list);
  }
  for (const group of grouped.values()) {
    if (group.length > 1) {
      return { kind: "ambiguous", shops: group };
    }
  }

  if (named.length >= 2) {
    return { kind: "many", shops: named };
  }
  if (named.length === 1) {
    return { kind: "one", shops: named };
  }

  const category = detectCategory(question);
  if (category && new RegExp(`${category}店`).test(question)) {
    const hits = categoryHits(category, generics);
    if (hits.length === 1) {
      return { kind: "one", shops: hits };
    }
    if (hits.length > 1) {
      const names = new Set(hits.map((h) => baseName(h.name)));
      return names.size === 1
        ? { kind: "ambiguous", shops: hits }
        : { kind: "many", shops: hits };
    }
  }

  return { kind: "none", shops: [] };
}

export function formatAmbiguousShops(shops: Array<{ name: string }>): string {
  const names = shops.map((s) => `「${s.name}」`).join("、");
  return `有几家都能对上：${names}。你想问哪一家？`;
}

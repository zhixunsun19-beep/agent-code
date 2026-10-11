/**
 * 外部 recommend_items：服务端按人数/预算配好一桌，价格一律服务端核算。
 * 外部传入的任何价格字段在 schema 层已被拒掉。
 */

import { menuCategories, menuItems, type Db, type MenuTag } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";

import {
  formatYuan,
  renderBillText,
  type RecommendConstraints,
} from "./recommend";
import { isSoldOutToday, loadDailyStock, stockBusinessDate } from "./menu-stock";

export type ExternalRecommendInput = {
  party_size?: number;
  budget_cents?: number;
  constraints?: RecommendConstraints;
};

/** 菜单分类 → 配菜角色（按分类名关键词匹配） */
export type DishKind = "cold" | "hot" | "soup" | "staple" | "drink" | "other";

export const DISH_KIND_LABEL: Record<Exclude<DishKind, "other">, string> = {
  cold: "凉菜",
  hot: "热菜",
  soup: "汤",
  staple: "主食",
  drink: "饮品",
};

/**
 * 分类名 → 角色：
 * - 凉菜：含「凉菜」「冷菜」
 * - 汤：含「汤」
 * - 主食：含「主食」或（「饭」「面」且非饮品）
 * - 饮品：含「饮品」「饮料」「茶」「酒」
 * - 热菜：含「热菜」「热炒」「主菜」「握」「寿司」「刺身」「烤」「炙」；其余带「菜」的也算热菜
 */
export function classifyCategoryName(categoryName: string): DishKind {
  const n = categoryName.trim();
  if (!n) return "other";
  if (/凉菜|冷菜/.test(n)) return "cold";
  if (/汤/.test(n)) return "soup";
  if (/饮品|饮料|茶|酒/.test(n)) return "drink";
  if (/主食/.test(n) || (/[饭面]/.test(n) && !/汤/.test(n))) return "staple";
  if (/热菜|热炒|主菜|握|寿司|刺身|烤|炙/.test(n)) return "hot";
  if (/菜/.test(n)) return "hot";
  return "other";
}

type Candidate = {
  id: string;
  name: string;
  priceCents: number;
  spicyLevel: number;
  tags: MenuTag[];
  categoryId: string;
  categoryName: string;
  kind: DishKind;
};

export type PickedLine = {
  item_id: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  subtotal_cents: number;
  reason: string;
  kind: DishKind;
  category_name: string;
};

export type TableRecommendation = {
  party_size: number;
  budget_cents: number | null;
  within_budget: boolean | null;
  budget_shortfall_cents: number;
  total_cents: number;
  per_capita_cents: number;
  missing_categories: string[];
  items: PickedLine[];
  /** 不含主食、饮品的菜道数 */
  dish_count: number;
  highlights: Array<{
    name: string;
    unit_price_cents: number;
    quantity: number;
    subtotal_cents: number;
    reason: string;
  }>;
  bill_text: string;
};

function passesConstraints(item: Candidate, constraints: RecommendConstraints | undefined): boolean {
  if (!constraints) {
    return true;
  }
  if (constraints.no_spicy === true && item.spicyLevel > 0) {
    return false;
  }
  if (constraints.vegetarian === true && !item.tags.includes("vegetarian")) {
    return false;
  }
  if (constraints.no_cilantro === true && item.tags.includes("contains_cilantro")) {
    return false;
  }
  if (constraints.no_peanut === true && item.tags.includes("contains_peanut")) {
    return false;
  }
  return true;
}

function sortPreferSignature(items: Candidate[]): Candidate[] {
  return [...items].sort((a, b) => {
    const aSig = a.tags.includes("signature") ? 0 : 1;
    const bSig = b.tags.includes("signature") ? 0 : 1;
    if (aSig !== bSig) return aSig - bSig;
    return a.priceCents - b.priceCents;
  });
}

function lineFrom(item: Candidate, quantity: number, reason: string): PickedLine {
  const qty = Math.max(1, quantity);
  return {
    item_id: item.id,
    name: item.name,
    quantity: qty,
    unit_price_cents: item.priceCents,
    subtotal_cents: item.priceCents * qty,
    reason,
    kind: item.kind,
    category_name: item.categoryName,
  };
}

function sumCents(lines: PickedLine[]): number {
  return lines.reduce((s, l) => s + l.subtotal_cents, 0);
}

function isDishKind(kind: DishKind): boolean {
  return kind === "cold" || kind === "hot" || kind === "soup" || kind === "other";
}

function dishCount(lines: PickedLine[]): number {
  return lines.filter((l) => isDishKind(l.kind)).length;
}

/**
 * 按人数配一桌：菜道数约人数+1（主食/饮品不计道数）；有凉菜/热菜/汤则尽量都上，热菜占大头；
 * 主食、饮品按人数给份数。预算内尽量贴近不超；不够则减道数但每类至少留一样。
 */
export function pickFullTable(
  candidates: Candidate[],
  partySize: number,
  budgetCents: number | undefined,
): TableRecommendation {
  const filtered = candidates.filter((item) => item.priceCents > 0);
  const byKind: Record<DishKind, Candidate[]> = {
    cold: [],
    hot: [],
    soup: [],
    staple: [],
    drink: [],
    other: [],
  };
  for (const item of filtered) {
    byKind[item.kind].push(item);
  }
  for (const kind of Object.keys(byKind) as DishKind[]) {
    byKind[kind] = sortPreferSignature(byKind[kind]);
  }

  const missing_categories: string[] = [];
  for (const kind of ["cold", "hot", "soup", "staple", "drink"] as const) {
    if (byKind[kind].length === 0) {
      missing_categories.push(DISH_KIND_LABEL[kind]);
    }
  }

  const targetDishes = Math.max(partySize + 1, 2);
  const availableDishKinds = (["cold", "soup", "hot", "other"] as const).filter(
    (k) => byKind[k].length > 0,
  );

  /** 先组「理想桌」：每类至少 1（有的话），其余补热菜/其他 */
  const ideal: PickedLine[] = [];
  const usedIds = new Set<string>();

  const takeOne = (pool: Candidate[], reason: string): boolean => {
    for (const item of pool) {
      if (usedIds.has(item.id)) continue;
      usedIds.add(item.id);
      ideal.push(lineFrom(item, 1, reason));
      return true;
    }
    return false;
  };

  if (byKind.cold.length > 0) {
    takeOne(byKind.cold, "凉菜开胃");
  }
  if (byKind.soup.length > 0) {
    takeOne(byKind.soup, "配汤一道");
  }
  // 热菜至少一道（有的话）
  if (byKind.hot.length > 0) {
    takeOne(
      byKind.hot,
      byKind.hot[0]!.tags.includes("signature") ? "招牌热菜" : "热菜主菜",
    );
  } else if (byKind.other.length > 0) {
    takeOne(byKind.other, "店内推荐");
  }

  // 补到 targetDishes：优先热菜，再凉菜/汤/其他
  const fillPools: Candidate[] = [
    ...byKind.hot,
    ...byKind.cold,
    ...byKind.soup,
    ...byKind.other,
  ];
  for (const item of sortPreferSignature(fillPools)) {
    if (dishCount(ideal) >= targetDishes) break;
    if (usedIds.has(item.id)) continue;
    usedIds.add(item.id);
    const reason = item.tags.includes("signature")
      ? "招牌菜，适合分享"
      : item.kind === "hot"
        ? "热菜搭配"
        : item.kind === "cold"
          ? "再加一道凉菜"
          : item.kind === "soup"
            ? "再加一道汤"
            : "搭配丰富口味";
    ideal.push(lineFrom(item, 1, reason));
  }

  // 主食：优先名称含「米饭」的，份数=人数
  const staplePool = byKind.staple;
  let stapleLine: PickedLine | null = null;
  if (staplePool.length > 0) {
    const rice =
      staplePool.find((i) => /米饭|白饭/.test(i.name)) ?? staplePool[0]!;
    stapleLine = lineFrom(rice, partySize, `主食按人数 ${partySize} 份`);
  }

  // 饮品：约每人 1 份
  let drinkLine: PickedLine | null = null;
  if (byKind.drink.length > 0) {
    const drink = byKind.drink[0]!;
    drinkLine = lineFrom(drink, partySize, `饮品约每人 1 份`);
  }

  const withSides = (dishes: PickedLine[]): PickedLine[] => {
    const out = [...dishes];
    if (stapleLine) out.push(stapleLine);
    if (drinkLine) out.push(drinkLine);
    return out;
  };

  /** 在预算内尽量贴近：从理想桌往下减热菜（非「每类保底」的那些） */
  let dishes = [...ideal];
  const budget = budgetCents;

  const totalOf = (lines: PickedLine[]) => sumCents(withSides(lines));

  if (budget !== undefined) {
    // 保底：每个有货的菜类至少留 1 道
    const minKeep = new Set<string>();
    for (const kind of availableDishKinds) {
      const keep = dishes.find((d) => d.kind === kind);
      if (keep) minKeep.add(keep.item_id);
    }

    while (totalOf(dishes) > budget && dishes.length > minKeep.size) {
      // 从后往前删非保底（通常是后加的热菜）
      let removed = false;
      for (let i = dishes.length - 1; i >= 0; i -= 1) {
        const line = dishes[i]!;
        if (minKeep.has(line.item_id)) continue;
        dishes.splice(i, 1);
        removed = true;
        break;
      }
      if (!removed) break;
    }

    // 仍超预算：尝试换更便宜的保底菜
    if (totalOf(dishes) > budget) {
      dishes = dishes.map((line) => {
        const pool = byKind[line.kind];
        if (pool.length === 0) return line;
        const cheapest = [...pool].sort((a, b) => a.priceCents - b.priceCents)[0]!;
        if (cheapest.priceCents < line.unit_price_cents) {
          return lineFrom(cheapest, 1, line.reason);
        }
        return line;
      });
      // 去重
      const seen = new Set<string>();
      dishes = dishes.filter((l) => {
        if (seen.has(l.item_id)) return false;
        seen.add(l.item_id);
        return true;
      });
    }
  }

  // 无菜可配时至少最便宜一道
  if (dishes.length === 0 && filtered.length > 0) {
    const cheapest = [...filtered].sort((a, b) => a.priceCents - b.priceCents)[0]!;
    dishes = [lineFrom(cheapest, 1, "预算内可选的基础菜品")];
  }

  const items = withSides(dishes);
  const total_cents = sumCents(items);
  const within_budget =
    budget === undefined ? null : total_cents <= budget;
  const budget_shortfall_cents =
    budget !== undefined && total_cents > budget ? total_cents - budget : 0;
  const per_capita_cents =
    partySize > 0 ? Math.round(total_cents / partySize) : total_cents;

  // highlights：4–6 道代表菜，招牌优先、热菜优先（不含主食饮品）
  const dishLines = items.filter((l) => isDishKind(l.kind));
  const ranked = [...dishLines].sort((a, b) => {
    const aSig = /招牌/.test(a.reason) ? 0 : 1;
    const bSig = /招牌/.test(b.reason) ? 0 : 1;
    if (aSig !== bSig) return aSig - bSig;
    const aHot = a.kind === "hot" ? 0 : 1;
    const bHot = b.kind === "hot" ? 0 : 1;
    if (aHot !== bHot) return aHot - bHot;
    return b.unit_price_cents - a.unit_price_cents;
  });
  const highlightCount = Math.min(6, Math.max(4, Math.min(ranked.length, 6)));
  const highlights = ranked.slice(0, Math.min(highlightCount, ranked.length)).map((l) => ({
    name: l.name,
    unit_price_cents: l.unit_price_cents,
    quantity: l.quantity,
    subtotal_cents: l.subtotal_cents,
    reason: l.reason,
  }));
  // 若菜不足 4 道，有几道给几道（至少不硬凑）
  const finalHighlights =
    highlights.length >= 4
      ? highlights
      : ranked.slice(0, Math.min(6, ranked.length)).map((l) => ({
          name: l.name,
          unit_price_cents: l.unit_price_cents,
          quantity: l.quantity,
          subtotal_cents: l.subtotal_cents,
          reason: l.reason,
        }));

  return {
    party_size: partySize,
    budget_cents: budget ?? null,
    within_budget,
    budget_shortfall_cents,
    total_cents,
    per_capita_cents,
    missing_categories,
    items,
    dish_count: dishCount(items),
    highlights: finalHighlights,
    bill_text: renderBillText(
      items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        subtotalCents: i.subtotal_cents,
      })),
      total_cents,
    ),
  };
}

/** @deprecated 兼容旧测试名：内部转调 pickFullTable 的 items 形态 */
export function pickRecommendationItems(
  candidates: Array<{
    id: string;
    name: string;
    priceCents: number;
    spicyLevel: number;
    tags: MenuTag[];
    categoryId: string;
    categoryName?: string;
    kind?: DishKind;
  }>,
  partySize: number,
  budgetCents: number | undefined,
): Array<{ item_id: string; quantity: number; reason: string }> {
  const normalized: Candidate[] = candidates.map((c) => {
    const categoryName = c.categoryName ?? "";
    const kind = c.kind ?? classifyCategoryName(categoryName || "热菜");
    return {
      id: c.id,
      name: c.name,
      priceCents: c.priceCents,
      spicyLevel: c.spicyLevel,
      tags: c.tags,
      categoryId: c.categoryId,
      categoryName: categoryName || DISH_KIND_LABEL[kind === "other" ? "hot" : kind] || "热菜",
      kind: kind === "other" ? "hot" : kind,
    };
  });
  const table = pickFullTable(normalized, partySize, budgetCents);
  return table.items.map((i) => ({
    item_id: i.item_id,
    quantity: i.quantity,
    reason: i.reason,
  }));
}

export async function loadRecommendCandidates(db: Db, restaurantId: string): Promise<Candidate[]> {
  const rows = await db
    .select({
      id: menuItems.id,
      name: menuItems.name,
      priceCents: menuItems.priceCents,
      spicyLevel: menuItems.spicyLevel,
      tags: menuItems.tags,
      categoryId: menuItems.categoryId,
      categoryName: menuCategories.name,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuItems.categoryId, menuCategories.id))
    .where(and(eq(menuItems.restaurantId, restaurantId), eq(menuItems.isAvailable, true)))
    .orderBy(asc(menuItems.sortOrder), asc(menuItems.name));

  // C23b：只加一个「排除今日售罄」的过滤，配菜算法本身不动（C21h 挂起）
  const dailyStock = await loadDailyStock(
    db,
    restaurantId,
    rows.map((row) => row.id),
    stockBusinessDate(),
  );

  return rows
    .filter((row) => !isSoldOutToday(dailyStock.get(row.id.toLowerCase())))
    .map((row) => {
      const categoryName = row.categoryName;
      return {
        id: row.id,
        name: row.name,
        priceCents: row.priceCents,
        spicyLevel: row.spicyLevel,
        tags: row.tags as MenuTag[],
        categoryId: row.categoryId,
        categoryName,
        kind: classifyCategoryName(categoryName),
      };
    });
}

export async function runExternalRecommend(
  db: Db,
  restaurantId: string,
  input: ExternalRecommendInput,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const partySize = input.party_size ?? 2;
  const candidates = (await loadRecommendCandidates(db, restaurantId)).filter((item) =>
    passesConstraints(item, input.constraints),
  );

  if (candidates.length === 0) {
    return { status: 400, body: { error: "no_matching_items" } };
  }

  const table = pickFullTable(candidates, partySize, input.budget_cents);

  return {
    status: 200,
    body: {
      party_size: table.party_size,
      budget_cents: table.budget_cents,
      within_budget: table.within_budget,
      budget_shortfall_cents: table.budget_shortfall_cents,
      total_cents: table.total_cents,
      per_capita_cents: table.per_capita_cents,
      missing_categories: table.missing_categories,
      dish_count: table.dish_count,
      highlights: table.highlights,
      items: table.items.map((item) => ({
        item_id: item.item_id,
        name: item.name,
        quantity: item.quantity,
        unit_price_cents: item.unit_price_cents,
        subtotal_cents: item.subtotal_cents,
        reason: item.reason,
        category: item.category_name,
        kind: item.kind,
      })),
      bill_text: table.bill_text,
      // 便于调试/展示的人均说明（非价格权威字段）
      per_capita_note: `人均 ${formatYuan(table.per_capita_cents)} 元 × ${partySize} 人`,
    },
  };
}

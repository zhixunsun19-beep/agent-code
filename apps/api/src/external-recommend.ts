/**
 * 外部 recommend_items：服务端自己挑菜 + 复用 evaluateRecommendation 算价。
 * 外部传入的任何价格字段在 schema 层已被拒掉。
 */

import { menuItems, type Db, type MenuTag } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";

import {
  evaluateRecommendation,
  type RecommendArgs,
  type RecommendConstraints,
} from "./recommend";

export type ExternalRecommendInput = {
  party_size?: number;
  budget_cents?: number;
  constraints?: RecommendConstraints;
};

type Candidate = {
  id: string;
  name: string;
  priceCents: number;
  spicyLevel: number;
  tags: MenuTag[];
  categoryId: string;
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

/** 简单启发式：按人数取主菜+凉菜+主食，预算内尽量塞满 */
export function pickRecommendationItems(
  candidates: Candidate[],
  partySize: number,
  budgetCents: number | undefined,
): Array<{ item_id: string; quantity: number; reason: string }> {
  const filtered = candidates.filter((item) => item.priceCents > 0);
  if (filtered.length === 0) {
    return [];
  }

  const signature = filtered.filter((item) => item.tags.includes("signature"));
  const pool = signature.length > 0 ? [...signature, ...filtered] : filtered;
  // 去重保持顺序
  const seen = new Set<string>();
  const ordered: Candidate[] = [];
  for (const item of pool) {
    if (seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    ordered.push(item);
  }

  const targetCount = Math.min(Math.max(partySize + 1, 3), 8);
  const picks: Array<{ item_id: string; quantity: number; reason: string }> = [];
  let total = 0;

  for (const item of ordered) {
    if (picks.length >= targetCount) {
      break;
    }
    const quantity = 1;
    const next = total + item.priceCents * quantity;
    if (budgetCents !== undefined && next > budgetCents && picks.length > 0) {
      continue;
    }
    if (budgetCents !== undefined && item.priceCents > budgetCents && picks.length === 0) {
      // 单品就超预算：仍挑最便宜的一道，让 evaluate 报 over_budget 或通过
      continue;
    }
    picks.push({
      item_id: item.id,
      quantity,
      reason: item.tags.includes("signature")
        ? "招牌菜，适合分享"
        : item.spicyLevel === 0
          ? "口味清淡，适配忌口"
          : "搭配丰富口味",
    });
    total = next;
  }

  if (picks.length === 0) {
    // 退而求其次：最便宜的一道
    const cheapest = [...filtered].sort((a, b) => a.priceCents - b.priceCents)[0];
    if (cheapest) {
      picks.push({
        item_id: cheapest.id,
        quantity: 1,
        reason: "预算内可选的基础菜品",
      });
    }
  }

  return picks;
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
    })
    .from(menuItems)
    .where(and(eq(menuItems.restaurantId, restaurantId), eq(menuItems.isAvailable, true)))
    .orderBy(asc(menuItems.sortOrder), asc(menuItems.name));

  return rows.map((row) => ({
    ...row,
    tags: row.tags as MenuTag[],
  }));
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

  const picks = pickRecommendationItems(candidates, partySize, input.budget_cents);
  const recommendArgs: RecommendArgs = {
    party_size: partySize,
    budget_cents: input.budget_cents,
    constraints: input.constraints,
    items: picks.map((pick) => ({ item_id: pick.item_id, quantity: pick.quantity })),
  };

  const priced = candidates.filter((item) =>
    picks.some((pick) => pick.item_id.toLowerCase() === item.id.toLowerCase()),
  );
  const outcome = evaluateRecommendation(recommendArgs, priced);

  if (outcome.kind !== "ok") {
    return {
      status: 400,
      body: {
        error: outcome.kind === "not_found" ? outcome.errorCode : outcome.kind === "bad_args" ? "invalid_arguments" : outcome.errorCode,
        details: "details" in outcome ? outcome.details : undefined,
      },
    };
  }

  const data = outcome.data as {
    items: Array<{
      item_id: string;
      name: string;
      unit_price_cents: number;
      quantity: number;
      subtotal_cents: number;
    }>;
    total_cents: number;
    party_size: number;
    budget_cents: number | null;
    within_budget: boolean | null;
  };

  const reasonById = new Map(picks.map((pick) => [pick.item_id.toLowerCase(), pick.reason]));

  return {
    status: 200,
    body: {
      party_size: data.party_size,
      budget_cents: data.budget_cents,
      within_budget: data.within_budget,
      total_cents: data.total_cents,
      items: data.items.map((item) => ({
        ...item,
        reason: reasonById.get(item.item_id.toLowerCase()) ?? "服务端推荐",
      })),
    },
  };
}

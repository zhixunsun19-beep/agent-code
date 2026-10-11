import { menuItemDailyStock, menuItems, type Db } from "@agent-code/db";
import { and, eq, inArray, sql } from "drizzle-orm";

import { beijingYmd } from "./beijing-time";

/**
 * C23b：今日售罄 / 当天份数（估清、沽清）。
 *
 * 份数按**北京日期**分开记：`menu_item_daily_stock` 一行 = 某道菜某一天。
 * 当天没有行 = 不限量；有行 = 看 `sold_out` 和 `quota - sold`。
 * 扣份数只在确认下单时做，用**条件更新**（`UPDATE … WHERE 还够 RETURNING`）+ 数据库 CHECK 兜底，
 * 保证最后一份不会被两个人同时抢到。
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** 今天的北京日期（YYYY-MM-DD） */
export function stockBusinessDate(now: Date = new Date()): string {
  return beijingYmd(now);
}

export type DailyStockSnapshot = {
  itemId: string;
  quota: number | null;
  sold: number;
  soldOut: boolean;
};

/** 剩余份数：不限量（quota = null）返回 null；否则 max(quota - sold, 0) */
export function remainingOf(stock: DailyStockSnapshot | undefined): number | null {
  if (!stock || stock.quota === null) {
    return null;
  }

  return Math.max(stock.quota - stock.sold, 0);
}

/** 今天卖完了吗：没有行 → 没卖完；手动售罄 或 份数卖到 0 → 卖完 */
export function isSoldOutToday(stock: DailyStockSnapshot | undefined): boolean {
  if (!stock) {
    return false;
  }

  if (stock.soldOut) {
    return true;
  }

  return stock.quota !== null && stock.sold >= stock.quota;
}

/** 今天还够卖 quantity 份吗（只用于建/改草稿的**提前检查**，最终以确认时扣份为准） */
export function hasEnoughToday(stock: DailyStockSnapshot | undefined, quantity: number): boolean {
  if (!stock) {
    return true;
  }

  if (stock.soldOut) {
    return false;
  }

  return stock.quota === null || stock.sold + quantity <= stock.quota;
}

/** 一次查出这些菜今天的行（只认本店的菜）。查不到 / 非法 id 不会有 key */
export async function loadDailyStock(
  db: Db,
  restaurantId: string,
  itemIds: string[],
  businessDate: string,
): Promise<Map<string, DailyStockSnapshot>> {
  const result = new Map<string, DailyStockSnapshot>();

  const ids = [...new Set(itemIds.map((id) => id.toLowerCase()))].filter(isUuid);

  if (ids.length === 0) {
    return result;
  }

  const rows = await db
    .select({
      itemId: menuItemDailyStock.menuItemId,
      quota: menuItemDailyStock.quota,
      sold: menuItemDailyStock.sold,
      soldOut: menuItemDailyStock.soldOut,
    })
    .from(menuItemDailyStock)
    .innerJoin(
      menuItems,
      and(
        eq(menuItems.id, menuItemDailyStock.menuItemId),
        eq(menuItems.restaurantId, restaurantId),
      ),
    )
    .where(
      and(
        eq(menuItemDailyStock.businessDate, businessDate),
        inArray(menuItemDailyStock.menuItemId, ids),
      ),
    );

  for (const row of rows) {
    const key = row.itemId.toLowerCase();
    result.set(key, { itemId: key, quota: row.quota, sold: row.sold, soldOut: row.soldOut });
  }

  return result;
}

/** 今天售罄的菜名（给聊天工具用：只给名字，不给 id） */
export async function listSoldOutTodayNames(
  db: Db,
  restaurantId: string,
  businessDate: string,
): Promise<string[]> {
  const rows = await db
    .select({
      name: menuItems.name,
      quota: menuItemDailyStock.quota,
      sold: menuItemDailyStock.sold,
      soldOut: menuItemDailyStock.soldOut,
    })
    .from(menuItemDailyStock)
    .innerJoin(menuItems, eq(menuItems.id, menuItemDailyStock.menuItemId))
    .where(
      and(
        eq(menuItems.restaurantId, restaurantId),
        eq(menuItems.isAvailable, true),
        eq(menuItemDailyStock.businessDate, businessDate),
      ),
    )
    .orderBy(menuItems.sortOrder, menuItems.name);

  return rows
    .filter((row) => isSoldOutToday({ itemId: "", quota: row.quota, sold: row.sold, soldOut: row.soldOut }))
    .map((row) => row.name);
}

export type StockAlternative = { item_id: string; name: string; price_cents: number };

/** 服务器挑替代菜：同分类、在售、今日没售罄、不是这道菜，按与原价的差距从小到大，最多 limit 道 */
export async function pickAlternatives(
  db: Db,
  restaurantId: string,
  itemId: string,
  businessDate: string,
  limit = 3,
): Promise<StockAlternative[]> {
  if (!isUuid(itemId)) {
    return [];
  }

  const [target] = await db
    .select({ id: menuItems.id, categoryId: menuItems.categoryId, priceCents: menuItems.priceCents })
    .from(menuItems)
    .where(and(eq(menuItems.id, itemId), eq(menuItems.restaurantId, restaurantId)))
    .limit(1);

  if (!target) {
    return [];
  }

  const candidates = await db
    .select({
      id: menuItems.id,
      name: menuItems.name,
      priceCents: menuItems.priceCents,
    })
    .from(menuItems)
    .where(
      and(
        eq(menuItems.restaurantId, restaurantId),
        eq(menuItems.isAvailable, true),
        eq(menuItems.categoryId, target.categoryId),
      ),
    )
    .orderBy(menuItems.sortOrder, menuItems.name);

  const stock = await loadDailyStock(
    db,
    restaurantId,
    candidates.map((row) => row.id),
    businessDate,
  );

  return candidates
    .filter((row) => row.id.toLowerCase() !== itemId.toLowerCase())
    .filter((row) => !isSoldOutToday(stock.get(row.id.toLowerCase())))
    .sort((a, b) => {
      const diff = Math.abs(a.priceCents - target.priceCents) - Math.abs(b.priceCents - target.priceCents);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    })
    .slice(0, limit)
    .map((row) => ({ item_id: row.id.toLowerCase(), name: row.name, price_cents: row.priceCents }));
}

export type StockPrecheckLine = { itemId: string; name: string; quantity: number };

export type StockPrecheckResult =
  | { status: "ok" }
  | {
      status: "sold_out";
      items: Array<{ item_id: string; name: string }>;
      alternatives: StockAlternative[];
    }
  | { status: "not_enough_left"; item_id: string; name: string; remaining: number };

/**
 * 建草稿 / 改草稿 / 推荐前的**提前检查**（不占份数）。
 * 售罄优先于份数不够：先把售罄的都挑出来，再检查份数。
 */
export async function precheckStock(
  db: Db,
  restaurantId: string,
  lines: StockPrecheckLine[],
  businessDate: string,
  options: { heldByOrder?: Map<string, number> } = {},
): Promise<StockPrecheckResult> {
  if (lines.length === 0) {
    return { status: "ok" };
  }

  const stock = await loadDailyStock(
    db,
    restaurantId,
    lines.map((line) => line.itemId),
    businessDate,
  );

  /**
   * C23d：改**窗内已确认单**时，这一单自己占的份数仍然算在 `sold` 里。
   * 提前检查要先把「自己那份」减掉，否则「剩 2 份、自己占了 2 份、想改成 1 份」会被误判成卖完。
   */
  const effective = (itemId: string): DailyStockSnapshot | undefined => {
    const snapshot = stock.get(itemId.toLowerCase());

    if (!snapshot) {
      return undefined;
    }

    const held = options.heldByOrder?.get(itemId.toLowerCase()) ?? 0;

    return held === 0 ? snapshot : { ...snapshot, sold: Math.max(snapshot.sold - held, 0) };
  };

  const soldOut: Array<{ item_id: string; name: string }> = [];

  for (const line of lines) {
    if (isSoldOutToday(effective(line.itemId))) {
      const itemId = line.itemId.toLowerCase();

      if (!soldOut.some((entry) => entry.item_id === itemId)) {
        soldOut.push({ item_id: itemId, name: line.name });
      }
    }
  }

  if (soldOut.length > 0) {
    const first = soldOut[0]!;
    const alternatives = await pickAlternatives(db, restaurantId, first.item_id, businessDate);

    return { status: "sold_out", items: soldOut, alternatives };
  }

  for (const line of lines) {
    const remaining = remainingOf(effective(line.itemId));

    if (remaining !== null && remaining < line.quantity) {
      return {
        status: "not_enough_left",
        item_id: line.itemId.toLowerCase(),
        name: line.name,
        remaining,
      };
    }
  }

  return { status: "ok" };
}

export type StockConflict = { item_id: string; name: string; remaining: number | null };

/** 确认时份数不够 / 售罄：事务里抛这个，事务外 catch 后回 409，保证整单要么全扣要么全不扣 */
export class StockConflictError extends Error {
  constructor(readonly conflicts: StockConflict[]) {
    super("stock_conflict");
    this.name = "StockConflictError";
  }
}

/**
 * 确认下单时扣份数（**必须在事务里调**）。
 *
 * 按菜品 id 汇总份数、**按 id 排序**（避免两单互相等锁），逐个条件更新：
 * `sold = sold + qty WHERE … AND sold_out = false AND (quota IS NULL OR sold + qty <= quota)`。
 * 当天没有这道菜的行 → 不限量，跳过。有任何一道扣不动 → 抛 `StockConflictError`（调用方 rollback）。
 *
 * 返回「这一单有没有真的占过份数」（没占过就不用写 stock_date）。
 */
export async function reserveStockForOrder(
  db: Db,
  restaurantId: string,
  lines: StockPrecheckLine[],
  businessDate: string,
  now: Date = new Date(),
): Promise<boolean> {
  const totals = new Map<string, { name: string; quantity: number }>();

  for (const line of lines) {
    const key = line.itemId.toLowerCase();
    const entry = totals.get(key);

    if (entry) {
      entry.quantity += line.quantity;
    } else {
      totals.set(key, { name: line.name, quantity: line.quantity });
    }
  }

  const ids = [...totals.keys()].sort();

  if (ids.length === 0) {
    return false;
  }

  const stock = await loadDailyStock(db, restaurantId, ids, businessDate);
  const conflicts: StockConflict[] = [];
  let reservedAny = false;

  for (const id of ids) {
    const entry = totals.get(id)!;
    const snapshot = stock.get(id);

    // 当天没有这道菜的行 → 不限量
    if (!snapshot) {
      continue;
    }

    // 先按刚才读到的情况快速判一次（售罄 或 份数不够）；真正的并发安全靠下面那条条件更新
    if (!hasEnoughToday(snapshot, entry.quantity)) {
      conflicts.push({ item_id: id, name: entry.name, remaining: remainingOf(snapshot) });
      continue;
    }

    const updated = await db
      .update(menuItemDailyStock)
      .set({ sold: sql`${menuItemDailyStock.sold} + ${entry.quantity}`, updatedAt: now })
      .where(
        and(
          eq(menuItemDailyStock.menuItemId, id),
          eq(menuItemDailyStock.businessDate, businessDate),
          eq(menuItemDailyStock.soldOut, false),
          sql`(${menuItemDailyStock.quota} is null or ${menuItemDailyStock.sold} + ${entry.quantity} <= ${menuItemDailyStock.quota})`,
        ),
      )
      .returning({ sold: menuItemDailyStock.sold });

    if (updated.length === 0) {
      // 条件没满足：刚好被另一个人抢走了，或商家刚标了售罄
      const [fresh] = await db
        .select({
          quota: menuItemDailyStock.quota,
          sold: menuItemDailyStock.sold,
          soldOut: menuItemDailyStock.soldOut,
        })
        .from(menuItemDailyStock)
        .where(
          and(
            eq(menuItemDailyStock.menuItemId, id),
            eq(menuItemDailyStock.businessDate, businessDate),
          ),
        )
        .limit(1);

      conflicts.push({
        item_id: id,
        name: entry.name,
        remaining: fresh
          ? remainingOf({ itemId: id, quota: fresh.quota, sold: fresh.sold, soldOut: fresh.soldOut })
          : 0,
      });
      continue;
    }

    reservedAny = true;
  }

  if (conflicts.length > 0) {
    throw new StockConflictError(conflicts);
  }

  return reservedAny;
}

/** 退份数（取消窗内已确认单 / 改窗内已确认单时调；也要在事务里）。按当初占份的那一天退。 */
export async function releaseStockForOrder(
  db: Db,
  restaurantId: string,
  lines: Array<{ itemId: string; quantity: number }>,
  businessDate: string,
  now: Date = new Date(),
): Promise<void> {
  const totals = new Map<string, number>();

  for (const line of lines) {
    const key = line.itemId.toLowerCase();
    totals.set(key, (totals.get(key) ?? 0) + line.quantity);
  }

  const ids = [...totals.keys()].sort();

  if (ids.length === 0) {
    return;
  }

  const stock = await loadDailyStock(db, restaurantId, ids, businessDate);

  for (const id of ids) {
    // 当天本来就没有这道菜的行 → 当初没占份数，不用退
    if (!stock.has(id)) {
      continue;
    }

    const quantity = totals.get(id)!;

    await db
      .update(menuItemDailyStock)
      .set({ sold: sql`GREATEST(${menuItemDailyStock.sold} - ${quantity}, 0)`, updatedAt: now })
      .where(
        and(
          eq(menuItemDailyStock.menuItemId, id),
          eq(menuItemDailyStock.businessDate, businessDate),
        ),
      );
  }
}

export type SetDailyStockInput = {
  soldOut?: boolean;
  /** 「今天还剩几份」；null = 不限量。服务器存成 quota = sold + 剩余 */
  remainingToday?: number | null;
};

export type SetDailyStockResult = { status: "ok" } | { status: "not_found" } | { status: "invalid_request" };

/** 后台：设置某道菜今天的售罄状态 / 剩余份数（upsert 当天的行） */
export async function setDailyStock(
  db: Db,
  itemId: string,
  restaurantId: string,
  businessDate: string,
  input: SetDailyStockInput,
  now: Date = new Date(),
): Promise<SetDailyStockResult> {
  if (!isUuid(itemId)) {
    return { status: "not_found" };
  }

  if (input.soldOut === undefined && input.remainingToday === undefined) {
    return { status: "invalid_request" };
  }

  const [item] = await db
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(and(eq(menuItems.id, itemId), eq(menuItems.restaurantId, restaurantId)))
    .limit(1);

  if (!item) {
    return { status: "not_found" };
  }

  const [existing] = await db
    .select({
      quota: menuItemDailyStock.quota,
      sold: menuItemDailyStock.sold,
      soldOut: menuItemDailyStock.soldOut,
    })
    .from(menuItemDailyStock)
    .where(
      and(eq(menuItemDailyStock.menuItemId, itemId), eq(menuItemDailyStock.businessDate, businessDate)),
    )
    .limit(1);

  const sold = existing?.sold ?? 0;
  const nextSoldOut = input.soldOut ?? existing?.soldOut ?? false;
  // 商家输入的是「今天还剩几份」，存成 quota = 已卖 + 剩余，永远不会违反 CHECK
  const nextQuota =
    input.remainingToday === undefined
      ? (existing?.quota ?? null)
      : input.remainingToday === null
        ? null
        : sold + input.remainingToday;

  await db
    .insert(menuItemDailyStock)
    .values({
      menuItemId: itemId,
      businessDate,
      quota: nextQuota,
      sold,
      soldOut: nextSoldOut,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [menuItemDailyStock.menuItemId, menuItemDailyStock.businessDate],
      set: { quota: nextQuota, soldOut: nextSoldOut, updatedAt: now },
    });

  return { status: "ok" };
}

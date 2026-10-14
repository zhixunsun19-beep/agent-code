/**
 * C24b：发布开关 + 供应时间（北京时间）。
 *
 * - 菜没发布 / 分类没发布 → 顾客和 AI 都看不到，也不能下单（**服务器挡**：建草稿、改草稿、确认下单三处）；
 * - 分类设了供应时间 → 只在这个时段内能下单。按「分钟」比较，**两端都算在内**：
 *   11:00–14:00 时 11:00 和 14:00 都能点、10:59 和 14:01 不能；支持跨午夜（22:00–02:00）。
 *   两个时间都为空 = 全天供应。
 */
import { menuCategories, menuItems, type Db } from "@agent-code/db";
import { and, eq, inArray } from "drizzle-orm";

import { beijingHm } from "./beijing-time";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;

/** 「11:00」或「11:00:00」→ 一天里的第几分钟；格式不对返回 null */
export function minutesOfDay(value: string): number | null {
  const match = HHMM_PATTERN.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 只要「HH:MM」（数据库 time 列读出来是「HH:MM:SS」） */
export function toHhmm(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const minutes = minutesOfDay(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** 合法的「HH:MM」输入（后台接口用） */
export function isValidHhmm(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * 现在（北京时间）在不在供应时间里。两个都空 = 全天；只有一个（不该出现，库里有 CHECK）按全天处理。
 * 纯函数，`now` 注入。
 */
export function isWithinServingWindow(
  from: string | null | undefined,
  to: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!from || !to) return true;
  const start = minutesOfDay(from);
  const end = minutesOfDay(to);
  if (start === null || end === null) return true;
  const current = minutesOfDay(beijingHm(now));
  if (current === null) return true;
  if (start <= end) {
    return current >= start && current <= end;
  }
  // 跨午夜：22:00–02:00
  return current >= start || current <= end;
}

export type UnservableItem = {
  item_id: string;
  name: string;
  reason: "unpublished" | "out_of_hours";
  available_from?: string;
  available_to?: string;
};

/**
 * 这些菜**现在**能不能下单（只看发布开关和供应时间；下架 / 不存在 / 售罄交给原来的检查）。
 * 返回第一道不能点的菜；全都能点返回 null。
 */
export async function findUnservableItem(
  db: Db,
  restaurantId: string,
  itemIds: string[],
  now: Date = new Date(),
): Promise<UnservableItem | null> {
  const ids = [...new Set(itemIds.map((id) => id.toLowerCase()).filter((id) => UUID_PATTERN.test(id)))];

  if (ids.length === 0 || !UUID_PATTERN.test(restaurantId)) {
    return null;
  }

  const rows = await db
    .select({
      id: menuItems.id,
      name: menuItems.name,
      itemPublished: menuItems.isPublished,
      categoryPublished: menuCategories.isPublished,
      availableFrom: menuCategories.availableFrom,
      availableTo: menuCategories.availableTo,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(and(eq(menuItems.restaurantId, restaurantId), inArray(menuItems.id, ids)));

  const byId = new Map(rows.map((row) => [row.id.toLowerCase(), row] as const));

  // 按调用方给的顺序检查，结果稳定
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;

    if (!row.itemPublished || !row.categoryPublished) {
      return { item_id: row.id, name: row.name, reason: "unpublished" };
    }

    if (!isWithinServingWindow(row.availableFrom, row.availableTo, now)) {
      return {
        item_id: row.id,
        name: row.name,
        reason: "out_of_hours",
        available_from: toHhmm(row.availableFrom) ?? undefined,
        available_to: toHhmm(row.availableTo) ?? undefined,
      };
    }
  }

  return null;
}

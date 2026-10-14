import {
  MENU_TAGS,
  menuCategories,
  menuItemAddons,
  menuItems,
  menuItemVariants,
  restaurants,
  type Db,
  type MenuTag,
} from "@agent-code/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import {
  isSoldOutToday,
  loadDailyStock,
  remainingOf,
  setDailyStock,
  stockBusinessDate,
} from "./menu-stock";
import { isValidImageColor, isValidImageDataUrl } from "./image-data-url";
import { isValidHhmm, isWithinServingWindow, toHhmm } from "./menu-serving";
import { loadSoldToday, soldTodayMap } from "./sold-today";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 种子店默认 restaurantId（川味小馆） */
export const DEFAULT_SEED_RESTAURANT_ID = "a0000000-0000-4000-8000-000000000002";

/** C23a：后台看到的规格（含停用的） */
export type AdminMenuVariant = {
  id: string;
  name: string;
  price_cents: number;
  is_default: boolean;
  is_available: boolean;
  sort_order: number;
};

/** C23a：后台看到的加料（含停用的） */
export type AdminMenuAddon = {
  id: string;
  name: string;
  price_cents: number;
  is_available: boolean;
  sort_order: number;
};

export type AdminMenuItemRow = {
  id: string;
  restaurant_id: string;
  category_id: string;
  category_name: string;
  name: string;
  description: string;
  price_cents: number;
  spicy_level: number;
  tags: MenuTag[];
  is_available: boolean;
  sort_order: number;
  /** C23a */
  spice_choices: number[];
  variants: AdminMenuVariant[];
  addons: AdminMenuAddon[];
  /** C23b：今天卖完了吗（手动售罄 或 份数卖到 0） */
  sold_out_today: boolean;
  /** C23b：今天还剩几份；不限量为 null */
  remaining_today: number | null;
  /** C23b：今天已卖份数 */
  sold_today: number;
  /** C24b：菜品图（data URL）/ 主色 / 发布开关 */
  image: string | null;
  image_color: string | null;
  is_published: boolean;
};

export type AdminMenuCategoryRow = {
  id: string;
  name: string;
  sort_order: number;
  /** C24b：发布开关、供应时间（「HH:MM」；全天为 null）、现在是否在供应时间 */
  is_published: boolean;
  available_from: string | null;
  available_to: string | null;
  serving_now: boolean;
};

async function restaurantExists(db: Db, restaurantId: string): Promise<boolean> {
  if (!UUID_PATTERN.test(restaurantId)) {
    return false;
  }

  const [row] = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  return row !== undefined;
}

async function categoryBelongsToRestaurant(
  db: Db,
  categoryId: string,
  restaurantId: string,
): Promise<boolean> {
  if (!UUID_PATTERN.test(categoryId)) {
    return false;
  }

  const [row] = await db
    .select({ id: menuCategories.id })
    .from(menuCategories)
    .where(and(eq(menuCategories.id, categoryId), eq(menuCategories.restaurantId, restaurantId)))
    .limit(1);

  return row !== undefined;
}

function isMenuTagArray(value: unknown): value is MenuTag[] {
  if (!Array.isArray(value)) {
    return false;
  }

  return value.every((tag) => (MENU_TAGS as readonly string[]).includes(tag));
}

/** Admin 菜单：含下架菜 */
export async function listAdminMenu(
  db: Db,
  restaurantId: string,
): Promise<{ categories: AdminMenuCategoryRow[]; items: AdminMenuItemRow[] } | null> {
  if (!(await restaurantExists(db, restaurantId))) {
    return null;
  }

  const categories = await db
    .select({
      id: menuCategories.id,
      name: menuCategories.name,
      sortOrder: menuCategories.sortOrder,
      isPublished: menuCategories.isPublished,
      availableFrom: menuCategories.availableFrom,
      availableTo: menuCategories.availableTo,
    })
    .from(menuCategories)
    .where(eq(menuCategories.restaurantId, restaurantId))
    .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.name));

  const items = await db
    .select({
      id: menuItems.id,
      restaurantId: menuItems.restaurantId,
      categoryId: menuItems.categoryId,
      categoryName: menuCategories.name,
      name: menuItems.name,
      description: menuItems.description,
      priceCents: menuItems.priceCents,
      spicyLevel: menuItems.spicyLevel,
      spiceChoices: menuItems.spiceChoices,
      tags: menuItems.tags,
      isAvailable: menuItems.isAvailable,
      sortOrder: menuItems.sortOrder,
      image: menuItems.image,
      imageColor: menuItems.imageColor,
      isPublished: menuItems.isPublished,
      categorySortOrder: menuCategories.sortOrder,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(eq(menuItems.restaurantId, restaurantId))
    // C24b：先按分类顺序、再按菜的顺序（后台「上移 / 下移」按这个顺序显示）
    .orderBy(
      asc(menuCategories.sortOrder),
      asc(menuCategories.name),
      asc(menuItems.sortOrder),
      asc(menuItems.name),
    );

  // C23a：规格 / 加料（**含已停用的**，后台要能编辑和恢复）
  const itemIds = items.map((row) => row.id);

  // C23b：今天的售卖情况（售罄 / 剩余 / 已卖）
  const businessDate = stockBusinessDate();
  const dailyStock = await loadDailyStock(db, restaurantId, itemIds, businessDate);
  // 「今天已卖」和营业看板热销榜用同一个函数算（今天接单、没取消的单）
  const soldToday = soldTodayMap(await loadSoldToday(db, restaurantId));

  const variantRows =
    itemIds.length > 0
      ? await db
          .select({
            id: menuItemVariants.id,
            menuItemId: menuItemVariants.menuItemId,
            name: menuItemVariants.name,
            priceCents: menuItemVariants.priceCents,
            isDefault: menuItemVariants.isDefault,
            isAvailable: menuItemVariants.isAvailable,
            sortOrder: menuItemVariants.sortOrder,
          })
          .from(menuItemVariants)
          .where(inArray(menuItemVariants.menuItemId, itemIds))
          .orderBy(asc(menuItemVariants.sortOrder), asc(menuItemVariants.name))
      : [];

  const addonRows =
    itemIds.length > 0
      ? await db
          .select({
            id: menuItemAddons.id,
            menuItemId: menuItemAddons.menuItemId,
            name: menuItemAddons.name,
            priceCents: menuItemAddons.priceCents,
            isAvailable: menuItemAddons.isAvailable,
            sortOrder: menuItemAddons.sortOrder,
          })
          .from(menuItemAddons)
          .where(inArray(menuItemAddons.menuItemId, itemIds))
          .orderBy(asc(menuItemAddons.sortOrder), asc(menuItemAddons.name))
      : [];

  const variantsByItem = new Map<string, AdminMenuVariant[]>();
  for (const row of variantRows) {
    const list = variantsByItem.get(row.menuItemId) ?? [];
    list.push({
      id: row.id,
      name: row.name,
      price_cents: row.priceCents,
      is_default: row.isDefault,
      is_available: row.isAvailable,
      sort_order: row.sortOrder,
    });
    variantsByItem.set(row.menuItemId, list);
  }

  const addonsByItem = new Map<string, AdminMenuAddon[]>();
  for (const row of addonRows) {
    const list = addonsByItem.get(row.menuItemId) ?? [];
    list.push({
      id: row.id,
      name: row.name,
      price_cents: row.priceCents,
      is_available: row.isAvailable,
      sort_order: row.sortOrder,
    });
    addonsByItem.set(row.menuItemId, list);
  }

  return {
    categories: categories.map((row) => ({
      id: row.id,
      name: row.name,
      sort_order: row.sortOrder,
      is_published: row.isPublished,
      available_from: toHhmm(row.availableFrom),
      available_to: toHhmm(row.availableTo),
      serving_now: isWithinServingWindow(row.availableFrom, row.availableTo),
    })),
    items: items.map((row) => ({
      id: row.id,
      restaurant_id: row.restaurantId,
      category_id: row.categoryId,
      category_name: row.categoryName,
      name: row.name,
      description: row.description,
      price_cents: row.priceCents,
      spicy_level: row.spicyLevel,
      tags: row.tags,
      is_available: row.isAvailable,
      sort_order: row.sortOrder,
      spice_choices: [...row.spiceChoices].sort((a, b) => a - b),
      variants: variantsByItem.get(row.id) ?? [],
      addons: addonsByItem.get(row.id) ?? [],
      sold_out_today: isSoldOutToday(dailyStock.get(row.id.toLowerCase())),
      remaining_today: remainingOf(dailyStock.get(row.id.toLowerCase())),
      sold_today: soldToday.get(row.id.toLowerCase()) ?? 0,
      image: row.image ?? null,
      image_color: row.imageColor ?? null,
      is_published: row.isPublished,
    })),
  };
}

export type CreateMenuItemInput = {
  restaurantId: string;
  categoryId: string;
  name: string;
  description?: string;
  priceCents: number;
  spicyLevel?: number;
  tags?: MenuTag[];
  isAvailable?: boolean;
  sortOrder?: number;
};

export type PatchMenuItemInput = {
  name?: string;
  description?: string;
  priceCents?: number;
  spicyLevel?: number;
  tags?: MenuTag[];
  isAvailable?: boolean;
  sortOrder?: number;
  categoryId?: string;
  /** C24b：图片（已校验的 data URL）或 null = 删除图片 */
  image?: string | null;
  imageColor?: string | null;
  isPublished?: boolean;
};

export async function createAdminMenuItem(
  db: Db,
  input: CreateMenuItemInput,
): Promise<
  | { status: "ok"; item: AdminMenuItemRow }
  | { status: "restaurant_not_found" }
  | { status: "category_not_found" }
  | { status: "invalid_price" }
  | { status: "duplicate_name" }
> {
  if (input.priceCents < 0 || !Number.isInteger(input.priceCents)) {
    return { status: "invalid_price" };
  }

  if (!(await restaurantExists(db, input.restaurantId))) {
    return { status: "restaurant_not_found" };
  }

  if (!(await categoryBelongsToRestaurant(db, input.categoryId, input.restaurantId))) {
    return { status: "category_not_found" };
  }

  try {
    const [created] = await db
      .insert(menuItems)
      .values({
        restaurantId: input.restaurantId,
        categoryId: input.categoryId,
        name: input.name.trim(),
        description: input.description ?? "",
        priceCents: input.priceCents,
        spicyLevel: input.spicyLevel ?? 0,
        tags: input.tags ?? [],
        isAvailable: input.isAvailable ?? true,
        sortOrder: input.sortOrder ?? 0,
      })
      .returning({ id: menuItems.id });

    if (!created) {
      throw new Error("menu item insert failed");
    }

    const menu = await listAdminMenu(db, input.restaurantId);
    const item = menu?.items.find((row) => row.id === created.id);

    if (!item) {
      throw new Error("menu item missing after insert");
    }

    return { status: "ok", item };
  } catch (error) {
    const code =
      typeof error === "object" && error !== null
        ? ((error as { code?: string }).code ??
          (error as { cause?: { code?: string } }).cause?.code)
        : undefined;
    if (code === "23505") {
      return { status: "duplicate_name" };
    }
    throw error;
  }
}

export async function patchAdminMenuItem(
  db: Db,
  itemId: string,
  restaurantId: string,
  patch: PatchMenuItemInput,
): Promise<
  | { status: "ok"; item: AdminMenuItemRow }
  | { status: "not_found" }
  | { status: "invalid_price" }
  | { status: "category_not_found" }
  | { status: "duplicate_name" }
> {
  if (!UUID_PATTERN.test(itemId)) {
    return { status: "not_found" };
  }

  if (patch.priceCents !== undefined && (patch.priceCents < 0 || !Number.isInteger(patch.priceCents))) {
    return { status: "invalid_price" };
  }

  const [existing] = await db
    .select({
      id: menuItems.id,
      restaurantId: menuItems.restaurantId,
    })
    .from(menuItems)
    .where(eq(menuItems.id, itemId))
    .limit(1);

  // 禁止改别店：餐厅不匹配当 not_found
  if (!existing || existing.restaurantId !== restaurantId) {
    return { status: "not_found" };
  }

  if (
    patch.categoryId !== undefined &&
    !(await categoryBelongsToRestaurant(db, patch.categoryId, restaurantId))
  ) {
    return { status: "category_not_found" };
  }

  const values: Partial<{
    name: string;
    description: string;
    priceCents: number;
    spicyLevel: number;
    tags: MenuTag[];
    isAvailable: boolean;
    sortOrder: number;
    categoryId: string;
    image: string | null;
    imageColor: string | null;
    isPublished: boolean;
  }> = {};

  if (patch.name !== undefined) values.name = patch.name.trim();
  if (patch.description !== undefined) values.description = patch.description;
  if (patch.priceCents !== undefined) values.priceCents = patch.priceCents;
  if (patch.spicyLevel !== undefined) values.spicyLevel = patch.spicyLevel;
  if (patch.tags !== undefined) values.tags = patch.tags;
  if (patch.isAvailable !== undefined) values.isAvailable = patch.isAvailable;
  if (patch.sortOrder !== undefined) values.sortOrder = patch.sortOrder;
  if (patch.categoryId !== undefined) values.categoryId = patch.categoryId;
  if (patch.image !== undefined) values.image = patch.image;
  if (patch.imageColor !== undefined) values.imageColor = patch.imageColor;
  // 删除图片时主色一起清掉（除非同时给了新主色）
  if (patch.image === null && patch.imageColor === undefined) values.imageColor = null;
  if (patch.isPublished !== undefined) values.isPublished = patch.isPublished;

  if (Object.keys(values).length === 0) {
    const menu = await listAdminMenu(db, restaurantId);
    const item = menu?.items.find((row) => row.id === itemId);
    if (!item) {
      return { status: "not_found" };
    }
    return { status: "ok", item };
  }

  try {
    await db.update(menuItems).set(values).where(eq(menuItems.id, itemId));
  } catch (error) {
    const code =
      typeof error === "object" && error !== null
        ? ((error as { code?: string }).code ??
          (error as { cause?: { code?: string } }).cause?.code)
        : undefined;
    if (code === "23505") {
      return { status: "duplicate_name" };
    }
    throw error;
  }

  const menu = await listAdminMenu(db, restaurantId);
  const item = menu?.items.find((row) => row.id === itemId);

  if (!item) {
    return { status: "not_found" };
  }

  return { status: "ok", item };
}

class OptionNotFoundError extends Error {}

function isDuplicateKey(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null
      ? ((error as { code?: string }).code ??
        (error as { cause?: { code?: string } }).cause?.code)
      : undefined;
  return code === "23505";
}

export type MenuOptionVariantInput = {
  id?: string;
  name: string;
  priceCents: number;
  isDefault: boolean;
  isAvailable?: boolean;
};

export type MenuOptionAddonInput = {
  id?: string;
  name: string;
  priceCents: number;
  isAvailable?: boolean;
};

export type ReplaceMenuItemOptionsInput = {
  spiceChoices: number[];
  variants: MenuOptionVariantInput[];
  addons: MenuOptionAddonInput[];
};

export type ReplaceMenuItemOptionsResult =
  | { status: "ok"; item: AdminMenuItemRow }
  | { status: "not_found" }
  | { status: "invalid_request" }
  | { status: "option_not_found" }
  | { status: "duplicate_name" };

/**
 * C23a：整组替换一道菜的规格 / 加料 / 可选辣度（后台）。
 *
 * - 带 id 的更新（id 必须属于这道菜，否则 `option_not_found`）、不带 id 的新建；
 * - **没出现的旧规格 / 加料改成 `is_available = false`**（永不物理删除）；
 * - 成功后同步 `menu_items.price_cents = 默认规格价`；
 * - 全部在一个事务里；先把旧默认位清掉再写，避免撞部分唯一索引。
 */
export async function replaceMenuItemOptions(
  db: Db,
  itemId: string,
  restaurantId: string,
  input: ReplaceMenuItemOptionsInput,
): Promise<ReplaceMenuItemOptionsResult> {
  if (!UUID_PATTERN.test(itemId)) {
    return { status: "not_found" };
  }

  const spice = input.spiceChoices;
  if (
    spice.length > 4 ||
    new Set(spice).size !== spice.length ||
    spice.some((value) => !Number.isInteger(value) || value < 0 || value > 3)
  ) {
    return { status: "invalid_request" };
  }

  if (input.variants.length > 6 || input.addons.length > 10) {
    return { status: "invalid_request" };
  }

  const defaultCount = input.variants.filter((variant) => variant.isDefault).length;
  if (defaultCount !== (input.variants.length > 0 ? 1 : 0)) {
    return { status: "invalid_request" };
  }

  const validOption = (option: { name: string; priceCents: number }): boolean => {
    const name = option.name.trim();
    return (
      name.length >= 1 &&
      name.length <= 20 &&
      Number.isInteger(option.priceCents) &&
      option.priceCents >= 0 &&
      option.priceCents <= 1_000_000
    );
  };

  for (const variant of input.variants) {
    if (!validOption(variant)) {
      return { status: "invalid_request" };
    }
  }

  for (const addon of input.addons) {
    if (!validOption(addon)) {
      return { status: "invalid_request" };
    }
  }

  const [existing] = await db
    .select({ id: menuItems.id, restaurantId: menuItems.restaurantId })
    .from(menuItems)
    .where(eq(menuItems.id, itemId))
    .limit(1);

  if (!existing || existing.restaurantId !== restaurantId) {
    return { status: "not_found" };
  }

  try {
    await db.transaction(async (tx) => {
      const currentVariants = await tx
        .select({ id: menuItemVariants.id })
        .from(menuItemVariants)
        .where(eq(menuItemVariants.menuItemId, itemId));
      const currentAddons = await tx
        .select({ id: menuItemAddons.id })
        .from(menuItemAddons)
        .where(eq(menuItemAddons.menuItemId, itemId));

      const knownVariantIds = new Set(currentVariants.map((row) => row.id.toLowerCase()));
      const knownAddonIds = new Set(currentAddons.map((row) => row.id.toLowerCase()));

      // 先把所有旧规格的默认位清掉，避免「改默认」中途撞上部分唯一索引
      await tx
        .update(menuItemVariants)
        .set({ isDefault: false })
        .where(eq(menuItemVariants.menuItemId, itemId));

      const keptVariantIds = new Set<string>();

      for (const [index, variant] of input.variants.entries()) {
        const values = {
          name: variant.name.trim(),
          priceCents: variant.priceCents,
          isDefault: variant.isDefault,
          isAvailable: variant.isAvailable ?? true,
          sortOrder: (index + 1) * 10,
        };

        if (variant.id !== undefined) {
          const id = variant.id.toLowerCase();

          if (!knownVariantIds.has(id)) {
            throw new OptionNotFoundError();
          }

          keptVariantIds.add(id);
          await tx
            .update(menuItemVariants)
            .set(values)
            .where(and(eq(menuItemVariants.id, id), eq(menuItemVariants.menuItemId, itemId)));
        } else {
          const [created] = await tx
            .insert(menuItemVariants)
            .values({ menuItemId: itemId, ...values })
            .returning({ id: menuItemVariants.id });

          if (created) {
            keptVariantIds.add(created.id.toLowerCase());
          }
        }
      }

      for (const id of knownVariantIds) {
        if (!keptVariantIds.has(id)) {
          await tx
            .update(menuItemVariants)
            .set({ isAvailable: false, isDefault: false })
            .where(and(eq(menuItemVariants.id, id), eq(menuItemVariants.menuItemId, itemId)));
        }
      }

      const keptAddonIds = new Set<string>();

      for (const [index, addon] of input.addons.entries()) {
        const values = {
          name: addon.name.trim(),
          priceCents: addon.priceCents,
          isAvailable: addon.isAvailable ?? true,
          sortOrder: (index + 1) * 10,
        };

        if (addon.id !== undefined) {
          const id = addon.id.toLowerCase();

          if (!knownAddonIds.has(id)) {
            throw new OptionNotFoundError();
          }

          keptAddonIds.add(id);
          await tx
            .update(menuItemAddons)
            .set(values)
            .where(and(eq(menuItemAddons.id, id), eq(menuItemAddons.menuItemId, itemId)));
        } else {
          const [created] = await tx
            .insert(menuItemAddons)
            .values({ menuItemId: itemId, ...values })
            .returning({ id: menuItemAddons.id });

          if (created) {
            keptAddonIds.add(created.id.toLowerCase());
          }
        }
      }

      for (const id of knownAddonIds) {
        if (!keptAddonIds.has(id)) {
          await tx
            .update(menuItemAddons)
            .set({ isAvailable: false })
            .where(and(eq(menuItemAddons.id, id), eq(menuItemAddons.menuItemId, itemId)));
        }
      }

      const patch: { spiceChoices: number[]; priceCents?: number } = {
        spiceChoices: [...spice].sort((a, b) => a - b),
      };
      const defaultVariant = input.variants.find((variant) => variant.isDefault);

      if (defaultVariant) {
        // menu_items.price_cents 永远等于默认规格价
        patch.priceCents = defaultVariant.priceCents;
      }

      await tx.update(menuItems).set(patch).where(eq(menuItems.id, itemId));
    });
  } catch (error) {
    if (error instanceof OptionNotFoundError) {
      return { status: "option_not_found" };
    }

    if (isDuplicateKey(error)) {
      return { status: "duplicate_name" };
    }

    throw error;
  }

  const menu = await listAdminMenu(db, restaurantId);
  const item = menu?.items.find((row) => row.id === itemId);

  if (!item) {
    return { status: "not_found" };
  }

  return { status: "ok", item };
}

export type ReorderResult = { status: "ok" } | { status: "invalid_order" } | { status: "not_found" };

/**
 * C24b：按数组顺序把 sort_order 设成 0,1,2…（一个事务）。
 * `ids` 必须**正好是**这一组的全部 id（少了、多了、重复、别家店的 → invalid_order）。
 */
async function applyOrder(
  db: Db,
  kind: "categories" | "items",
  ids: string[],
  expected: string[],
): Promise<ReorderResult> {
  const wanted = ids.map((id) => id.toLowerCase());
  const actual = new Set(expected.map((id) => id.toLowerCase()));

  if (
    wanted.length !== actual.size ||
    new Set(wanted).size !== wanted.length ||
    wanted.some((id) => !actual.has(id))
  ) {
    return { status: "invalid_order" };
  }

  await db.transaction(async (tx) => {
    for (let index = 0; index < wanted.length; index += 1) {
      const id = wanted[index]!;
      if (kind === "categories") {
        await tx.update(menuCategories).set({ sortOrder: index }).where(eq(menuCategories.id, id));
      } else {
        await tx.update(menuItems).set({ sortOrder: index }).where(eq(menuItems.id, id));
      }
    }
  });

  return { status: "ok" };
}

export async function reorderCategories(
  db: Db,
  restaurantId: string,
  ids: string[],
): Promise<ReorderResult> {
  if (!(await restaurantExists(db, restaurantId))) {
    return { status: "not_found" };
  }

  if (ids.some((id) => !UUID_PATTERN.test(id))) {
    return { status: "invalid_order" };
  }

  const rows = await db
    .select({ id: menuCategories.id })
    .from(menuCategories)
    .where(eq(menuCategories.restaurantId, restaurantId));

  return applyOrder(db, "categories", ids, rows.map((row) => row.id));
}

export async function reorderCategoryItems(
  db: Db,
  restaurantId: string,
  categoryId: string,
  ids: string[],
): Promise<ReorderResult> {
  if (!(await categoryBelongsToRestaurant(db, categoryId, restaurantId))) {
    return { status: "not_found" };
  }

  if (ids.some((id) => !UUID_PATTERN.test(id))) {
    return { status: "invalid_order" };
  }

  const rows = await db
    .select({ id: menuItems.id })
    .from(menuItems)
    .where(and(eq(menuItems.categoryId, categoryId), eq(menuItems.restaurantId, restaurantId)));

  return applyOrder(db, "items", ids, rows.map((row) => row.id));
}

export type PatchCategoryInput = {
  isPublished?: boolean;
  /** 「HH:MM」或 null（全天）；两个要么都给、要么都不给 */
  availableFrom?: string | null;
  availableTo?: string | null;
};

export async function patchAdminMenuCategory(
  db: Db,
  restaurantId: string,
  categoryId: string,
  patch: PatchCategoryInput,
): Promise<{ status: "ok"; category: AdminMenuCategoryRow } | { status: "not_found" } | { status: "invalid_time" }> {
  if (!(await categoryBelongsToRestaurant(db, categoryId, restaurantId))) {
    return { status: "not_found" };
  }

  const hasFrom = patch.availableFrom !== undefined;
  const hasTo = patch.availableTo !== undefined;

  // 只给一个时间 → 400；两个必须同为 null 或同为合法时间
  if (hasFrom !== hasTo) {
    return { status: "invalid_time" };
  }

  if (hasFrom) {
    const from = patch.availableFrom ?? null;
    const to = patch.availableTo ?? null;

    if ((from === null) !== (to === null)) {
      return { status: "invalid_time" };
    }

    if (from !== null && to !== null && (!isValidHhmm(from) || !isValidHhmm(to) || from === to)) {
      return { status: "invalid_time" };
    }
  }

  const values: Partial<{ isPublished: boolean; availableFrom: string | null; availableTo: string | null }> = {};
  if (patch.isPublished !== undefined) values.isPublished = patch.isPublished;
  if (hasFrom) {
    values.availableFrom = patch.availableFrom ?? null;
    values.availableTo = patch.availableTo ?? null;
  }

  if (Object.keys(values).length > 0) {
    await db.update(menuCategories).set(values).where(eq(menuCategories.id, categoryId));
  }

  const menu = await listAdminMenu(db, restaurantId);
  const category = menu?.categories.find((row) => row.id === categoryId);

  if (!category) {
    return { status: "not_found" };
  }

  return { status: "ok", category };
}

export function registerAdminMenuRoutes(scope: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  scope.get<{ Querystring: { restaurantId?: string } }>(
    "/menu",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request, reply) => {
      const restaurantId = request.query.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
      const menu = await listAdminMenu(db, restaurantId);

      if (!menu) {
        reply.code(404).send({ error: "restaurant_not_found" });
        return;
      }

      reply.send({ restaurant_id: restaurantId, ...menu });
    },
  );

  scope.post<{
    Body: {
      restaurantId?: string;
      categoryId: string;
      name: string;
      description?: string;
      priceCents: number;
      spicyLevel?: number;
      tags?: MenuTag[];
      isAvailable?: boolean;
      sortOrder?: number;
    };
  }>(
    "/menu/items",
    {
      schema: {
        body: {
          type: "object",
          required: ["categoryId", "name", "priceCents"],
          additionalProperties: false,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            categoryId: { type: "string", format: "uuid" },
            name: { type: "string", minLength: 1, maxLength: 100 },
            description: { type: "string", maxLength: 500 },
            priceCents: { type: "integer" },
            spicyLevel: { type: "integer", minimum: 0, maximum: 3 },
            tags: {
              type: "array",
              items: { type: "string", enum: [...MENU_TAGS] },
            },
            isAvailable: { type: "boolean" },
            sortOrder: { type: "integer" },
          },
        },
      },
    },
    async (request, reply) => {
      if (request.body.priceCents < 0) {
        reply.code(400).send({ error: "invalid_price" });
        return;
      }

      if (request.body.tags !== undefined && !isMenuTagArray(request.body.tags)) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const result = await createAdminMenuItem(db, {
        restaurantId: request.body.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID,
        categoryId: request.body.categoryId,
        name: request.body.name,
        description: request.body.description,
        priceCents: request.body.priceCents,
        spicyLevel: request.body.spicyLevel,
        tags: request.body.tags,
        isAvailable: request.body.isAvailable,
        sortOrder: request.body.sortOrder,
      });

      if (result.status === "invalid_price") {
        reply.code(400).send({ error: "invalid_price" });
        return;
      }

      if (result.status === "restaurant_not_found") {
        reply.code(404).send({ error: "restaurant_not_found" });
        return;
      }

      if (result.status === "category_not_found") {
        reply.code(404).send({ error: "category_not_found" });
        return;
      }

      if (result.status === "duplicate_name") {
        reply.code(409).send({ error: "duplicate_name" });
        return;
      }

      reply.code(201).send({ item: result.item });
    },
  );

  scope.patch<{
    Params: { id: string };
    Body: {
      restaurantId?: string;
      name?: string;
      description?: string;
      priceCents?: number;
      spicyLevel?: number;
      tags?: MenuTag[];
      isAvailable?: boolean;
      sortOrder?: number;
      categoryId?: string;
      /** C24b */
      image?: string | null;
      image_color?: string | null;
      is_published?: boolean;
    };
  }>(
    "/menu/items/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            name: { type: "string", minLength: 1, maxLength: 100 },
            description: { type: "string", maxLength: 500 },
            priceCents: { type: "integer" },
            spicyLevel: { type: "integer", minimum: 0, maximum: 3 },
            tags: {
              type: "array",
              items: { type: "string", enum: [...MENU_TAGS] },
            },
            isAvailable: { type: "boolean" },
            sortOrder: { type: "integer" },
            categoryId: { type: "string", format: "uuid" },
            // C24b：图片 / 主色 / 发布开关（图片内容在下面单独校验 → 400 invalid_image）
            image: { type: ["string", "null"] },
            image_color: { type: ["string", "null"] },
            is_published: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const { image, image_color: imageColor } = request.body;

      if (typeof image === "string" && !isValidImageDataUrl(image)) {
        reply.code(400).send({ error: "invalid_image" });
        return;
      }

      if (typeof imageColor === "string" && !isValidImageColor(imageColor)) {
        reply.code(400).send({ error: "invalid_image_color" });
        return;
      }

      if (request.body.priceCents !== undefined && request.body.priceCents < 0) {
        reply.code(400).send({ error: "invalid_price" });
        return;
      }

      if (request.body.tags !== undefined && !isMenuTagArray(request.body.tags)) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const restaurantId = request.body.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
      const result = await patchAdminMenuItem(db, request.params.id, restaurantId, {
        name: request.body.name,
        description: request.body.description,
        priceCents: request.body.priceCents,
        spicyLevel: request.body.spicyLevel,
        tags: request.body.tags,
        isAvailable: request.body.isAvailable,
        sortOrder: request.body.sortOrder,
        categoryId: request.body.categoryId,
        image,
        imageColor,
        isPublished: request.body.is_published,
      });

      if (result.status === "invalid_price") {
        reply.code(400).send({ error: "invalid_price" });
        return;
      }

      if (result.status === "not_found") {
        reply.code(404).send({ error: "menu_item_not_found" });
        return;
      }

      if (result.status === "category_not_found") {
        reply.code(404).send({ error: "category_not_found" });
        return;
      }

      if (result.status === "duplicate_name") {
        reply.code(409).send({ error: "duplicate_name" });
        return;
      }

      reply.send({ item: result.item });
    },
  );

  // C23a：整组替换一道菜的规格 / 辣度 / 加料
  scope.put<{
    Params: { id: string };
    Body: {
      restaurantId?: string;
      spice_choices: number[];
      variants: Array<{
        id?: string;
        name: string;
        price_cents: number;
        is_default: boolean;
        is_available?: boolean;
      }>;
      addons: Array<{
        id?: string;
        name: string;
        price_cents: number;
        is_available?: boolean;
      }>;
    };
  }>(
    "/menu/items/:id/options",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["spice_choices", "variants", "addons"],
          additionalProperties: false,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            spice_choices: {
              type: "array",
              maxItems: 4,
              uniqueItems: true,
              items: { type: "integer", minimum: 0, maximum: 3 },
            },
            variants: {
              type: "array",
              maxItems: 6,
              items: {
                type: "object",
                required: ["name", "price_cents", "is_default"],
                additionalProperties: false,
                properties: {
                  id: { type: "string", format: "uuid" },
                  name: { type: "string", minLength: 1, maxLength: 20 },
                  price_cents: { type: "integer", minimum: 0, maximum: 1000000 },
                  is_default: { type: "boolean" },
                  is_available: { type: "boolean" },
                },
              },
            },
            addons: {
              type: "array",
              maxItems: 10,
              items: {
                type: "object",
                required: ["name", "price_cents"],
                additionalProperties: false,
                properties: {
                  id: { type: "string", format: "uuid" },
                  name: { type: "string", minLength: 1, maxLength: 20 },
                  price_cents: { type: "integer", minimum: 0, maximum: 1000000 },
                  is_available: { type: "boolean" },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await replaceMenuItemOptions(
        db,
        request.params.id,
        request.body.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID,
        {
          spiceChoices: request.body.spice_choices,
          variants: request.body.variants.map((variant) => ({
            id: variant.id,
            name: variant.name,
            priceCents: variant.price_cents,
            isDefault: variant.is_default,
            isAvailable: variant.is_available,
          })),
          addons: request.body.addons.map((addon) => ({
            id: addon.id,
            name: addon.name,
            priceCents: addon.price_cents,
            isAvailable: addon.is_available,
          })),
        },
      );

      if (result.status === "invalid_request") {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      if (result.status === "not_found") {
        reply.code(404).send({ error: "menu_item_not_found" });
        return;
      }

      if (result.status === "option_not_found") {
        reply.code(404).send({ error: "option_not_found" });
        return;
      }

      if (result.status === "duplicate_name") {
        reply.code(409).send({ error: "duplicate_name" });
        return;
      }

      reply.send({ item: result.item });
    },
  );

  // C24b：分类整组排序（上移 / 下移后把整组新顺序发过来）
  scope.put<{ Body: { restaurantId?: string; ids: string[] } }>(
    "/menu/categories/order",
    {
      schema: {
        body: {
          type: "object",
          required: ["ids"],
          additionalProperties: false,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            ids: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              uniqueItems: true,
              items: { type: "string", format: "uuid" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const restaurantId = request.body.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
      const result = await reorderCategories(db, restaurantId, request.body.ids);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "restaurant_not_found" });
        return;
      }

      if (result.status === "invalid_order") {
        reply.code(400).send({ error: "invalid_order" });
        return;
      }

      const menu = await listAdminMenu(db, restaurantId);
      reply.send({ categories: menu?.categories ?? [] });
    },
  );

  // C24b：一个分类里的菜整组排序
  scope.put<{ Params: { id: string }; Body: { restaurantId?: string; ids: string[] } }>(
    "/menu/categories/:id/items/order",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          required: ["ids"],
          additionalProperties: false,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            ids: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              uniqueItems: true,
              items: { type: "string", format: "uuid" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const restaurantId = request.body.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
      const result = await reorderCategoryItems(db, restaurantId, request.params.id, request.body.ids);

      if (result.status === "not_found") {
        reply.code(404).send({ error: "category_not_found" });
        return;
      }

      if (result.status === "invalid_order") {
        reply.code(400).send({ error: "invalid_order" });
        return;
      }

      const menu = await listAdminMenu(db, restaurantId);
      reply.send({ items: (menu?.items ?? []).filter((row) => row.category_id === request.params.id) });
    },
  );

  // C24b：分类的发布开关 / 供应时间
  scope.patch<{
    Params: { id: string };
    Body: {
      restaurantId?: string;
      is_published?: boolean;
      available_from?: string | null;
      available_to?: string | null;
    };
  }>(
    "/menu/categories/:id",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            is_published: { type: "boolean" },
            available_from: { type: ["string", "null"], maxLength: 5 },
            available_to: { type: ["string", "null"], maxLength: 5 },
          },
        },
      },
    },
    async (request, reply) => {
      const { restaurantId: rawRestaurantId, ...rest } = request.body;

      // 至少要改一项（只带 restaurantId 不算）
      if (Object.keys(rest).length === 0) {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      const restaurantId = rawRestaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
      const result = await patchAdminMenuCategory(db, restaurantId, request.params.id, {
        isPublished: rest.is_published,
        ...(rest.available_from !== undefined ? { availableFrom: rest.available_from } : {}),
        ...(rest.available_to !== undefined ? { availableTo: rest.available_to } : {}),
      });

      if (result.status === "not_found") {
        reply.code(404).send({ error: "category_not_found" });
        return;
      }

      if (result.status === "invalid_time") {
        reply.code(400).send({ error: "invalid_time" });
        return;
      }

      reply.send({ category: result.category });
    },
  );

  // C23b：设置某道菜今天的售罄状态 / 剩余份数
  scope.put<{
    Params: { id: string };
    Body: {
      restaurantId?: string;
      sold_out?: boolean;
      remaining_today?: number | null;
    };
  }>(
    "/menu/items/:id/stock",
    {
      schema: {
        params: {
          type: "object",
          required: ["id"],
          additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            restaurantId: { type: "string", format: "uuid" },
            sold_out: { type: "boolean" },
            remaining_today: { type: ["integer", "null"], minimum: 0, maximum: 9999 },
          },
        },
      },
    },
    async (request, reply) => {
      const restaurantId = request.body.restaurantId ?? DEFAULT_SEED_RESTAURANT_ID;
      const result = await setDailyStock(
        db,
        request.params.id,
        restaurantId,
        stockBusinessDate(),
        {
          soldOut: request.body.sold_out,
          remainingToday: request.body.remaining_today,
        },
      );

      if (result.status === "invalid_request") {
        reply.code(400).send({ error: "invalid_request" });
        return;
      }

      if (result.status === "not_found") {
        reply.code(404).send({ error: "menu_item_not_found" });
        return;
      }

      const menu = await listAdminMenu(db, restaurantId);
      const item = menu?.items.find((row) => row.id === request.params.id);

      if (!item) {
        reply.code(404).send({ error: "menu_item_not_found" });
        return;
      }

      reply.send({ item });
    },
  );
}

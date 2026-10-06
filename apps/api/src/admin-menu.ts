import {
  MENU_TAGS,
  menuCategories,
  menuItems,
  restaurants,
  type Db,
  type MenuTag,
} from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 种子店默认 restaurantId（川味小馆） */
export const DEFAULT_SEED_RESTAURANT_ID = "a0000000-0000-4000-8000-000000000002";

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
};

export type AdminMenuCategoryRow = {
  id: string;
  name: string;
  sort_order: number;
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
      tags: menuItems.tags,
      isAvailable: menuItems.isAvailable,
      sortOrder: menuItems.sortOrder,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(eq(menuItems.restaurantId, restaurantId))
    .orderBy(asc(menuItems.sortOrder), asc(menuItems.name));

  return {
    categories: categories.map((row) => ({
      id: row.id,
      name: row.name,
      sort_order: row.sortOrder,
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
  }> = {};

  if (patch.name !== undefined) values.name = patch.name.trim();
  if (patch.description !== undefined) values.description = patch.description;
  if (patch.priceCents !== undefined) values.priceCents = patch.priceCents;
  if (patch.spicyLevel !== undefined) values.spicyLevel = patch.spicyLevel;
  if (patch.tags !== undefined) values.tags = patch.tags;
  if (patch.isAvailable !== undefined) values.isAvailable = patch.isAvailable;
  if (patch.sortOrder !== undefined) values.sortOrder = patch.sortOrder;
  if (patch.categoryId !== undefined) values.categoryId = patch.categoryId;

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
          },
        },
      },
    },
    async (request, reply) => {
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
}

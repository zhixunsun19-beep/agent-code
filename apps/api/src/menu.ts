import {
  menuCategories,
  menuItems,
  restaurants,
  type Db,
  type MenuTag,
} from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

/** 菜单里的一道菜：只给顾客能看的字段，不带上下架、排序、时间戳这些内部列 */
export type MenuEntry = {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  spicyLevel: number;
  tags: MenuTag[];
};

/** 一个分类，和它下面所有在售的菜 */
export type MenuSection = {
  id: string;
  name: string;
  items: MenuEntry[];
};

export type RestaurantMenu = {
  restaurant: { id: string; name: string };
  currency: "CNY";
  categories: MenuSection[];
};

export type MenuItemDetail = MenuEntry & {
  category: { id: string; name: string };
};

/**
 * 按分类分好组的在售菜单。
 *
 * 餐厅不存在返回 null；餐厅存在但一道在售的菜都没有，返回 `categories: []`。
 * 用 innerJoin 连 menu_items，所以「一道在售的菜都没有的分类」自然不会出现。
 */
export async function getRestaurantMenu(
  db: Db,
  restaurantId: string,
): Promise<RestaurantMenu | null> {
  const [restaurant] = await db
    .select({ id: restaurants.id, name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!restaurant) {
    return null;
  }

  // 排序全交给 SQL，不依赖插入顺序：先分类后菜，各自 sort_order 再 name
  const rows = await db
    .select({
      categoryId: menuCategories.id,
      categoryName: menuCategories.name,
      itemId: menuItems.id,
      itemName: menuItems.name,
      description: menuItems.description,
      priceCents: menuItems.priceCents,
      spicyLevel: menuItems.spicyLevel,
      tags: menuItems.tags,
    })
    .from(menuCategories)
    .innerJoin(
      menuItems,
      and(eq(menuItems.categoryId, menuCategories.id), eq(menuItems.isAvailable, true)),
    )
    // 菜品归属由分类决定（种子测试会保证两者一致），这里只按分类过滤餐厅
    .where(eq(menuCategories.restaurantId, restaurantId))
    .orderBy(
      asc(menuCategories.sortOrder),
      asc(menuCategories.name),
      asc(menuItems.sortOrder),
      asc(menuItems.name),
    );

  // rows 已按分类排好，Map 的插入顺序就是分类顺序
  const sections = new Map<string, MenuSection>();

  for (const row of rows) {
    let section = sections.get(row.categoryId);

    if (!section) {
      section = { id: row.categoryId, name: row.categoryName, items: [] };
      sections.set(row.categoryId, section);
    }

    section.items.push({
      id: row.itemId,
      name: row.itemName,
      description: row.description,
      priceCents: row.priceCents,
      spicyLevel: row.spicyLevel,
      tags: row.tags,
    });
  }

  return {
    restaurant,
    currency: "CNY",
    categories: [...sections.values()],
  };
}

/**
 * 只找「属于这家餐厅、并且在售」的菜。
 * 不存在 / 已下架 / 别家店的，统一返回 null —— 不告诉外面「这道菜存在但下架了」。
 */
export async function getMenuItem(
  db: Db,
  restaurantId: string,
  itemId: string,
): Promise<MenuItemDetail | null> {
  const [row] = await db
    .select({
      id: menuItems.id,
      name: menuItems.name,
      description: menuItems.description,
      priceCents: menuItems.priceCents,
      spicyLevel: menuItems.spicyLevel,
      tags: menuItems.tags,
      categoryId: menuCategories.id,
      categoryName: menuCategories.name,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(
      and(
        eq(menuItems.id, itemId),
        eq(menuItems.restaurantId, restaurantId),
        eq(menuItems.isAvailable, true),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceCents: row.priceCents,
    spicyLevel: row.spicyLevel,
    tags: row.tags,
    category: { id: row.categoryId, name: row.categoryName },
  };
}

// ------------------------------------------------------------------ JSON Schema

const menuParamsSchema = {
  type: "object",
  required: ["restaurantId"],
  additionalProperties: false,
  properties: { restaurantId: { type: "string", format: "uuid" } },
};

const menuItemParamsSchema = {
  type: "object",
  required: ["restaurantId", "itemId"],
  additionalProperties: false,
  properties: {
    restaurantId: { type: "string", format: "uuid" },
    itemId: { type: "string", format: "uuid" },
  },
};

/**
 * 公开的菜单接口。
 *
 * 挂在 /api/admin 前缀**外面**，不需要管理员 token —— 看菜单的是顾客。
 * 路径参数写 schema：格式不对会被统一错误处理变成 400 invalid_request。
 * 单道菜也挂在餐厅下面，以后 Agent 只能查「当前这家店」的菜。
 */
export function registerMenuRoutes(app: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  app.get<{ Params: { restaurantId: string } }>(
    "/api/restaurants/:restaurantId/menu",
    { schema: { params: menuParamsSchema } },
    async (request, reply) => {
      const menu = await getRestaurantMenu(db, request.params.restaurantId);

      if (!menu) {
        reply.code(404).send({ error: "restaurant_not_found" });
        return;
      }

      reply.send(menu);
    },
  );

  app.get<{ Params: { restaurantId: string; itemId: string } }>(
    "/api/restaurants/:restaurantId/menu-items/:itemId",
    { schema: { params: menuItemParamsSchema } },
    async (request, reply) => {
      const item = await getMenuItem(db, request.params.restaurantId, request.params.itemId);

      if (!item) {
        reply.code(404).send({ error: "menu_item_not_found" });
        return;
      }

      reply.send(item);
    },
  );
}

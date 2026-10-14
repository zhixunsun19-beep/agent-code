import { resolveCode } from "@agent-code/agent-resolver";
import {
  menuCategories,
  menuItems,
  restaurants,
  type Db,
  type MenuTag,
} from "@agent-code/db";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { loadItemOptions, type MenuOptionAddon, type MenuOptionVariant } from "./recommend";
import {
  isSoldOutToday,
  loadDailyStock,
  remainingOf,
  stockBusinessDate,
} from "./menu-stock";

/**
 * 菜单里的一道菜：只给顾客能看的字段，不带上下架、排序、时间戳这些内部列。
 * （`getMenuItem` 的输出仍然是这 6 个字段，C23a 的选项只挂在 `getRestaurantMenu` 上。）
 */
export type MenuEntry = {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  spicyLevel: number;
  tags: MenuTag[];
};

/** C23a：菜单里的一道菜 = 基础字段 + 规格 / 加料 / 可选辣度 */
export type MenuItemEntry = MenuEntry & {
  variants: MenuOptionVariant[];
  addons: MenuOptionAddon[];
  /** 可选的辣度（升序）；空数组 = 这道菜不能选辣度 */
  spiceChoices: number[];
  /** C23b：今天卖完了吗（商家手动标售罄 或 份数卖到 0） */
  soldOut: boolean;
  /** C23b：今天还剩几份；不限量（没设份数）为 null */
  remainingToday: number | null;
  /** C24a：菜品图（data URL）；没图或没要图（聊天工具）时为 null */
  image: string | null;
  /** C24a/C24b：图片主色 #rrggbb；没有为 null */
  imageColor: string | null;
};

/** 一个分类，和它下面所有在售的菜 */
export type MenuSection = {
  id: string;
  name: string;
  items: MenuItemEntry[];
};

/** C24a：菜单里带的店铺信息（头图只在顾客菜单接口里给，聊天工具里是 null） */
export type MenuRestaurantInfo = {
  id: string;
  name: string;
  address: string;
  phone: string | null;
  coverImage: string | null;
};

export type RestaurantMenu = {
  restaurant: MenuRestaurantInfo;
  currency: "CNY";
  categories: MenuSection[];
};

export type MenuItemDetail = MenuEntry & {
  category: { id: string; name: string };
};

/**
 * uuid 形状。id 格式不对就直接返回，不把非法值丢给 Postgres
 * —— 否则会报 `invalid input syntax for type uuid` 变成 500。
 * C09 里 AI 传进来的 id 可能是随便写的字符串，这层挡在前面。
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * C23b：`getRestaurantMenu` 的选项。
 * - `soldOut: "include"`（默认）：包含售罄的菜（顾客菜单、外部接口要看到它 + `soldOut: true`）；
 *   `"exclude"`：把售罄的菜整个删掉（聊天工具 `get_menu`：模型不该拿到它）。
 * - `now`：注入「现在」方便测试。
 */
export type GetRestaurantMenuOptions = {
  soldOut?: "include" | "exclude";
  now?: Date;
  /**
   * C24a：要不要带图片（菜品图、店铺头图）。默认不带（null）——
   * 图片是几百 KB 的 data URL，只有顾客菜单接口需要，不能塞给模型。
   */
  withImages?: boolean;
};

/**
 * 按分类分好组的在售菜单。
 *
 * 餐厅不存在（或 restaurantId 不是 uuid）返回 null；
 * 餐厅存在但一道在售的菜都没有，返回 `categories: []`。
 * 用 innerJoin 连 menu_items，所以「一道在售的菜都没有的分类」自然不会出现。
 */
export async function getRestaurantMenu(
  db: Db,
  restaurantId: string,
  options: GetRestaurantMenuOptions = {},
): Promise<RestaurantMenu | null> {
  if (!UUID_PATTERN.test(restaurantId)) {
    return null;
  }

  const withImages = options.withImages === true;
  const [restaurantRow] = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      address: restaurants.address,
      phone: restaurants.phone,
      coverImage: withImages ? restaurants.coverImage : sql<string | null>`null`,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!restaurantRow) {
    return null;
  }

  const restaurant: MenuRestaurantInfo = {
    id: restaurantRow.id,
    name: restaurantRow.name,
    address: restaurantRow.address,
    phone: restaurantRow.phone ?? null,
    coverImage: restaurantRow.coverImage ?? null,
  };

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
      spiceChoices: menuItems.spiceChoices,
      tags: menuItems.tags,
      image: withImages ? menuItems.image : sql<string | null>`null`,
      imageColor: menuItems.imageColor,
    })
    .from(menuCategories)
    .innerJoin(
      menuItems,
      and(eq(menuItems.categoryId, menuCategories.id), eq(menuItems.isAvailable, true)),
    )
    // 分类和菜品两边都按餐厅过滤，双保险：万一某道菜的 restaurant_id 和它分类的不一致，
    // 也不会顺着分类漏进别家餐厅的菜单里。
    .where(
      and(
        eq(menuCategories.restaurantId, restaurantId),
        eq(menuItems.restaurantId, restaurantId),
      ),
    )
    .orderBy(
      asc(menuCategories.sortOrder),
      asc(menuCategories.name),
      asc(menuItems.sortOrder),
      asc(menuItems.name),
    );

  // C23a：一次查出这些菜的规格 / 加料（只查本店、在售）
  const itemOptions = await loadItemOptions(
    db,
    restaurantId,
    rows.map((row) => row.itemId),
  );

  // C23b：今天（北京日期）的售卖情况
  const businessDate = stockBusinessDate(options.now);
  const dailyStock = await loadDailyStock(
    db,
    restaurantId,
    rows.map((row) => row.itemId),
    businessDate,
  );
  const excludeSoldOut = options.soldOut === "exclude";

  // rows 已按分类排好，Map 的插入顺序就是分类顺序
  const sections = new Map<string, MenuSection>();

  for (const row of rows) {
    const itemId = row.itemId.toLowerCase();
    const stock = dailyStock.get(itemId);
    const soldOut = isSoldOutToday(stock);

    // 排除模式下直接跳过售罄的菜（顺手也去掉「整类都卖完了」的空分类）
    if (excludeSoldOut && soldOut) {
      continue;
    }

    let section = sections.get(row.categoryId);

    if (!section) {
      section = { id: row.categoryId, name: row.categoryName, items: [] };
      sections.set(row.categoryId, section);
    }

    const entryOptions = itemOptions.get(itemId);

    section.items.push({
      id: row.itemId,
      name: row.itemName,
      description: row.description,
      priceCents: row.priceCents,
      spicyLevel: row.spicyLevel,
      tags: row.tags,
      variants: (entryOptions?.variants ?? []).map((variant) => ({
        id: variant.id,
        name: variant.name,
        priceCents: variant.priceCents,
        isDefault: variant.isDefault,
      })),
      addons: (entryOptions?.addons ?? []).map((addon) => ({
        id: addon.id,
        name: addon.name,
        priceCents: addon.priceCents,
      })),
      spiceChoices: [...row.spiceChoices].sort((a, b) => a - b),
      soldOut,
      remainingToday: remainingOf(stock),
      image: row.image ?? null,
      imageColor: row.imageColor ?? null,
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
 * id 不是 uuid 也返回 null，不查库。
 *
 * 这是给后端内部（C09 的 AI 工具）用的，不对外开路由。
 */
export async function getMenuItem(
  db: Db,
  restaurantId: string,
  itemId: string,
): Promise<MenuItemDetail | null> {
  if (!UUID_PATTERN.test(restaurantId) || !UUID_PATTERN.test(itemId)) {
    return null;
  }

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

/**
 * 公开的菜单接口。
 *
 * **必须通过码来查**，不接受餐厅 id —— 码停用了菜单就跟着查不到，
 * 否则别人只要知道餐厅 id 就能绕过停用。
 * 挂在 /api/admin 前缀**外面**，不需要管理员 token：看菜单的是顾客。
 *
 * 故意不写 params schema：格式不对（小写、超长、中文、注入串）要由 resolveCode
 * 判成 404 `code_not_found`，而不是 schema 校验失败的 400。状态码和响应体形状
 * 与 GET /api/codes/:codeId 完全一致。
 *
 * 单道菜**不对外开放**，只给后端内部调用上面的 getMenuItem（C09 的 get_menu_item 工具）。
 */
export function registerMenuRoutes(app: FastifyInstance, options: { db: Db }): void {
  const { db } = options;

  app.get<{ Params: { codeId: string } }>("/api/codes/:codeId/menu", async (request, reply) => {
    const result = await resolveCode(db, request.params.codeId);

    if (result.status === "disabled") {
      reply.code(410).send({ error: "code_disabled" });
      return;
    }

    if (result.status === "not_found") {
      reply.code(404).send({ error: "code_not_found" });
      return;
    }

    const menu = await getRestaurantMenu(db, result.data.restaurant.id, { withImages: true });

    // 码有效但餐厅查不出菜单，理论上不会发生；真发生了也不对外暴露原因
    if (!menu) {
      reply.code(404).send({ error: "code_not_found" });
      return;
    }

    reply.send(menu);
  });
}

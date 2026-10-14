import type { ToolOutcome } from "@agent-code/agent-tools";
import {
  menuCategories,
  menuItemAddons,
  menuItems,
  menuItemVariants,
  type Db,
  type MenuTag,
} from "@agent-code/db";
import { and, asc, eq, inArray } from "drizzle-orm";

/**
 * uuid 形状。id 格式不对就直接返回，不把非法值丢给 Postgres
 * —— 否则会报 `invalid input syntax for type uuid` 变成 500。
 * 模型传进来的 id 可能是随便写的字符串，这层挡在前面。（和 menu.ts 同一份写法）
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `recommend_items` 的参数规则。
 *
 * **只有这一份**：既发给模型看，也用来校验。每一层都写 `additionalProperties: false`，
 * 所以 `price` / `price_cents` / `total` / `unit_price` 之类**不管叫什么名字**都被拒掉，
 * 不需要列黑名单。`quantity`、`party_size`、`budget_cents` 都是 `integer`，
 * 配合框架里 Ajv 的 `coerceTypes: false`，`"2"`、`1.5` 这种值也过不了。
 */
export const RECOMMEND_ITEMS_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    party_size: { type: "integer", minimum: 1, maximum: 20, description: "用餐人数" },
    budget_cents: {
      type: "integer",
      minimum: 1,
      maximum: 100000000,
      description: "预算，单位是分（300 元 = 30000）。顾客没说预算就不要传",
    },
    constraints: {
      type: "object",
      description: "忌口开关，可以不传，也可以只传一部分",
      properties: {
        no_spicy: { type: "boolean", description: "不吃辣" },
        vegetarian: { type: "boolean", description: "只要素食" },
        no_cilantro: { type: "boolean", description: "不要香菜" },
        no_peanut: { type: "boolean", description: "不要花生" },
      },
      additionalProperties: false,
    },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 15,
      description: "挑好的菜：菜品 id（来自 get_menu）和份数。不要传价格",
      items: {
        type: "object",
        properties: {
          item_id: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "菜品 id（来自 get_menu 的结果）",
          },
          quantity: { type: "integer", minimum: 1, maximum: 10, description: "份数" },
        },
        required: ["item_id", "quantity"],
        additionalProperties: false,
      },
    },
  },
  required: ["party_size", "items"],
  additionalProperties: false,
};

export const RECOMMEND_ITEMS_DESCRIPTION =
  "把你从 get_menu 结果里挑好的菜交给服务端核算。只传菜品 id 和份数，不要传任何价格或总价——单价、小计、总价、是否超预算、是否符合忌口都由服务端按数据库计算和检查。budget_cents 的单位是分（300 元就是 30000）。通过时返回每道菜的 name、unit_price_cents、quantity、subtotal_cents，以及 total_cents、party_size、budget_cents、within_budget，还有一个 bill_text——那是服务端渲染好的中文账单，回给顾客时必须逐字照抄它的内容，不要自己重写、不要漏项、不要改数字。不通过时返回 error：invalid_arguments（参数不对）、item_not_found（item_ids 是查不到的菜品 id）、constraint_violation（violations 列出哪道菜违反了哪条忌口）、over_budget（total_cents 是实际总价，budget_cents 是预算）。有未提交的已确认单或已提交给厨房的单时仍可推荐（例如给饮料另开新单配菜）；不通过时请换菜或调整份数后再调用。";

export type RecommendItemArg = { item_id: string; quantity: number };

export type RecommendConstraints = {
  no_spicy?: boolean;
  vegetarian?: boolean;
  no_cilantro?: boolean;
  no_peanut?: boolean;
};

export type RecommendArgs = {
  party_size: number;
  budget_cents?: number;
  constraints?: RecommendConstraints;
  items: RecommendItemArg[];
};

/** 从数据库查出来的、真正在售的菜 */
export type PricedItem = {
  id: string;
  name: string;
  priceCents: number;
  spicyLevel: number;
  tags: MenuTag[];
};

/** 忌口开关的固定顺序 —— `rules` 一律按这个顺序列 */
const RULE_ORDER = ["no_spicy", "vegetarian", "no_cilantro", "no_peanut"] as const;

type RuleName = (typeof RULE_ORDER)[number];

/**
 * 按 id 一次查完本店在售的菜。
 *
 * 餐厅**只来自 `context.restaurantId`**（服务端按会话查出来的），参数里没有餐厅。
 * 不是 uuid 的 id 不查库（和 `getMenuItem` 一致），剩下的去重、转小写后再查。
 */
export async function loadPricedItems(
  db: Db,
  restaurantId: string,
  itemIds: string[],
): Promise<PricedItem[]> {
  const candidates = new Set<string>();

  for (const id of itemIds) {
    const normalized = id.toLowerCase();

    if (UUID_PATTERN.test(normalized)) {
      candidates.add(normalized);
    }
  }

  if (candidates.size === 0) {
    return [];
  }

  const rows = await db
    .select({
      id: menuItems.id,
      name: menuItems.name,
      priceCents: menuItems.priceCents,
      spicyLevel: menuItems.spicyLevel,
      tags: menuItems.tags,
    })
    .from(menuItems)
    // C24b：没发布的菜 / 没发布的分类，算价、推荐、核实都当不存在
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(
      and(
        eq(menuItems.restaurantId, restaurantId),
        eq(menuItems.isAvailable, true),
        eq(menuItems.isPublished, true),
        eq(menuCategories.isPublished, true),
        inArray(menuItems.id, [...candidates]),
      ),
    );

  // 全小写，和 uuid 在 Postgres 里的比较规则一致
  return rows.map((row) => ({
    id: row.id.toLowerCase(),
    name: row.name,
    priceCents: row.priceCents,
    spicyLevel: row.spicyLevel,
    tags: row.tags,
  }));
}

/** 账单里的一项 */
export type BillEntry = { name: string; quantity: number; subtotalCents: number };

/** C23a：一个规格（绝对价；同一道菜最多一个是默认） */
export type MenuOptionVariant = {
  id: string;
  name: string;
  priceCents: number;
  isDefault: boolean;
};

/** C23a：一样加料（每样最多选一次） */
export type MenuOptionAddon = { id: string; name: string; priceCents: number };

/** C23a：一道菜的选项（只含本店、在售的规格与加料） */
export type MenuItemOptions = {
  itemId: string;
  variants: MenuOptionVariant[];
  addons: MenuOptionAddon[];
  /** 这道菜可选的辣度（升序）；空数组 = 不能选辣度 */
  spiceChoices: number[];
};

/** 取默认规格：有 is_default 就用它，否则退化成第一个（没有规格时返回 undefined） */
export function defaultVariant(options: MenuItemOptions | undefined): MenuOptionVariant | undefined {
  if (!options || options.variants.length === 0) {
    return undefined;
  }

  return options.variants.find((variant) => variant.isDefault) ?? options.variants[0];
}

/**
 * C23a：按菜 id 一次查出「规格 / 加料 / 可选辣度」。
 *
 * 和 `loadPricedItems` 一样：餐厅只从参数来、只查本店、只查在售。
 * 不是 uuid 的 id 不查库。返回 Map，key 是小写的菜品 id；查不到这道菜的（下架 / 别家店）就没有 key。
 * 纯查询、不抛错。
 */
export async function loadItemOptions(
  db: Db,
  restaurantId: string,
  itemIds: string[],
): Promise<Map<string, MenuItemOptions>> {
  const candidates = new Set<string>();

  for (const id of itemIds) {
    const normalized = id.toLowerCase();

    if (UUID_PATTERN.test(normalized)) {
      candidates.add(normalized);
    }
  }

  const result = new Map<string, MenuItemOptions>();

  if (candidates.size === 0) {
    return result;
  }

  const itemRows = await db
    .select({ id: menuItems.id, spiceChoices: menuItems.spiceChoices })
    .from(menuItems)
    .where(
      and(
        eq(menuItems.restaurantId, restaurantId),
        eq(menuItems.isAvailable, true),
        inArray(menuItems.id, [...candidates]),
      ),
    );

  for (const row of itemRows) {
    const key = row.id.toLowerCase();
    result.set(key, {
      itemId: key,
      variants: [],
      addons: [],
      spiceChoices: [...row.spiceChoices].sort((a, b) => a - b),
    });
  }

  if (result.size === 0) {
    return result;
  }

  const ids = [...result.keys()];

  const variantRows = await db
    .select({
      id: menuItemVariants.id,
      menuItemId: menuItemVariants.menuItemId,
      name: menuItemVariants.name,
      priceCents: menuItemVariants.priceCents,
      isDefault: menuItemVariants.isDefault,
    })
    .from(menuItemVariants)
    .where(
      and(
        inArray(menuItemVariants.menuItemId, ids),
        eq(menuItemVariants.isAvailable, true),
      ),
    )
    .orderBy(asc(menuItemVariants.sortOrder), asc(menuItemVariants.name));

  for (const row of variantRows) {
    const entry = result.get(row.menuItemId.toLowerCase());

    if (entry) {
      entry.variants.push({
        id: row.id.toLowerCase(),
        name: row.name,
        priceCents: row.priceCents,
        isDefault: row.isDefault,
      });
    }
  }

  const addonRows = await db
    .select({
      id: menuItemAddons.id,
      menuItemId: menuItemAddons.menuItemId,
      name: menuItemAddons.name,
      priceCents: menuItemAddons.priceCents,
    })
    .from(menuItemAddons)
    .where(
      and(inArray(menuItemAddons.menuItemId, ids), eq(menuItemAddons.isAvailable, true)),
    )
    .orderBy(asc(menuItemAddons.sortOrder), asc(menuItemAddons.name));

  for (const row of addonRows) {
    const entry = result.get(row.menuItemId.toLowerCase());

    if (entry) {
      entry.addons.push({
        id: row.id.toLowerCase(),
        name: row.name,
        priceCents: row.priceCents,
      });
    }
  }

  return result;
}

/**
 * 分 → 元的展示文本。能整除就是整数（种子里所有价格都是整百），否则保留两位。
 * 除法只发生在这里的**展示层**，核算全程仍是整数分。
 */
export function formatYuan(cents: number): string {
  const yuan = cents / 100;

  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

/**
 * 把通过的结果渲染成一段中文账单，作为 `bill_text` 交给模型。
 *
 * **由服务端渲染、模型只负责照抄** —— 这样「漏列一项」「总额和明细对不上」从结构上
 * 就不可能发生：模型没有自己组织的余地。纯函数、不连库。
 */
export function renderBillText(entries: BillEntry[], totalCents: number): string {
  const lines = entries.map(
    (entry) => `${entry.name} ${entry.quantity} 份 ${formatYuan(entry.subtotalCents)} 元`,
  );

  lines.push(`合计：${formatYuan(totalCents)} 元`);

  return lines.join("\n");
}

/**
 * 核算一份推荐单。**纯函数、不连库**，方便直接断言。
 *
 * 检查顺序固定，前一步不过就整单打回、后面不再检查：
 * 重复 id → 菜品存在 → 忌口 → 预算 → 通过。
 * 金额全部是整数分，不用小数、不做除法。
 */
export function evaluateRecommendation(args: RecommendArgs, rows: PricedItem[]): ToolOutcome {
  const { items } = args;

  // 1. 重复 id（不区分大小写，因为 Postgres 里 uuid 大小写算同一个）
  const firstSpelling = new Map<string, string>();
  const duplicateItemIds: string[] = [];

  for (const item of items) {
    const key = item.item_id.toLowerCase();
    const original = firstSpelling.get(key);

    if (original === undefined) {
      firstSpelling.set(key, item.item_id);
      continue;
    }

    if (!duplicateItemIds.includes(original)) {
      duplicateItemIds.push(original);
    }
  }

  if (duplicateItemIds.length > 0) {
    return { kind: "bad_args", details: { duplicate_item_ids: duplicateItemIds } };
  }

  // 2. 菜品存在：不存在 / 已下架 / 别家店 / 不是 uuid 一律算查不到，整单打回
  const byId = new Map<string, PricedItem>();

  for (const row of rows) {
    byId.set(row.id, row);
  }

  const missingItemIds: string[] = [];

  for (const item of items) {
    if (!byId.has(item.item_id.toLowerCase())) {
      missingItemIds.push(item.item_id);
    }
  }

  if (missingItemIds.length > 0) {
    // 只回显模型自己传的 id，不带价格、不带别家店的信息
    return { kind: "not_found", errorCode: "item_not_found", details: { item_ids: missingItemIds } };
  }

  // 3. 忌口：只检查值为 true 的开关
  const constraints = args.constraints ?? {};
  const violations: Array<{ item_id: string; name: string; rules: RuleName[] }> = [];

  for (const item of items) {
    const row = byId.get(item.item_id.toLowerCase());

    // 上一步已确认存在，这里只是让 TS 放心
    if (!row) {
      continue;
    }

    const rules: RuleName[] = [];

    if (constraints.no_spicy === true && row.spicyLevel > 0) {
      rules.push("no_spicy");
    }

    if (constraints.vegetarian === true && !row.tags.includes("vegetarian")) {
      rules.push("vegetarian");
    }

    if (constraints.no_cilantro === true && row.tags.includes("contains_cilantro")) {
      rules.push("no_cilantro");
    }

    if (constraints.no_peanut === true && row.tags.includes("contains_peanut")) {
      rules.push("no_peanut");
    }

    if (rules.length > 0) {
      violations.push({ item_id: row.id, name: row.name, rules });
    }
  }

  if (violations.length > 0) {
    // 不带价格
    return { kind: "rejected_rule", errorCode: "constraint_violation", details: { violations } };
  }

  // 4. 预算：整数分，只乘加，不做除法
  const pricedItems = items.map((item) => {
    const row = byId.get(item.item_id.toLowerCase());

    if (!row) {
      throw new Error("priced item missing");
    }

    return { row, quantity: item.quantity, subtotalCents: row.priceCents * item.quantity };
  });

  const totalCents = pricedItems.reduce((sum, entry) => sum + entry.subtotalCents, 0);

  if (!Number.isSafeInteger(totalCents)) {
    throw new Error("total price overflow");
  }

  const budgetCents = args.budget_cents ?? null;

  // 等于预算算通过
  if (budgetCents !== null && totalCents > budgetCents) {
    return {
      kind: "rejected_rule",
      errorCode: "over_budget",
      details: { total_cents: totalCents, budget_cents: budgetCents },
    };
  }

  // 5. 通过：字段名用 snake_case，日志里 output->>'total_cents' 直接能查
  return {
    kind: "ok",
    data: {
      items: pricedItems.map((entry) => ({
        item_id: entry.row.id,
        name: entry.row.name,
        unit_price_cents: entry.row.priceCents,
        quantity: entry.quantity,
        subtotal_cents: entry.subtotalCents,
      })),
      total_cents: totalCents,
      party_size: args.party_size,
      budget_cents: budgetCents,
      within_budget: budgetCents === null ? null : totalCents <= budgetCents,
      // 渲染好的账单，模型照抄即可（见 renderBillText 的注释）
      bill_text: renderBillText(
        pricedItems.map((entry) => ({
          name: entry.row.name,
          quantity: entry.quantity,
          subtotalCents: entry.subtotalCents,
        })),
        totalCents,
      ),
    },
  };
}

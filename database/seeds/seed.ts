/**
 * C02 / C07 种子数据。
 *
 * 所有主键 uuid 都是写死的常量，配合 onConflictDoNothing() 保证跑多少遍数据都不变。
 *
 * ⚠️ onConflictDoNothing() 的语义是「库里已经有这一行就跳过」——**改种子里的值不会更新已存在的行**。
 * 例如改了某道菜的价格，库里那行还是旧价。要改只能写迁移或手工 update。
 *
 * 运行：在仓库根目录执行 `pnpm db:seed`
 */
import 'dotenv/config';

import { eq, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

import {
  agentCodes,
  agents,
  createDb,
  menuCategories,
  menuItems,
  organizations,
  restaurants,
  tables,
  type Db,
  type MenuTag,
} from '@agent-code/db';

// ---------------------------------------------------------------- 写死的 uuid

const ORGANIZATION_ID = 'a0000000-0000-4000-8000-000000000001';
const RESTAURANT_ID = 'a0000000-0000-4000-8000-000000000002';

/** 10 张桌，每张桌一一对应一个 agent 和一个启用中的码 */
const SEATS = [
  {
    tableId: 'b0000000-0000-4000-8000-000000000001',
    agentId: 'c0000000-0000-4000-8000-000000000001',
    codeRowId: 'd0000000-0000-4000-8000-000000000001',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000002',
    agentId: 'c0000000-0000-4000-8000-000000000002',
    codeRowId: 'd0000000-0000-4000-8000-000000000002',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000003',
    agentId: 'c0000000-0000-4000-8000-000000000003',
    codeRowId: 'd0000000-0000-4000-8000-000000000003',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000004',
    agentId: 'c0000000-0000-4000-8000-000000000004',
    codeRowId: 'd0000000-0000-4000-8000-000000000004',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000005',
    agentId: 'c0000000-0000-4000-8000-000000000005',
    codeRowId: 'd0000000-0000-4000-8000-000000000005',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000006',
    agentId: 'c0000000-0000-4000-8000-000000000006',
    codeRowId: 'd0000000-0000-4000-8000-000000000006',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000007',
    agentId: 'c0000000-0000-4000-8000-000000000007',
    codeRowId: 'd0000000-0000-4000-8000-000000000007',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000008',
    agentId: 'c0000000-0000-4000-8000-000000000008',
    codeRowId: 'd0000000-0000-4000-8000-000000000008',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000009',
    agentId: 'c0000000-0000-4000-8000-000000000009',
    codeRowId: 'd0000000-0000-4000-8000-000000000009',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000010',
    agentId: 'c0000000-0000-4000-8000-000000000010',
    codeRowId: 'd0000000-0000-4000-8000-000000000010',
  },
];

/** 额外一个停用的码，挂在 1 号桌的 agent 上 */
const DISABLED_CODE_ROW_ID = 'd0000000-0000-4000-8000-000000000011';
const DISABLED_CODE_OWNER_AGENT_ID = 'c0000000-0000-4000-8000-000000000001';

/** 门店级 Agent：不绑桌，对外暴露 Agent Card */
const VENUE_AGENT_ID = 'c0000000-0000-4000-8000-000000000099';

// --------------------------------------------------------------------- 菜单

/** 5 个分类的 id。sort_order 用 10、20、30…，中间留空方便以后插新分类 */
const MENU_CATEGORY_IDS = {
  cold: 'e0000000-0000-4000-8000-000000000001', // 凉菜
  hot: 'e0000000-0000-4000-8000-000000000002', // 热菜
  soup: 'e0000000-0000-4000-8000-000000000003', // 汤品
  staple: 'e0000000-0000-4000-8000-000000000004', // 主食
  drink: 'e0000000-0000-4000-8000-000000000005', // 饮品
} as const;

const MENU_CATEGORY_SEEDS = [
  { id: MENU_CATEGORY_IDS.cold, name: '凉菜', sortOrder: 10 },
  { id: MENU_CATEGORY_IDS.hot, name: '热菜', sortOrder: 20 },
  { id: MENU_CATEGORY_IDS.soup, name: '汤品', sortOrder: 30 },
  { id: MENU_CATEGORY_IDS.staple, name: '主食', sortOrder: 40 },
  { id: MENU_CATEGORY_IDS.drink, name: '饮品', sortOrder: 50 },
];

type MenuItemSeed = {
  id: string;
  categoryId: string;
  name: string;
  description: string;
  /** 单位是分，后面注释写元 */
  priceCents: number;
  spicyLevel: number;
  tags: MenuTag[];
  /** 不写就是 true（在售）；false 表示下架 */
  isAvailable?: boolean;
  sortOrder: number;
};

/**
 * 22 道菜。编号从 01 到 22 **严格按下面的顺序**——毛血旺正好是 14，C07 的 curl 会用到。
 * 分类内 sort_order 也用 10、20、30…（按本表顺序）。
 */
const MENU_ITEM_SEEDS: MenuItemSeed[] = [
  // -------------------------------------------------------------- 凉菜
  {
    id: 'f0000000-0000-4000-8000-000000000001',
    categoryId: MENU_CATEGORY_IDS.cold,
    name: '口水鸡',
    description: '红油浸透的嫩鸡块，麻辣鲜香',
    priceCents: 3800, // 38 元
    spicyLevel: 2,
    tags: ['signature', 'contains_peanut'],
    sortOrder: 10,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000002',
    categoryId: MENU_CATEGORY_IDS.cold,
    name: '夫妻肺片',
    description: '牛肉牛杂拌红油，撒香菜花生',
    priceCents: 4200, // 42 元
    spicyLevel: 2,
    tags: ['contains_cilantro', 'contains_peanut'],
    sortOrder: 20,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000003',
    categoryId: MENU_CATEGORY_IDS.cold,
    name: '拍黄瓜',
    description: '刀拍脆黄瓜，蒜香清爽解腻',
    priceCents: 1600, // 16 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 30,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000004',
    categoryId: MENU_CATEGORY_IDS.cold,
    name: '皮蛋豆腐',
    description: '嫩豆腐配皮蛋，淋香油撒香菜',
    priceCents: 1800, // 18 元
    spicyLevel: 0,
    tags: ['contains_cilantro'],
    sortOrder: 40,
  },

  // -------------------------------------------------------------- 热菜
  {
    id: 'f0000000-0000-4000-8000-000000000005',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '水煮鱼',
    description: '整条鲜鱼片在滚油辣汤里',
    priceCents: 8800, // 88 元
    spicyLevel: 3,
    tags: ['signature'],
    sortOrder: 10,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000006',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '麻婆豆腐',
    description: '麻辣烫嫩，一勺盖饭最香',
    priceCents: 2800, // 28 元
    spicyLevel: 2,
    tags: ['signature'],
    sortOrder: 20,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000007',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '宫保鸡丁',
    description: '鸡丁配花生米，糊辣带微甜',
    priceCents: 3600, // 36 元
    spicyLevel: 1,
    tags: ['contains_peanut'],
    sortOrder: 30,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000008',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '回锅肉',
    description: '二刀肉煸出灯盏窝，配蒜苗',
    priceCents: 4200, // 42 元
    spicyLevel: 2,
    tags: [],
    sortOrder: 40,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000009',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '鱼香肉丝',
    description: '酸甜微辣的经典川味小炒',
    priceCents: 3200, // 32 元
    spicyLevel: 1,
    tags: [],
    sortOrder: 50,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000010',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '辣子鸡',
    description: '干辣椒堆里找鸡块的过瘾',
    priceCents: 5800, // 58 元
    spicyLevel: 3,
    tags: [],
    sortOrder: 60,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000011',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '糖醋排骨',
    description: '酸甜挂汁，外酥里嫩',
    priceCents: 4800, // 48 元
    spicyLevel: 0,
    tags: [],
    sortOrder: 70,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000012',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '番茄炒蛋',
    description: '家常味道，酸甜下饭',
    priceCents: 2200, // 22 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 80,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000013',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '清炒时蔬',
    description: '当日时令青菜，少油快炒',
    priceCents: 2000, // 20 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 90,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000014',
    categoryId: MENU_CATEGORY_IDS.hot,
    name: '毛血旺',
    description: '鸭血毛肚黄喉一锅红汤',
    priceCents: 6800, // 68 元
    spicyLevel: 3,
    tags: [],
    isAvailable: false, // 下架
    sortOrder: 100,
  },

  // -------------------------------------------------------------- 汤品
  {
    id: 'f0000000-0000-4000-8000-000000000015',
    categoryId: MENU_CATEGORY_IDS.soup,
    name: '酸辣汤',
    description: '酸辣开胃，勾芡浓稠',
    priceCents: 1800, // 18 元
    spicyLevel: 1,
    tags: ['contains_cilantro'],
    sortOrder: 10,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000016',
    categoryId: MENU_CATEGORY_IDS.soup,
    name: '番茄蛋花汤',
    description: '番茄蛋花，清淡解辣',
    priceCents: 1600, // 16 元
    spicyLevel: 0,
    tags: ['vegetarian', 'contains_cilantro'],
    sortOrder: 20,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000017',
    categoryId: MENU_CATEGORY_IDS.soup,
    name: '老鸭汤',
    description: '慢炖老鸭，汤色清亮',
    priceCents: 5800, // 58 元
    spicyLevel: 0,
    tags: [],
    isAvailable: false, // 下架
    sortOrder: 30,
  },

  // -------------------------------------------------------------- 主食
  {
    id: 'f0000000-0000-4000-8000-000000000018',
    categoryId: MENU_CATEGORY_IDS.staple,
    name: '米饭',
    description: '小碗米饭，粒粒分明',
    priceCents: 300, // 3 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 10,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000019',
    categoryId: MENU_CATEGORY_IDS.staple,
    name: '担担面',
    description: '细面拌芝麻花生酱，微辣',
    priceCents: 1800, // 18 元
    spicyLevel: 2,
    tags: ['contains_peanut'],
    sortOrder: 20,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000020',
    categoryId: MENU_CATEGORY_IDS.staple,
    name: '红糖糍粑',
    description: '外脆内糯，淋红糖汁',
    priceCents: 1800, // 18 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 30,
  },

  // -------------------------------------------------------------- 饮品
  {
    id: 'f0000000-0000-4000-8000-000000000021',
    categoryId: MENU_CATEGORY_IDS.drink,
    name: '酸梅汤',
    description: '冰镇乌梅熬煮，酸甜解辣',
    priceCents: 1200, // 12 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 10,
  },
  {
    id: 'f0000000-0000-4000-8000-000000000022',
    categoryId: MENU_CATEGORY_IDS.drink,
    name: '王老吉',
    description: '罐装凉茶，去火降辣',
    priceCents: 800, // 8 元
    spicyLevel: 0,
    tags: ['vegetarian'],
    sortOrder: 20,
  },
];

// ------------------------------------------------------------------- 种子逻辑

const RESTAURANT_NAME = '川味小馆';

function buildRows() {
  return {
    organizationRows: [
      {
        id: ORGANIZATION_ID,
        name: 'Agent Code 演示集团',
      },
    ],
    restaurantRows: [
      {
        id: RESTAURANT_ID,
        organizationId: ORGANIZATION_ID,
        name: RESTAURANT_NAME,
        address: '上海市徐汇区示例路 88 号',
        openingHours: { 'mon-sun': '11:00-22:00' },
        isOpen: true,
      },
    ],
    menuCategoryRows: MENU_CATEGORY_SEEDS.map((category) => ({
      id: category.id,
      restaurantId: RESTAURANT_ID,
      name: category.name,
      sortOrder: category.sortOrder,
    })),
    menuItemRows: MENU_ITEM_SEEDS.map((item) => ({
      id: item.id,
      restaurantId: RESTAURANT_ID,
      categoryId: item.categoryId,
      name: item.name,
      description: item.description,
      priceCents: item.priceCents,
      spicyLevel: item.spicyLevel,
      tags: [...item.tags],
      isAvailable: item.isAvailable ?? true,
      sortOrder: item.sortOrder,
    })),
    tableRows: SEATS.map((seat, index) => ({
      id: seat.tableId,
      restaurantId: RESTAURANT_ID,
      label: String(index + 1),
    })),
    agentRows: [
      ...SEATS.map((seat, index) => ({
        id: seat.agentId,
        restaurantId: RESTAURANT_ID,
        tableId: seat.tableId,
        name: `${RESTAURANT_NAME} · ${index + 1} 号桌助手`,
        kind: 'table' as const,
        status: 'active' as const,
      })),
      {
        id: VENUE_AGENT_ID,
        restaurantId: RESTAURANT_ID,
        tableId: null,
        name: `${RESTAURANT_NAME} Agent`,
        kind: 'venue' as const,
        businessType: 'restaurant' as const,
        status: 'active' as const,
      },
    ],
    codeRows: [
      ...SEATS.map((seat, index) => ({
        id: seat.codeRowId,
        codeId: `AC-T${String(index + 1).padStart(5, '0')}`,
        agentId: seat.agentId,
        status: 'active' as const,
      })),
      {
        id: DISABLED_CODE_ROW_ID,
        codeId: 'AC-DISABLED',
        agentId: DISABLED_CODE_OWNER_AGENT_ID,
        status: 'disabled' as const,
      },
    ],
  };
}

async function countRows(db: Db, table: PgTable): Promise<number> {
  const [row] = await db.select({ value: sql<number>`count(*)::int` }).from(table);
  return row?.value ?? 0;
}

async function countActiveCodes(db: Db): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(agentCodes)
    .where(eq(agentCodes.status, 'active'));
  return row?.value ?? 0;
}

async function countAvailableMenuItems(db: Db): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(menuItems)
    .where(eq(menuItems.isAvailable, true));
  return row?.value ?? 0;
}

async function seed(db: Db): Promise<void> {
  const rows = buildRows();

  await db.insert(organizations).values(rows.organizationRows).onConflictDoNothing();
  await db.insert(restaurants).values(rows.restaurantRows).onConflictDoNothing();
  await db.insert(menuCategories).values(rows.menuCategoryRows).onConflictDoNothing();
  await db.insert(menuItems).values(rows.menuItemRows).onConflictDoNothing();
  await db.insert(tables).values(rows.tableRows).onConflictDoNothing();
  await db.insert(agents).values(rows.agentRows).onConflictDoNothing();
  await db.insert(agentCodes).values(rows.codeRows).onConflictDoNothing();

  const counts = {
    organizations: await countRows(db, organizations),
    restaurants: await countRows(db, restaurants),
    tables: await countRows(db, tables),
    agents: await countRows(db, agents),
    agent_codes: await countRows(db, agentCodes),
    menu_categories: await countRows(db, menuCategories),
    menu_items: await countRows(db, menuItems),
  };
  const activeCodes = await countActiveCodes(db);
  const availableMenuItems = await countAvailableMenuItems(db);

  console.log('--- 种子数据写入完成 ---');
  console.log(`organizations : ${counts.organizations}`);
  console.log(`restaurants   : ${counts.restaurants}`);
  console.log(`tables        : ${counts.tables}`);
  console.log(`agents        : ${counts.agents}`);
  console.log(`agent_codes   : ${counts.agent_codes}（active ${activeCodes}）`);
  console.log(`menu_categories : ${counts.menu_categories}`);
  console.log(`menu_items : ${counts.menu_items}（在售 ${availableMenuItems}）`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error('缺少 DATABASE_URL：请先在仓库根目录执行 `cp .env.example .env`');
  }

  const db = createDb(databaseUrl);

  try {
    await seed(db);
  } finally {
    // 关闭连接，避免进程挂住
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error('[seed] 执行失败：', error);
  process.exitCode = 1;
});

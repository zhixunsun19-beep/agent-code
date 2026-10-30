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

import { and, eq, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

import {
  agentCodes,
  agentStatusEnum,
  agents,
  cinemas,
  createDb,
  DEFAULT_MALL_WALKING_CONFIG,
  genericMerchants,
  malls,
  organizations,
  restaurants,
  tables,
  type Db,
} from '@agent-code/db';

import {
  BEICHENG_ADDRESS,
  BEICHENG_OPENING_HOURS,
  BEICHENG_SHOPS,
  beichengAgentId,
  beichengFaq,
  beichengGenericId,
  beichengMobileEntries,
} from './beicheng-merchants';
import {
  HUAXIN_OPENING_HOURS,
  HUAXIN_SHOPS,
  huaxinAddress,
  huaxinAgentId,
  huaxinGenericId,
} from './huaxin-merchants';

// ---------------------------------------------------------------- 写死的 uuid

const ORGANIZATION_ID = 'a0000000-0000-4000-8000-000000000001';
const RESTAURANT_ID = 'a0000000-0000-4000-8000-000000000002';
const RESTAURANT_NAME = '川味小馆';
/** C24a：川味小馆的演示电话（示例号码，打不通） */
const SEED_RESTAURANT_PHONE = '028-8888-0000';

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

// ---------------------------------------------------------------- 商场（C20a · 演示用）

const MALL_ID = 'a2000000-0000-4000-8000-000000000001';
/** C37a：启用商场真名（侦察员清单：龙湖·北城天街 / 观音桥） */
const MALL_NAME = '龙湖·北城天街';
const MALL_AGENT_ID = 'c2000000-0000-4000-8000-000000000099';
/** C37b：华新演示店从启用商场撤到归档，避免混进发现 */
const ARCHIVE_MALL_ID = 'a2000000-0000-4000-8000-00000000ae01';
const ARCHIVE_MALL_AGENT_ID = 'c2000000-0000-4000-8000-00000000ae01';
const PLACEHOLDER_GENERIC_ID = 'a4000000-0000-4000-8000-000000000003';
const PLACEHOLDER_AGENT_ID = 'c4000000-0000-4000-8000-000000000003';

// ---------------------------------------------------------------- 通用薄模板店家（C27b）
const CLOTHING_GENERIC_ID = 'a4000000-0000-4000-8000-000000000001';
const CLOTHING_AGENT_ID = 'c4000000-0000-4000-8000-000000000001';
const JEWELRY_GENERIC_ID = 'a4000000-0000-4000-8000-000000000002';
const JEWELRY_AGENT_ID = 'c4000000-0000-4000-8000-000000000002';

/** 第二家餐厅「示例日料」 */
const SUSHI_RESTAURANT_ID = 'a0000000-0000-4000-8000-000000000003';
const SUSHI_VENUE_AGENT_ID = 'c0000000-0000-4000-8000-000000000098';
const SUSHI_SEATS = [
  {
    tableId: 'b3000000-0000-4000-8000-000000000001',
    agentId: 'c3000000-0000-4000-8000-000000000001',
    codeRowId: 'd3000000-0000-4000-8000-000000000001',
  },
  {
    tableId: 'b3000000-0000-4000-8000-000000000002',
    agentId: 'c3000000-0000-4000-8000-000000000002',
    codeRowId: 'd3000000-0000-4000-8000-000000000002',
  },
  {
    tableId: 'b3000000-0000-4000-8000-000000000003',
    agentId: 'c3000000-0000-4000-8000-000000000003',
    codeRowId: 'd3000000-0000-4000-8000-000000000003',
  },
  {
    tableId: 'b3000000-0000-4000-8000-000000000004',
    agentId: 'c3000000-0000-4000-8000-000000000004',
    codeRowId: 'd3000000-0000-4000-8000-000000000004',
  },
];

const SUSHI_RESTAURANT_NAME = '示例日料';

// ---------------------------------------------------------------- 影院（C18b · 演示用）

const CINEMA_ID = 'a1000000-0000-4000-8000-000000000001';
const CINEMA_AGENT_ID = 'c1000000-0000-4000-8000-000000000099';

function buildRows() {
  return {
    organizationRows: [
      {
        id: ORGANIZATION_ID,
        name: 'Agent Code 演示集团',
      },
    ],
    mallRows: [
      {
        id: MALL_ID,
        name: MALL_NAME,
        address: '重庆市两江新区北城天街 6、8 号',
        openingHours: { 'mon-sun': '10:00-22:00' },
        description: '龙湖·北城天街导览台（观音桥）：可查店、楼层与步行时间，不替商家下单、不编外链。',
        isEnabled: true,
        walkingConfig: { ...DEFAULT_MALL_WALKING_CONFIG },
      },
      {
        id: ARCHIVE_MALL_ID,
        name: '归档商场（演示）',
        address: '已从启用商场撤下（华新演示店归档）',
        openingHours: { 'mon-sun': '10:00-22:00' },
        description: '不对外发现。Phase 22 华新演示店挂在这里，等真实清单导入后再清。',
        isEnabled: false,
        walkingConfig: { ...DEFAULT_MALL_WALKING_CONFIG },
      },
    ],
    restaurantRows: [
      {
        id: RESTAURANT_ID,
        organizationId: ORGANIZATION_ID,
        name: RESTAURANT_NAME,
        address: '上海市徐汇区示例路 88 号',
        description: '川味小馆（演示用）：麻辣鲜香，适合朋友聚餐与约会。',
        openingHours: { 'mon-sun': '11:00-22:00' },
        isOpen: true,
        // C24a：演示电话（示例号码，不是真电话）
        phone: SEED_RESTAURANT_PHONE,
      },
      {
        id: SUSHI_RESTAURANT_ID,
        organizationId: ORGANIZATION_ID,
        name: SUSHI_RESTAURANT_NAME,
        address: '上海市徐汇区演示大道 1 号 L5（演示用）',
        description: '示例日料（演示用）：安静舒适，适合慢品寿司。',
        openingHours: { 'mon-sun': '11:00-21:30' },
        isOpen: true,
      },
    ],
    tableRows: [
      ...SEATS.map((seat, index) => ({
        id: seat.tableId,
        restaurantId: RESTAURANT_ID,
        label: String(index + 1),
      })),
      ...SUSHI_SEATS.map((seat, index) => ({
        id: seat.tableId,
        restaurantId: SUSHI_RESTAURANT_ID,
        label: String(index + 1),
      })),
    ],
    agentRows: [
      ...SEATS.map((seat, index) => ({
        id: seat.agentId,
        restaurantId: RESTAURANT_ID,
        cinemaId: null,
        mallId: null,
        tableId: seat.tableId,
        name: `${RESTAURANT_NAME} · ${index + 1} 号桌助手`,
        kind: 'table' as const,
        status: 'active' as const,
      })),
      {
        id: VENUE_AGENT_ID,
        restaurantId: RESTAURANT_ID,
        cinemaId: null,
        mallId: MALL_ID,
        tableId: null,
        name: `${RESTAURANT_NAME} Agent`,
        kind: 'venue' as const,
        businessType: 'restaurant' as const,
        category: '餐厅',
        status: 'active' as const,
        floor: 3,
        unitNumber: 'L3-08',
        tags: ['川菜', '辣', '适合约会'],
        discoverableInMall: true,
      },
      ...SUSHI_SEATS.map((seat, index) => ({
        id: seat.agentId,
        restaurantId: SUSHI_RESTAURANT_ID,
        cinemaId: null,
        mallId: null,
        tableId: seat.tableId,
        name: `${SUSHI_RESTAURANT_NAME} · ${index + 1} 号桌助手`,
        kind: 'table' as const,
        status: 'active' as const,
      })),
      {
        id: SUSHI_VENUE_AGENT_ID,
        restaurantId: SUSHI_RESTAURANT_ID,
        cinemaId: null,
        mallId: MALL_ID,
        tableId: null,
        name: `${SUSHI_RESTAURANT_NAME} Agent`,
        kind: 'venue' as const,
        businessType: 'restaurant' as const,
        category: '餐厅',
        status: 'active' as const,
        floor: 5,
        unitNumber: 'L5-12',
        tags: ['日料', '安静'],
        discoverableInMall: true,
      },
      {
        id: MALL_AGENT_ID,
        restaurantId: null,
        cinemaId: null,
        mallId: MALL_ID,
        tableId: null,
        name: MALL_NAME,
        kind: 'venue' as const,
        businessType: 'mall' as const,
        category: '商场',
        status: 'active' as const,
        floor: null,
        unitNumber: null,
        tags: [],
        discoverableInMall: true,
      },
      {
        id: CLOTHING_AGENT_ID,
        restaurantId: null,
        cinemaId: null,
        genericMerchantId: CLOTHING_GENERIC_ID,
        mallId: MALL_ID,
        tableId: null,
        name: '演示·示例服装 Agent',
        kind: 'venue' as const,
        businessType: 'generic' as const,
        category: '其他',
        status: 'active' as const,
        floor: 2,
        unitNumber: 'L2-05',
        tags: ['服装', '安静', '裙子'],
        discoverableInMall: true,
      },
      {
        id: JEWELRY_AGENT_ID,
        restaurantId: null,
        cinemaId: null,
        genericMerchantId: JEWELRY_GENERIC_ID,
        mallId: MALL_ID,
        tableId: null,
        name: '演示·示例首饰 Agent',
        kind: 'venue' as const,
        businessType: 'generic' as const,
        category: '其他',
        status: 'active' as const,
        floor: 1,
        unitNumber: 'L1-18',
        tags: ['首饰', '礼物'],
        discoverableInMall: true,
      },
      {
        id: ARCHIVE_MALL_AGENT_ID,
        restaurantId: null,
        cinemaId: null,
        mallId: ARCHIVE_MALL_ID,
        tableId: null,
        name: '归档商场（演示）',
        kind: 'venue' as const,
        businessType: 'mall' as const,
        category: '商场',
        status: agentStatusEnum.enumValues[1],
        floor: null,
        unitNumber: null,
        tags: [],
        discoverableInMall: false,
      },
      {
        id: PLACEHOLDER_AGENT_ID,
        restaurantId: null,
        cinemaId: null,
        genericMerchantId: PLACEHOLDER_GENERIC_ID,
        mallId: ARCHIVE_MALL_ID,
        tableId: null,
        name: '试点占位店 Agent',
        kind: 'venue' as const,
        businessType: 'generic' as const,
        category: '其他',
        status: 'active' as const,
        floor: 1,
        unitNumber: null,
        tags: ['其他'],
        discoverableInMall: false,
      },
    ],
    genericMerchantRows: [
      {
        id: CLOTHING_GENERIC_ID,
        organizationId: ORGANIZATION_ID,
        name: '演示·示例服装',
        address: '上海市徐汇区演示大道 1 号 L2-05（演示用）',
        description: '演示服装店：薄模板名片 + 演示链接，非真实下单，无菜单无收银。',
        externalUrl: 'https://example.com/demo/clothing',
        mobileEntries: [
          {
            platform: 'app' as const,
            label: '演示链接，非真实下单',
            search_hint: '演示·示例服装',
            url: 'https://example.com/demo/clothing',
            verified: true,
          },
        ],
        faq: [
          { q: '这是真店吗', a: '这是演示店。链接是演示链接，非真实下单。' },
          { q: '怎么去买', a: '演示链接，非真实下单。请到真店用已核验入口或去微信/美团搜。' },
        ],
        openingHours: { 'mon-sun': '10:00-22:00' },
        isOpen: true,
        category: '服装',
        isPublished: true,
        reviewStatus: 'published' as const,
        publishedAt: new Date('2026-10-01T00:00:00Z'),
      },
      {
        id: JEWELRY_GENERIC_ID,
        organizationId: ORGANIZATION_ID,
        name: '演示·示例首饰',
        address: '上海市徐汇区演示大道 1 号 L1-18（演示用）',
        description: '演示·首饰样例：薄模板名片 + 演示链接，非真实下单。',
        externalUrl: 'https://example.com/demo/jewelry',
        mobileEntries: [
          {
            platform: 'app' as const,
            label: '演示链接，非真实下单',
            search_hint: '演示·示例首饰',
            url: 'https://example.com/demo/jewelry',
            verified: true,
          },
        ],
        faq: [
          { q: '这是真店吗', a: '这是演示·首饰样例。链接是演示链接，非真实下单。' },
          { q: '怎么去买', a: '演示链接，非真实下单。' },
        ],
        openingHours: { 'mon-sun': '10:00-21:00' },
        isOpen: true,
        category: '首饰',
        isPublished: true,
        reviewStatus: 'published' as const,
        publishedAt: new Date('2026-10-01T00:00:00Z'),
      },
      {
        id: PLACEHOLDER_GENERIC_ID,
        organizationId: ORGANIZATION_ID,
        name: '试点占位店',
        address: '已从启用商场撤下（清单已到，占位停用）',
        description: '清单已到，占位店不再对外发现。',
        externalUrl: null,
        mobileEntries: [],
        openingHours: { 'mon-sun': '10:00-22:00' },
        isOpen: true,
        category: '其他',
        isPublished: false,
        reviewStatus: 'draft' as const,
        publishedAt: null,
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
      ...SUSHI_SEATS.map((seat, index) => ({
        id: seat.codeRowId,
        codeId: `AC-S${String(index + 1).padStart(5, '0')}`,
        agentId: seat.agentId,
        status: 'active' as const,
      })),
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

function buildCinemaRows() {
  const cinemaName = '示例影城（演示用）';
  return {
    cinemaRows: [
      {
        id: CINEMA_ID,
        organizationId: ORGANIZATION_ID,
        name: cinemaName,
        address: '上海市徐汇区演示大道 18 号（演示用，非真实影院）',
        description: '示例影城（演示用）：商场可发现的影院店铺，不卖票、不锁座。',
        openingHours: { 'mon-sun': '10:00-23:00' },
        isOpen: true,
      },
    ],
    cinemaAgentRows: [
      {
        id: CINEMA_AGENT_ID,
        restaurantId: null,
        cinemaId: CINEMA_ID,
        mallId: MALL_ID,
        tableId: null,
        name: `${cinemaName} Agent`,
        kind: 'venue' as const,
        businessType: 'cinema' as const,
        category: '影院',
        status: 'active' as const,
        floor: 6,
        unitNumber: 'L6-01',
        tags: ['电影', '娱乐'],
        discoverableInMall: true,
      },
    ],
  };
}

function buildBeichengRows() {
  const publishedAt = new Date('2026-10-30T00:00:00Z');
  return BEICHENG_SHOPS.map((shop) => ({
    generic: {
      id: beichengGenericId(shop.n),
      organizationId: ORGANIZATION_ID,
      name: shop.name,
      address: BEICHENG_ADDRESS,
      description: shop.description,
      externalUrl: shop.verifiedUrl ?? (null as string | null),
      mobileEntries: beichengMobileEntries(shop),
      openingHours: BEICHENG_OPENING_HOURS,
      isOpen: true,
      faq: beichengFaq(shop),
      category: shop.category,
      isPublished: true,
      reviewStatus: 'published' as const,
      publishedAt,
    },
    agent: {
      id: beichengAgentId(shop.n),
      restaurantId: null,
      cinemaId: null,
      genericMerchantId: beichengGenericId(shop.n),
      mallId: MALL_ID,
      tableId: null,
      name: `${shop.name} Agent`,
      kind: 'venue' as const,
      businessType: 'generic' as const,
      category: '其他' as const,
      status: 'active' as const,
      floor: shop.floor,
      unitNumber: shop.unitNumber,
      tags: shop.tags,
      discoverableInMall: true,
    },
  }));
}

function buildHuaxinRows() {
  const publishedAt = new Date('2026-10-23T00:00:00Z');
  return HUAXIN_SHOPS.map((shop) => ({
    generic: {
      id: huaxinGenericId(shop.n),
      organizationId: ORGANIZATION_ID,
      name: shop.name,
      address: huaxinAddress(shop.floor),
      description: shop.description,
      externalUrl: null as string | null,
      mobileEntries: shop.mobileEntries,
      openingHours: HUAXIN_OPENING_HOURS,
      isOpen: true,
      faq: shop.faq,
      category: shop.category,
      isPublished: false,
      publishedAt: null,
    },
    agent: {
      id: huaxinAgentId(shop.n),
      restaurantId: null,
      cinemaId: null,
      genericMerchantId: huaxinGenericId(shop.n),
      mallId: ARCHIVE_MALL_ID,
      tableId: null,
      name: shop.name,
      kind: 'venue' as const,
      businessType: 'generic' as const,
      category: '其他',
      status: 'active' as const,
      floor: shop.floor,
      unitNumber: shop.unitNumber,
      tags: shop.tags,
      discoverableInMall: false,
    },
  }));
}

async function seed(db: Db): Promise<void> {
  const rows = buildRows();
  const cinema = buildCinemaRows();

  await db.insert(organizations).values(rows.organizationRows).onConflictDoNothing();
  await db.insert(malls).values(rows.mallRows).onConflictDoNothing();
  await db.insert(genericMerchants).values(rows.genericMerchantRows).onConflictDoNothing();
  const huaxin = buildHuaxinRows();
  for (const row of huaxin) {
    await db.insert(genericMerchants).values(row.generic).onConflictDoNothing();
  }
  const beicheng = buildBeichengRows();
  for (const row of beicheng) {
    await db.insert(genericMerchants).values(row.generic).onConflictDoNothing();
  }
  await db.insert(restaurants).values(rows.restaurantRows).onConflictDoNothing();
  await db.insert(cinemas).values(cinema.cinemaRows).onConflictDoNothing();
  for (const row of cinema.cinemaRows) {
    await db
      .update(cinemas)
      .set({
        description: row.description,
        address: row.address,
        openingHours: row.openingHours,
        isOpen: row.isOpen,
        name: row.name,
      })
      .where(eq(cinemas.id, row.id));
  }
  for (const row of rows.restaurantRows) {
    await db
      .update(restaurants)
      .set({ description: row.description })
      .where(eq(restaurants.id, row.id));
  }
  for (const row of rows.genericMerchantRows) {
    await db
      .update(genericMerchants)
      .set({
        name: row.name,
        address: row.address,
        description: row.description,
        externalUrl: row.externalUrl,
        mobileEntries: "mobileEntries" in row && Array.isArray(row.mobileEntries) ? row.mobileEntries : [],
        openingHours: row.openingHours,
        isOpen: row.isOpen,
        category: row.category,
        isPublished: row.isPublished,
        reviewStatus: row.reviewStatus,
        publishedAt: row.publishedAt,
        ...("faq" in row && Array.isArray(row.faq) ? { faq: row.faq } : {}),
      })
      .where(eq(genericMerchants.id, row.id));
  }
  for (const row of huaxin) {
    await db
      .update(genericMerchants)
      .set({
        name: row.generic.name,
        address: row.generic.address,
        description: row.generic.description,
        externalUrl: row.generic.externalUrl,
        mobileEntries: row.generic.mobileEntries,
        openingHours: row.generic.openingHours,
        isOpen: row.generic.isOpen,
        faq: row.generic.faq,
        category: row.generic.category,
        isPublished: row.generic.isPublished,
        reviewStatus: row.generic.isPublished ? 'published' : 'draft',
        publishedAt: row.generic.publishedAt,
      })
      .where(eq(genericMerchants.id, row.generic.id));
  }
  for (const row of beicheng) {
    await db
      .update(genericMerchants)
      .set({
        name: row.generic.name,
        address: row.generic.address,
        description: row.generic.description,
        externalUrl: row.generic.externalUrl,
        mobileEntries: row.generic.mobileEntries,
        openingHours: row.generic.openingHours,
        isOpen: row.generic.isOpen,
        faq: row.generic.faq,
        category: row.generic.category,
        isPublished: row.generic.isPublished,
        reviewStatus: row.generic.reviewStatus,
        publishedAt: row.generic.publishedAt,
      })
      .where(eq(genericMerchants.id, row.generic.id));
  }
  for (const row of rows.mallRows) {
    await db
      .update(malls)
      .set({
        description: row.description,
        walkingConfig: row.walkingConfig,
        isEnabled: row.isEnabled,
        openingHours: row.openingHours,
        address: row.address,
        name: row.name,
      })
      .where(eq(malls.id, row.id));
  }
  // C24a：已有的川味小馆补上演示电话（只补还没填电话的那行，别覆盖商家改过的）
  await db
    .update(restaurants)
    .set({ phone: SEED_RESTAURANT_PHONE })
    .where(and(eq(restaurants.id, RESTAURANT_ID), sql`${restaurants.phone} IS NULL`));
  await db.insert(tables).values(rows.tableRows).onConflictDoNothing();
  await db.insert(agents).values(rows.agentRows).onConflictDoNothing();
  await db.insert(agents).values(cinema.cinemaAgentRows).onConflictDoNothing();
  for (const row of huaxin) {
    await db.insert(agents).values(row.agent).onConflictDoNothing();
  }
  for (const row of beicheng) {
    await db.insert(agents).values(row.agent).onConflictDoNothing();
  }
  // C20a / C35d：已有门店 Agent 补上名称与商场挂载字段（onConflictDoNothing 不会改旧行）
  for (const row of [
    ...rows.agentRows,
    ...cinema.cinemaAgentRows,
    ...huaxin.map((item) => item.agent),
    ...beicheng.map((item) => item.agent),
  ]) {
    if (row.kind !== 'venue') {
      continue;
    }
    await db
      .update(agents)
      .set({
        name: row.name,
        mallId: row.mallId ?? null,
        floor: row.floor ?? null,
        unitNumber: row.unitNumber ?? null,
        tags: row.tags ?? [],
        discoverableInMall: row.discoverableInMall ?? true,
        status: row.status,
      })
      .where(eq(agents.id, row.id));
  }
  await db.insert(agentCodes).values(rows.codeRows).onConflictDoNothing();

  const counts = {
    organizations: await countRows(db, organizations),
    malls: await countRows(db, malls),
    generic_merchants: await countRows(db, genericMerchants),
    restaurants: await countRows(db, restaurants),
    cinemas: await countRows(db, cinemas),
    tables: await countRows(db, tables),
    agents: await countRows(db, agents),
    agent_codes: await countRows(db, agentCodes),
  };
  const activeCodes = await countActiveCodes(db);

  console.log('--- 种子数据写入完成 ---');
  console.log(`organizations : ${counts.organizations}`);
  console.log(`malls         : ${counts.malls}`);
  console.log(`generic_merchants : ${counts.generic_merchants}`);
  console.log(`restaurants   : ${counts.restaurants}`);
  console.log(`cinemas       : ${counts.cinemas}`);
  console.log(`tables        : ${counts.tables}`);
  console.log(`agents        : ${counts.agents}`);
  console.log(`agent_codes   : ${counts.agent_codes}（active ${activeCodes}）`);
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

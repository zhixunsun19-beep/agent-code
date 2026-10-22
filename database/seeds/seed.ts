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
  agents,
  cinemas,
  createDb,
  DEFAULT_MALL_WALKING_CONFIG,
  films,
  genericMerchants,
  halls,
  malls,
  organizations,
  restaurants,
  showtimes,
  tables,
  ticketOrders,
  type Db,
} from '@agent-code/db';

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
const MALL_NAME = '示例商场（演示用）';
const MALL_AGENT_ID = 'c2000000-0000-4000-8000-000000000099';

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
const HALL_IDS = {
  one: 'b1000000-0000-4000-8000-000000000001',
  two: 'b1000000-0000-4000-8000-000000000002',
} as const;
const FILM_IDS = {
  nebula: 'f1000000-0000-4000-8000-000000000001',
  dumpling: 'f1000000-0000-4000-8000-000000000002',
  lantern: 'f1000000-0000-4000-8000-000000000003',
} as const;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function beijingYmd(now = new Date()): string {
  const shifted = new Date(now.getTime() + BEIJING_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 北京日历日 + HH:mm → UTC Date */
function beijingWallToUtc(ymd: string, hm: string): Date {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const [hh, mm] = hm.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - BEIJING_OFFSET_MS);
}

function addBeijingDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** 固定 uuid：dayOffset(0-2) · hall(1-2) · slot(0-3)；只用十六进制字符 */
function showtimeId(dayOffset: number, hallIndex: number, slotIndex: number): string {
  const n = dayOffset * 100 + hallIndex * 10 + slotIndex;
  return `51000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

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
        address: '上海市徐汇区演示大道 1 号（演示用，非真实商场）',
        openingHours: { 'mon-sun': '10:00-22:00' },
        description: '示例商场导览台（演示用）：可查店、楼层与步行时间，不替商家下单。',
        isEnabled: true,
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
        name: `${MALL_NAME} Agent`,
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
        name: '示例服装 Agent',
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
        name: '示例首饰 Agent',
        kind: 'venue' as const,
        businessType: 'generic' as const,
        category: '其他',
        status: 'active' as const,
        floor: 1,
        unitNumber: 'L1-18',
        tags: ['首饰', '礼物'],
        discoverableInMall: true,
      },
    ],
    genericMerchantRows: [
      {
        id: CLOTHING_GENERIC_ID,
        organizationId: ORGANIZATION_ID,
        name: '示例服装',
        address: '上海市徐汇区演示大道 1 号 L2-05（演示用）',
        description: '安静一点的服装店（演示用）：薄模板名片 + 外链，无菜单无收银。',
        externalUrl: 'https://mp.weixin.qq.com/demo-clothing',
        openingHours: { 'mon-sun': '10:00-22:00' },
        isOpen: true,
        category: '服装',
        isPublished: true,
        publishedAt: new Date('2026-10-01T00:00:00Z'),
      },
      {
        id: JEWELRY_GENERIC_ID,
        organizationId: ORGANIZATION_ID,
        name: '示例首饰',
        address: '上海市徐汇区演示大道 1 号 L1-18（演示用）',
        description: '精致首饰小店（演示用）：薄模板名片 + 外链，真实交易走外链。',
        externalUrl: 'https://mp.weixin.qq.com/demo-jewelry',
        openingHours: { 'mon-sun': '10:00-21:00' },
        isOpen: true,
        category: '首饰',
        isPublished: true,
        publishedAt: new Date('2026-10-01T00:00:00Z'),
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

function buildCinemaRows(now = new Date()) {
  const cinemaName = '示例影城（演示用）';
  const today = beijingYmd(now);
  const filmList = [
    {
      id: FILM_IDS.nebula,
      title: '星云饼干奇遇记',
      durationMinutes: 108,
      genreTags: ['科幻', '冒险'],
      synopsis: '一盒会说话的饼干带领小队穿越星云——纯属虚构演示片。',
      ratingNote: '演示分级：适合全家（虚构）',
      isShowing: true,
    },
    {
      id: FILM_IDS.dumpling,
      title: '午夜饺子列车',
      durationMinutes: 96,
      genreTags: ['喜剧', '奇幻'],
      synopsis: '一辆只在午夜开的饺子列车，站点全是虚构地名。',
      ratingNote: '演示分级：建议陪伴观看（虚构）',
      isShowing: true,
    },
    {
      id: FILM_IDS.lantern,
      title: '灯笼程序员与无声键盘',
      durationMinutes: 120,
      genreTags: ['悬疑', '剧情'],
      synopsis: '程序员在灯笼巷追查无声键盘的来源——片名与情节均为虚构。',
      ratingNote: '演示分级：12+（虚构）',
      isShowing: true,
    },
  ];

  const hallList = [
    {
      id: HALL_IDS.one,
      cinemaId: CINEMA_ID,
      name: '1 号厅',
      rowCount: 8,
      seatsPerRow: 10,
      blockedSeats: ['A5', 'A6'],
      /** 支持 2D / 3D / IMAX */
      supportedFormats: ['2D', '3D', 'IMAX'],
      /** D 排情侣座两对；无障碍 E1、E2 */
      couplePairs: [
        ['D5', 'D6'],
        ['D7', 'D8'],
      ],
      accessibleSeats: ['E1', 'E2'],
    },
    {
      id: HALL_IDS.two,
      cinemaId: CINEMA_ID,
      name: '2 号厅',
      rowCount: 6,
      seatsPerRow: 8,
      blockedSeats: ['C4'],
      /** 仅 2D / 3D，不支持 IMAX */
      supportedFormats: ['2D', '3D'],
      couplePairs: [['B3', 'B4']],
      accessibleSeats: ['A1', 'A2'],
    },
  ];

  // 每天每厅若干场（含晚上），三部影片轮换。
  // 从「30 天前」起 44 天：往前盖住固定冻结测试日（cinema-skills / c19a / c19c 都写死查
  // 2026-10-07，滑动窗口太窄会让这些老测试随日期推移集体查不到场次而变红），
  // 往后仍覆盖今晚与近几天的演示，避免跨日 CI 空场次。
  const slotTimes = ['10:30', '14:00', '19:00', '21:30'];
  const SHOWTIME_DAY_COUNT = 44;
  const SHOWTIME_DAY_OFFSET_BEFORE = -30;
  const startYmd = addBeijingDays(today, SHOWTIME_DAY_OFFSET_BEFORE);
  const showtimeRows: Array<{
    id: string;
    filmId: string;
    hallId: string;
    startsAt: Date;
    priceCents: number;
    isOnSale: boolean;
    language: 'mandarin' | 'original';
    format: '2D' | '3D' | 'IMAX';
  }> = [];

  for (let dayOffset = 0; dayOffset < SHOWTIME_DAY_COUNT; dayOffset++) {
    const ymd = addBeijingDays(startYmd, dayOffset);
    for (let hallIndex = 0; hallIndex < hallList.length; hallIndex++) {
      const hall = hallList[hallIndex]!;
      for (let slotIndex = 0; slotIndex < slotTimes.length; slotIndex++) {
        const film = filmList[(dayOffset + hallIndex + slotIndex) % filmList.length]!;
        // 1 号厅偶场 IMAX 国语；2 号厅以 2D/3D 原声/国语轮换
        const language: 'mandarin' | 'original' =
          slotIndex % 2 === 0 ? 'mandarin' : 'original';
        let format: '2D' | '3D' | 'IMAX' = slotIndex === 0 ? '3D' : '2D';
        if (hallIndex === 0 && slotIndex === 2) {
          format = 'IMAX';
        }
        showtimeRows.push({
          id: showtimeId(dayOffset, hallIndex + 1, slotIndex),
          filmId: film.id,
          hallId: hall.id,
          startsAt: beijingWallToUtc(ymd, slotTimes[slotIndex]!),
          priceCents: hallIndex === 0 ? 4500 : 3800,
          isOnSale: true,
          language,
          format,
        });
      }
    }
  }

  return {
    cinemaRows: [
      {
        id: CINEMA_ID,
        organizationId: ORGANIZATION_ID,
        name: cinemaName,
        address: '上海市徐汇区演示大道 18 号（演示用，非真实影院）',
        description: '示例影城（演示用）：虚构片单与场次，仅供导览演示。',
        openingHours: { 'mon-sun': '10:00-23:00' },
        isOpen: true,
        trailerMinutes: 15,
        cleanupMinutes: 15,
        pricingConfig: {
          early_bird_before_hour: 12,
          early_bird_adjust_cents: -500,
          golden_start_hour: 18,
          golden_end_hour: 22,
          golden_adjust_cents: 1000,
          ticket_types: {
            adult: { mode: 'base' },
            student: { mode: 'discount_percent', value: 80 },
            child: { mode: 'fixed', value: 2500 },
          },
        },
        stopSaleMinutesBefore: 15,
        refundMinutesBefore: 30,
      },
    ],
    filmRows: filmList,
    hallRows: hallList,
    showtimeRows,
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

async function seed(db: Db): Promise<void> {
  const rows = buildRows();
  const cinema = buildCinemaRows();

  await db.insert(organizations).values(rows.organizationRows).onConflictDoNothing();
  await db.insert(malls).values(rows.mallRows).onConflictDoNothing();
  await db.insert(genericMerchants).values(rows.genericMerchantRows).onConflictDoNothing();
  await db.insert(restaurants).values(rows.restaurantRows).onConflictDoNothing();
  await db.insert(cinemas).values(cinema.cinemaRows).onConflictDoNothing();
  await db.insert(films).values(cinema.filmRows).onConflictDoNothing();
  await db.insert(halls).values(cinema.hallRows).onConflictDoNothing();
  // 演示种子：场次按「昨天起 4 天」重算，先清再插，避免 dayOffset 映射漂移后 onConflict 留旧日期
  await db.delete(ticketOrders);
  await db.delete(showtimes);
  await db.insert(showtimes).values(cinema.showtimeRows).onConflictDoNothing();
  // C19a：已有行补上配置 / 规格 / 版本（onConflictDoNothing 不会改旧行）
  for (const row of cinema.cinemaRows) {
    await db
      .update(cinemas)
      .set({
        description: row.description,
        trailerMinutes: row.trailerMinutes,
        cleanupMinutes: row.cleanupMinutes,
        pricingConfig: row.pricingConfig,
        stopSaleMinutesBefore: row.stopSaleMinutesBefore,
        refundMinutesBefore: row.refundMinutesBefore,
      })
      .where(eq(cinemas.id, row.id));
  }
  for (const row of cinema.hallRows) {
    await db
      .update(halls)
      .set({
        supportedFormats: row.supportedFormats,
        couplePairs: row.couplePairs,
        accessibleSeats: row.accessibleSeats,
      })
      .where(eq(halls.id, row.id));
  }
  for (const row of cinema.showtimeRows) {
    await db
      .update(showtimes)
      .set({ language: row.language, format: row.format })
      .where(eq(showtimes.id, row.id));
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
        openingHours: row.openingHours,
        isOpen: row.isOpen,
        category: row.category,
        isPublished: row.isPublished,
        publishedAt: row.publishedAt,
      })
      .where(eq(genericMerchants.id, row.id));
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
  // C20a：已有门店 Agent 补上商场挂载字段（onConflictDoNothing 不会改旧行）
  for (const row of [...rows.agentRows, ...cinema.cinemaAgentRows]) {
    if (row.kind !== 'venue') {
      continue;
    }
    await db
      .update(agents)
      .set({
        mallId: row.mallId ?? null,
        floor: row.floor ?? null,
        unitNumber: row.unitNumber ?? null,
        tags: row.tags ?? [],
        discoverableInMall: row.discoverableInMall ?? true,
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
    films: await countRows(db, films),
    halls: await countRows(db, halls),
    showtimes: await countRows(db, showtimes),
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
  console.log(`films         : ${counts.films}`);
  console.log(`halls         : ${counts.halls}`);
  console.log(`showtimes     : ${counts.showtimes}`);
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

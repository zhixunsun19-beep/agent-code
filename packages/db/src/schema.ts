import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * 每张表统一的审计字段。
 * created_at / updated_at 均为 timestamptz，默认 now()；updated_at 在写入更新时自动刷新。
 */
const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const agentStatusEnum = pgEnum('agent_status', ['active', 'disabled']);
export const codeStatusEnum = pgEnum('code_status', ['active', 'disabled']);
/** 桌位 Agent（扫码）或门店 Agent（对外 Card / 能力接口） */
export const agentKindEnum = pgEnum('agent_kind', ['table', 'venue']);
/**
 * 门店 Agent 的商家类型（与 kind 正交：kind=venue 才有值）。
 * restaurant = 餐厅；cinema = 影院；mall = 商场导览；generic = 薄模板店家（服装/首饰等）。桌位 Agent 为 null。
 */
export const businessTypeEnum = pgEnum('business_type', ['restaurant', 'cinema', 'mall', 'generic']);

/** 商场内步行时间规则（不接地图） */
export type MallWalkingConfig = {
  /** 同层两家店默认分钟数 */
  same_floor_minutes: number;
  /** 每跨一层额外分钟数 */
  per_floor_minutes: number;
};

export const DEFAULT_MALL_WALKING_CONFIG: MallWalkingConfig = {
  same_floor_minutes: 3,
  per_floor_minutes: 2,
};
export const messageRoleEnum = pgEnum('message_role', ['user', 'assistant']);
export const toolCallStatusEnum = pgEnum('tool_call_status', [
  'ok',
  'rejected_not_allowed',
  'rejected_bad_args',
  'rejected_limit',
  'not_found',
  'error',
  // C10 加：规则不通过（忌口、超预算）。新值只能加在数组最后 —— 加在中间会生成 BEFORE '...'
  'rejected_rule',
]);
export const orderStatusEnum = pgEnum('order_status', [
  'draft',
  'confirmed',
  // C12 加：顾客让助手取消的草稿。新值只能加在数组最后
  'cancelled',
  // C12e 加：已提交给厨房。新值只能加在数组最后
  'submitted',
  // C15b 加：厨房进度。新值只能加在数组最后
  'preparing',
  'ready',
  'served',
]);

/** 呼叫服务员请求类型（C15a）；本卡只有 call_staff */
export const staffRequestTypeEnum = pgEnum('staff_request_type', ['call_staff']);

/** 呼叫请求状态：open 待处理 / closed 已处理 */
export const staffRequestStatusEnum = pgEnum('staff_request_status', ['open', 'closed']);

/** 组织（商家主体） */
export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  ...timestamps,
});

/** 餐厅门店，归属一个组织 */
export const restaurants = pgTable('restaurants', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' }),
  name: text('name').notNull(),
  address: text('address').notNull(),
  /** 一句简介（商场发现用；演示文案） */
  description: text('description').notNull().default(''),
  openingHours: jsonb('opening_hours').$type<Record<string, string>>(),
  isOpen: boolean('is_open').notNull().default(true),
  /** C24a：店铺电话（顾客页做成 tel: 链接） */
  phone: text('phone'),
  /** C24a/C24b：店铺头图（浏览器压缩后的 data URL，≤ 400000 字符） */
  coverImage: text('cover_image'),
  /** C24d：税率（万分之一，600 = 6%），只在店铺一处配置 */
  taxRateBp: integer('tax_rate_bp').notNull().default(0),
  /** C24d：服务费率（万分之一） */
  serviceFeeBp: integer('service_fee_bp').notNull().default(0),
  ...timestamps,
}, (table) => [
  check('restaurants_cover_image_length_check', sql`${table.coverImage} IS NULL OR length(${table.coverImage}) <= 400000`),
  check('restaurants_tax_rate_bp_check', sql`${table.taxRateBp} between 0 and 3000`),
  check('restaurants_service_fee_bp_check', sql`${table.serviceFeeBp} between 0 and 3000`),
]);

/** 桌位，(restaurant_id, label) 联合唯一 */
export const tables = pgTable(
  'tables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    label: text('label').notNull(),
    ...timestamps,
  },
  (table) => [unique('tables_restaurant_id_label_key').on(table.restaurantId, table.label)],
);

/**
 * 影院门店（演示用），字段与 restaurants 店铺信息同构，方便 Phase 6 统一展示。
 * C19a：映前广告 / 清场时长；后续 C19c/d 的定价与停售也会挂在本表配置上。
 */
export const cinemas = pgTable(
  'cinemas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    address: text('address').notNull(),
    /** 一句简介（商场发现用；演示文案） */
    description: text('description').notNull().default(''),
    openingHours: jsonb('opening_hours').$type<Record<string, string>>(),
    isOpen: boolean('is_open').notNull().default(true),
    /** 映前广告时长（分钟）；散场 = 开场 + 广告 + 片长 */
    trailerMinutes: integer('trailer_minutes').notNull().default(15),
    /** 清场时长（分钟）；排片冲突判断用「散场 + 清场」 */
    cleanupMinutes: integer('cleanup_minutes').notNull().default(15),
    /**
     * 定价规则（C19c）：早场/黄金场加价、票种折扣或固定价。
     * 形状见 apps/api/src/cinema-pricing.ts 的 CinemaPricingConfig。
     */
    pricingConfig: jsonb('pricing_config').$type<Record<string, unknown>>().notNull().default({}),
    /** 开场前多少分钟停售（C19d），默认 15 */
    stopSaleMinutesBefore: integer('stop_sale_minutes_before').notNull().default(15),
    /** 开场前多少分钟内可退/改（C19f），默认 30 */
    refundMinutesBefore: integer('refund_minutes_before').notNull().default(30),
    /** C25a：影院头图（data URL）；为空时页面用纯 CSS 底色垫底 */
    coverImage: text('cover_image'),
    ...timestamps,
  },
  (table) => [
    check('cinemas_trailer_minutes_check', sql`${table.trailerMinutes} >= 0`),
    check('cinemas_cleanup_minutes_check', sql`${table.cleanupMinutes} >= 0`),
    check('cinemas_stop_sale_minutes_before_check', sql`${table.stopSaleMinutesBefore} >= 0`),
    check('cinemas_refund_minutes_before_check', sql`${table.refundMinutesBefore} >= 0`),
    check(
      'cinemas_cover_image_length_check',
      sql`${table.coverImage} IS NULL OR length(${table.coverImage}) <= 400000`,
    ),
  ],
);

/** 影片（虚构片名，演示用） */
export const films = pgTable('films', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  /** 片长（分钟） */
  durationMinutes: integer('duration_minutes').notNull(),
  /** 类型标签，如 ['科幻','喜剧'] */
  genreTags: text('genre_tags')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  synopsis: text('synopsis').notNull().default(''),
  /** 分级说明（文字） */
  ratingNote: text('rating_note').notNull().default(''),
  /** 是否上映中 */
  isShowing: boolean('is_showing').notNull().default(true),
  /** C25a：影片海报（data URL）；为空时页面用片名首字色块垫底 */
  posterImage: text('poster_image'),
  ...timestamps,
},
(table) => [
  check('films_duration_minutes_check', sql`${table.durationMinutes} > 0`),
  check(
    'films_poster_image_length_check',
    sql`${table.posterImage} IS NULL OR length(${table.posterImage}) <= 400000`,
  ),
]);

/** 影厅规格：2D / 3D / IMAX（C19a） */
export type HallFormat = '2D' | '3D' | 'IMAX';
/** 场次语言：国语 / 原声（C19a） */
export type ShowtimeLanguage = 'mandarin' | 'original';

/** 影厅：矩形座位 + 不可售座位列表（如过道）+ 支持规格 */
export const halls = pgTable(
  'halls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cinemaId: uuid('cinema_id')
      .notNull()
      .references(() => cinemas.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    rowCount: integer('row_count').notNull(),
    seatsPerRow: integer('seats_per_row').notNull(),
    /** 不可售座位，如 ["A5","A6"]（行字母 + 列号） */
    blockedSeats: text('blocked_seats')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 本厅支持的放映规格，如 ['2D','3D','IMAX'] */
    supportedFormats: text('supported_formats')
      .array()
      .notNull()
      .default(sql`'{"2D","3D"}'::text[]`),
    /**
     * 情侣座成对列表，如 [["D5","D6"],["D7","D8"]]（C19d）。
     * 必须整对锁座。
     */
    couplePairs: jsonb('couple_pairs')
      .$type<string[][]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** 无障碍座位标签（C19d） */
    accessibleSeats: text('accessible_seats')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...timestamps,
  },
  (table) => [
    unique('halls_cinema_id_name_key').on(table.cinemaId, table.name),
    check('halls_row_count_check', sql`${table.rowCount} > 0`),
    check('halls_seats_per_row_check', sql`${table.seatsPerRow} > 0`),
  ],
);

/** 场次 */
export const showtimes = pgTable(
  'showtimes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    filmId: uuid('film_id')
      .notNull()
      .references(() => films.id, { onDelete: 'restrict' }),
    hallId: uuid('hall_id')
      .notNull()
      .references(() => halls.id, { onDelete: 'restrict' }),
    /** 开场时间（timestamptz；业务按 UTC+8 解释） */
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** 票价（整数分） */
    priceCents: integer('price_cents').notNull(),
    isOnSale: boolean('is_on_sale').notNull().default(true),
    /** 语言：mandarin 国语 / original 原声 */
    language: text('language').notNull().default('mandarin'),
    /** 规格：2D / 3D / IMAX */
    format: text('format').notNull().default('2D'),
    ...timestamps,
  },
  (table) => [
    index('showtimes_starts_at_idx').on(table.startsAt),
    index('showtimes_film_id_idx').on(table.filmId),
    check('showtimes_price_cents_check', sql`${table.priceCents} >= 0`),
    check(
      'showtimes_language_check',
      sql`${table.language} in ('mandarin', 'original')`,
    ),
    check(
      'showtimes_format_check',
      sql`${table.format} in ('2D', '3D', 'IMAX')`,
    ),
  ],
);

/**
 * 商场（导览台实体，演示用）。
 * 只存商场自身信息与步行规则；商家营业状态从 restaurants/cinemas 实时读，不存副本。
 */
export const malls = pgTable('malls', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  address: text('address').notNull(),
  openingHours: jsonb('opening_hours').$type<Record<string, string>>(),
  description: text('description').notNull().default(''),
  isEnabled: boolean('is_enabled').notNull().default(true),
  /** 步行时间规则：同层 N 分钟，每跨一层 +M 分钟 */
  walkingConfig: jsonb('walking_config')
    .$type<MallWalkingConfig>()
    .notNull()
    .default(sql`'{"same_floor_minutes":3,"per_floor_minutes":2}'::jsonb`),
  ...timestamps,
});

/** C36a：手机入口。url 可空，只有白名单链接才填。 */
export type MobileEntryPlatform = 'wechat_mp' | 'meituan' | 'taobao' | 'douyin' | 'app';

export type MobileEntry = {
  platform: MobileEntryPlatform;
  label: string;
  search_hint: string;
  url?: string;
  /** C37e：仅运营可标已核验；未核验的 url 不能变成可点链接 */
  verified?: boolean;
};

/** 通用薄模板店家（服装/首饰等）：名片 + 手机入口，无菜单无收银（C27b / C36a） */
export const genericMerchants = pgTable('generic_merchants', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' }),
  name: text('name').notNull(),
  address: text('address').notNull().default(''),
  description: text('description').notNull().default(''),
  /** 外链（旧字段）。新数据以 mobile_entries 为准；读的时候没有新字段才回退到这里 */
  externalUrl: text('external_url'),
  /** C36a：手机入口 [{platform,label,search_hint,url?}] */
  mobileEntries: jsonb('mobile_entries').$type<MobileEntry[]>().notNull().default([]),
  openingHours: jsonb('opening_hours').$type<Record<string, string>>(),
  isOpen: boolean('is_open').notNull().default(true),
  /** C33a：常见问答 [{q,a}]；条数/字数上限见 apps/api/src/shop-onboard-rules.ts（应用层校验） */
  faq: jsonb('faq').$type<Array<{ q: string; a: string }>>().notNull().default([]),
  /** C33a：店铺类别（固定六类）；与 agents.category（头像类别）分开，互不影响 */
  category: text('category').notNull().default('其他'),
  /** C33a：店主看得懂的「上架/下架」开关；未上架的店对商场与外部一律按不存在处理 */
  isPublished: boolean('is_published').notNull().default(false),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  /** C37c：店主口令哈希（明文只在生成/重置时返回一次） */
  shopTokenHash: text('shop_token_hash'),
  /** C37d：draft → pending → published / rejected */
  reviewStatus: text('review_status').notNull().default('draft'),
  rejectionReason: text('rejection_reason'),
  ...timestamps,
}, (table) => [
  check(
    'generic_merchants_category_check',
    sql`${table.category} IN ('服装', '首饰', '茶饮', '美妆', '数码', '其他')`,
  ),
  check(
    'generic_merchants_review_status_check',
    sql`${table.reviewStatus} IN ('draft', 'pending', 'published', 'rejected')`,
  ),
]);

/** Agent 身份，可挂在某张桌上（table_id 可空；门店 Agent 不绑桌） */

export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: uuid('restaurant_id').references(() => restaurants.id, {
      onDelete: 'restrict',
    }),
    cinemaId: uuid('cinema_id').references(() => cinemas.id, { onDelete: 'restrict' }),
    /** 通用薄模板店家；仅 business_type=generic 时有值 */
    genericMerchantId: uuid('generic_merchant_id').references(() => genericMerchants.id, {
      onDelete: 'restrict',
    }),
    /** 所属商场：商场 Agent 必填；餐厅/影院/generic 门店 Agent 可选；桌位 Agent 为空 */
    mallId: uuid('mall_id').references(() => malls.id, { onDelete: 'restrict' }),
    tableId: uuid('table_id').references(() => tables.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    status: agentStatusEnum('status').notNull().default('active'),
    /** table = 桌位扫码；venue = 门店对外（Agent Card） */
    kind: agentKindEnum('kind').notNull().default('table'),
    /**
     * 商家类型：仅 venue 有值（restaurant / cinema / mall / generic）。
     * 与 kind 分列，不要混用。桌位 Agent 为 null。
     */
    businessType: businessTypeEnum('business_type'),
    /** 楼层（挂到商场的门店 Agent；桌位 Agent 为空） */
    floor: integer('floor'),
    /** 铺位号 */
    unitNumber: text('unit_number'),
    /** 发现标签，如「川菜」「适合约会」 */
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * 是否在商场可被发现（默认 true）。
     * 关掉后商场 Card / 搜索不出现，但商家自己的 Card 与能力仍可用。
     */
    discoverableInMall: boolean('discoverable_in_mall').notNull().default(true),
    /** C26a：头像品类（餐厅/影院/商场/其他），决定无 Logo 时的底色 */
    category: text('category').notNull().default('其他'),
    /** C26a：头像图标名（固定四选一），可空＝跟品类走 */
    avatarIcon: text('avatar_icon'),
    /** C26a：Logo（data URL，≤ 400000 字符），可空；有 Logo 时优先 */
    avatarUrl: text('avatar_url'),
    ...timestamps,
  },
  (table) => [
    check('agents_category_check', sql`${table.category} IN ('餐厅', '影院', '商场', '其他')`),
    check(
      'agents_avatar_icon_check',
      sql`${table.avatarIcon} IS NULL OR ${table.avatarIcon} IN ('餐厅', '影院', '商场', '其他')`,
    ),
    check(
      'agents_avatar_url_length_check',
      sql`${table.avatarUrl} IS NULL OR length(${table.avatarUrl}) <= 400000`,
    ),
    check(
      'agents_kind_table_id_check',
      sql`(${table.kind} = 'table' AND ${table.tableId} IS NOT NULL) OR (${table.kind} = 'venue' AND ${table.tableId} IS NULL)`,
    ),
    check(
      'agents_business_type_check',
      // mall 用 ::text：与迁移一致，避免 ADD VALUE 同事务未提交时不能写 enum 字面量
      sql`(
        (${table.kind} = 'table' AND ${table.businessType} IS NULL AND ${table.cinemaId} IS NULL AND ${table.restaurantId} IS NOT NULL AND ${table.mallId} IS NULL AND ${table.genericMerchantId} IS NULL)
        OR (${table.kind} = 'venue' AND ${table.businessType} = 'restaurant' AND ${table.restaurantId} IS NOT NULL AND ${table.cinemaId} IS NULL AND ${table.genericMerchantId} IS NULL)
        OR (${table.kind} = 'venue' AND ${table.businessType} = 'cinema' AND ${table.cinemaId} IS NOT NULL AND ${table.restaurantId} IS NULL AND ${table.genericMerchantId} IS NULL)
        OR (${table.kind} = 'venue' AND ${table.businessType}::text = 'mall' AND ${table.mallId} IS NOT NULL AND ${table.restaurantId} IS NULL AND ${table.cinemaId} IS NULL AND ${table.genericMerchantId} IS NULL)
        OR (${table.kind} = 'venue' AND ${table.businessType}::text = 'generic' AND ${table.genericMerchantId} IS NOT NULL AND ${table.restaurantId} IS NULL AND ${table.cinemaId} IS NULL)
      )`,
    ),
  ],
);

/** Agent Code：现实世界入口码，code_id 全局唯一 */
export const agentCodes = pgTable('agent_codes', {
  id: uuid('id').primaryKey().defaultRandom(),
  codeId: text('code_id').notNull().unique(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'restrict' }),
  status: codeStatusEnum('status').notNull().default('active'),
  ...timestamps,
});

/**
 * 一次扫码建立的会话。
 *
 * 只记 created_at，不记 updated_at —— 会话是一条追加事件，没有"更新"语义。
 */
export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'restrict' }),
  restaurantId: uuid('restaurant_id')
    .notNull()
    .references(() => restaurants.id, { onDelete: 'restrict' }),
  tableId: uuid('table_id').references(() => tables.id, { onDelete: 'restrict' }),
  /** 存 agent_codes 那一行的 uuid，不是 "AC-XXXXXX" 这段文字 */
  agentCodeId: uuid('agent_code_id')
    .notNull()
    .references(() => agentCodes.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 会话里的一条消息。
 *
 * 和 sessions 一样**只记 created_at，不记 updated_at** —— 消息是追加记录，
 * 写进去就不会再改，加 updated_at 只会误导。
 */
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'restrict' }),
    role: messageRoleEnum('role').notNull(),
    content: text('content').notNull(),
    /** 助手回答记模型名（fake / mimo-v2.6-flash…）；顾客消息为空 */
    model: text('model'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // 查「某个会话最近 N 条」走这个索引
  (table) => [index('messages_session_id_created_at_idx').on(table.sessionId, table.createdAt)],
);

/**
 * 模型每一次申请调用工具都记一行（成功的、被拒的都记）。
 *
 * 和 sessions / messages 一样**只记 created_at，不记 updated_at** ——
 * 这是审计日志，写进去就不会再改。
 *
 * 不记模型的原始回答、系统提示、请求头；餐厅 / 助手可以从 session_id 查出来，不重复存。
 */
export const toolCalls = pgTable(
  'tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'restrict' }),
    toolName: text('tool_name').notNull(),
    /** 模型给的原始参数（能解析成 JSON 就存解析结果），不是可信数据 */
    arguments: jsonb('arguments').$type<unknown>().notNull(),
    status: toolCallStatusEnum('status').notNull(),
    errorCode: text('error_code'),
    /** 真正执行了才有（毫秒） */
    durationMs: integer('duration_ms'),
    /**
     * 交回模型的内容：成功是工具结果，打回是 `{ error, 原因 }`。
     * 永远等于 `JSON.parse(content)` —— 日志里看到的就是模型当时看到的，核对算价最直接。
     * 不含 key、不含模型原话。C10 之前的行是 NULL。
     */
    output: jsonb('output').$type<unknown>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tool_calls_session_id_created_at_idx').on(table.sessionId, table.createdAt),
  ],
);

/** 菜品标签的全部取值。数据库存英文 key，给顾客看的中文由前端/Agent 自己翻 */
export const MENU_TAGS = [
  'signature', // 招牌
  'vegetarian', // 素食
  'contains_cilantro', // 含香菜
  'contains_peanut', // 含花生
] as const;

export type MenuTag = (typeof MENU_TAGS)[number];

/** 菜单分类，(restaurant_id, name) 联合唯一 */
export const menuCategories = pgTable(
  'menu_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    /** 数字小的排前面 */
    sortOrder: integer('sort_order').notNull().default(0),
    /** C24b：分类发布开关（false = 顾客和 AI 都看不到、不能下单） */
    isPublished: boolean('is_published').notNull().default(true),
    /** C24b：供应时间（北京时间，'HH:MM:SS'）；两个都 null = 全天供应；支持跨午夜 */
    availableFrom: time('available_from'),
    availableTo: time('available_to'),
    ...timestamps,
  },
  (table) => [
    unique('menu_categories_restaurant_id_name_key').on(table.restaurantId, table.name),
    check(
      'menu_categories_available_pair_check',
      sql`(${table.availableFrom} IS NULL) = (${table.availableTo} IS NULL)`,
    ),
  ],
);

/** 菜品，(restaurant_id, name) 联合唯一 */
export const menuItems = pgTable(
  'menu_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // 每道菜直接记餐厅，后面校验「这道菜是不是这家店的」只查这一张表就够
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => menuCategories.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** 单位是分（38 元存 3800）。整数，后面服务端算总价不会有浮点误差 */
    priceCents: integer('price_cents').notNull(),
    /** 能比大小的辣度：0 不辣、1 微辣、2 中辣、3 特辣 */
    spicyLevel: integer('spicy_level').notNull().default(0),
    /**
     * C23a：本菜**可选**辣度，取值为 0–3 的子集（空数组 = 这道菜不能选辣度）。
     * 商家在后台勾哪些可选；顾客点单时只能在这几个值里挑。
     */
    spiceChoices: integer('spice_choices')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    /** 只放 MENU_TAGS 里的英文 key，不在库里用枚举（以后加标签不用改表） */
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`)
      .$type<MenuTag[]>(),
    /** false 就是下架 */
    isAvailable: boolean('is_available').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    /** C24a/C24b：菜品图（浏览器压缩后的 jpeg/webp data URL，≤ 400000 字符） */
    image: text('image'),
    /** C24b：图片主色 #rrggbb（图片没加载出来时垫底） */
    imageColor: text('image_color'),
    /** C24b：发布开关（false = 顾客和 AI 都看不到、不能下单） */
    isPublished: boolean('is_published').notNull().default(true),
    ...timestamps,
  },
  (table) => [
    check('menu_items_image_length_check', sql`${table.image} IS NULL OR length(${table.image}) <= 400000`),
    check('menu_items_image_color_check', sql`${table.imageColor} IS NULL OR ${table.imageColor} ~ '^#[0-9a-f]{6}$'`),
    unique('menu_items_restaurant_id_name_key').on(table.restaurantId, table.name),
    check('menu_items_price_cents_check', sql`${table.priceCents} >= 0`),
    check('menu_items_spicy_level_check', sql`${table.spicyLevel} between 0 and 3`),
    check('menu_items_spice_choices_check', sql`${table.spiceChoices} <@ ARRAY[0,1,2,3]`),
  ],
);

/**
 * C23a：菜品规格（如 标准份 / 大份），每个规格一个**绝对价格**。
 *
 * 其中最多一个是默认规格（部分唯一索引保证）；`menu_items.price_cents` 永远等于默认规格价，
 * 所以推荐、外部配一桌继续按 `price_cents` 算不受影响。
 * 规格**永不物理删除**（订单行外键引用），商家「删掉」= `is_available = false`。
 */
export const menuItemVariants = pgTable(
  'menu_item_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    priceCents: integer('price_cents').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    isAvailable: boolean('is_available').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    unique('menu_item_variants_menu_item_id_name_key').on(table.menuItemId, table.name),
    uniqueIndex('menu_item_variants_default_uidx')
      .on(table.menuItemId)
      .where(sql`${table.isDefault} = true`),
    check('menu_item_variants_price_cents_check', sql`${table.priceCents} >= 0`),
  ],
);

/**
 * C23a：菜品加料（如 加豆腐 +5 元）。每样加料一行最多选一次，没有 is_default。
 * 同样是「永不物理删除」，商家「删掉」= `is_available = false`。
 */
export const menuItemAddons = pgTable(
  'menu_item_addons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    priceCents: integer('price_cents').notNull(),
    isAvailable: boolean('is_available').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    unique('menu_item_addons_menu_item_id_name_key').on(table.menuItemId, table.name),
    check('menu_item_addons_price_cents_check', sql`${table.priceCents} >= 0`),
  ],
);

/**
 * C23b：某道菜**某一天**的售卖情况（估清 / 沽清）。
 *
 * - 主键 `(menu_item_id, business_date)`，`business_date` 是**北京日期** —— 第二天自然换行，不用定时任务。
 * - `quota` 为 null 表示不限份数；`sold` 是当天已卖出的份数。
 * - `sold_out` 是商家手动标「今日售罄」。
 * - CHECK 兜底防超卖：`sold <= quota`（quota 不为空时）。扣份数走条件更新，不靠这条 CHECK 判错。
 */
export const menuItemDailyStock = pgTable(
  'menu_item_daily_stock',
  {
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    businessDate: date('business_date').notNull(),
    /** null = 不限份数 */
    quota: integer('quota'),
    sold: integer('sold').notNull().default(0),
    soldOut: boolean('sold_out').notNull().default(false),
    ...timestamps,
  },
  (table) => [
    primaryKey({
      name: 'menu_item_daily_stock_pkey',
      columns: [table.menuItemId, table.businessDate],
    }),
    check('menu_item_daily_stock_sold_check', sql`${table.sold} >= 0`),
    check('menu_item_daily_stock_quota_check', sql`${table.quota} is null or ${table.quota} >= 0`),
    check(
      'menu_item_daily_stock_sold_le_quota_check',
      sql`${table.quota} is null or ${table.sold} <= ${table.quota}`,
    ),
  ],
);

/**
 * 订单。模型只能建 status=draft 的草稿；顾客点确认后服务端再核一次价，才改成 confirmed。
 *
 * 一个会话同时最多一张草稿（部分唯一索引）；同时最多一张未提交的 confirmed（由 apps/api 建草稿/确认时锁会话行保证）。
 * submitted / cancelled 不占位：同一会话允许多张已提交给厨房的单（例如饮料另开新单）。
 * 顾客让助手取消的草稿记为 cancelled（并记 cancelled_at），不再算草稿，之后可以新建草稿。
 * confirmed：顾客已确认，厨房不可见；confirmed_at 起 180 秒内允许对话改/取消。
 * submitted：已提交给厨房，不可再改/取消（手动提交或窗外懒提升）。
 */
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'restrict' }),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    tableId: uuid('table_id').references(() => tables.id, { onDelete: 'restrict' }),
    status: orderStatusEnum('status').notNull().default('draft'),
    partySize: integer('party_size').notNull(),
    /** 服务端按菜单核算的总价（分），不信模型也不信请求体 */
    totalCents: integer('total_cents').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    /**
     * C23b：确认下单时写入当天**北京日期**，这一单占的份数记在那一天。
     * 取消 / 改单退份数时按它退回同一天。没占份数（不限量的菜）时为 null。
     */
    stockDate: date('stock_date'),
    /** C24c：店员点「接单」的时间；为空 = 待店员确认 */
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    /** C24c：谁取消的（customer / staff） */
    cancelledBy: text('cancelled_by'),
    /** C24c/C24d：店员取消原因（≤ 100 字） */
    staffCancelReason: text('staff_cancel_reason'),
    /** C24d：菜品小计（分）；老单回填 = total_cents */
    itemsSubtotalCents: integer('items_subtotal_cents'),
    /** C24d：税（分），确认下单那一刻冻结 */
    taxCents: integer('tax_cents').notNull().default(0),
    /** C24d：服务费（分），确认下单那一刻冻结 */
    serviceFeeCents: integer('service_fee_cents').notNull().default(0),
    /** C24d：下单那一刻冻结的税率 / 服务费率（万分之一） */
    taxRateBp: integer('tax_rate_bp').notNull().default(0),
    serviceFeeBp: integer('service_fee_bp').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('orders_session_id_draft_uidx')
      .on(table.sessionId)
      .where(sql`${table.status} = 'draft'`),
    index('orders_session_id_created_at_idx').on(table.sessionId, table.createdAt),
    check('orders_party_size_check', sql`${table.partySize} between 1 and 20`),
    check('orders_total_cents_check', sql`${table.totalCents} >= 0`),
    check(
      'orders_cancelled_by_check',
      sql`${table.cancelledBy} IS NULL OR ${table.cancelledBy} in ('customer', 'staff')`,
    ),
    check(
      'orders_staff_cancel_reason_length_check',
      sql`${table.staffCancelReason} IS NULL OR char_length(${table.staffCancelReason}) <= 100`,
    ),
    check(
      'orders_pricing_nonneg_check',
      sql`(${table.itemsSubtotalCents} IS NULL OR ${table.itemsSubtotalCents} >= 0) AND ${table.taxCents} >= 0 AND ${table.serviceFeeCents} >= 0 AND ${table.taxRateBp} >= 0 AND ${table.serviceFeeBp} >= 0`,
    ),
  ],
);

/** C23a：订单行里的加料快照（下单那一刻的名字和价格，之后商家改价不影响已下的单） */
export type OrderAddonSnapshot = { id: string; name: string; price_cents: number };

/** C23c：后厨行级进度（一道菜 = 订单里的一行） */
export const ORDER_ITEM_KITCHEN_STATUSES = ['queued', 'cooking', 'done'] as const;
export type OrderItemKitchenStatus = (typeof ORDER_ITEM_KITCHEN_STATUSES)[number];

/** 订单里的一行。单价、小计都是下单/确认时服务端按菜单写进去的快照 */
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    quantity: integer('quantity').notNull(),
    /** C23a：= 规格价（这道菜没有规格就是菜品价）+ 所选加料价之和 */
    unitPriceCents: integer('unit_price_cents').notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    note: text('note'),
    /** C23a：这一行选的规格（快照 + 外键；规格永不物理删除） */
    variantId: uuid('variant_id').references(() => menuItemVariants.id, { onDelete: 'restrict' }),
    variantName: text('variant_name'),
    /** C23a：这一行选的辣度 0–3；没选就是 null */
    spiceLevel: integer('spice_level'),
    /** C23a：加料快照 [{id,name,price_cents}] */
    addons: jsonb('addons')
      .notNull()
      .default(sql`'[]'::jsonb`)
      .$type<OrderAddonSnapshot[]>(),
    /**
     * C23a：行唯一键。
     * 没有任何选项 = 小写 `menu_item_id`（与老数据一致）；
     * 有选项 = `menu_item_id|v:<variant_id或->|s:<辣度或->|a:<排序后的加料 id 用逗号连>`。
     * 备注不算进 line_key。
     */
    lineKey: text('line_key').notNull(),
    /** C23c：这道菜的后厨进度 queued → cooking → done（只有已交厨房的订单才有意义） */
    kitchenStatus: text('kitchen_status').notNull().default('queued'),
    kitchenUpdatedAt: timestamp('kitchen_updated_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    unique('order_items_order_id_line_key_key').on(table.orderId, table.lineKey),
    index('order_items_order_id_sort_order_idx').on(table.orderId, table.sortOrder),
    index('order_items_order_id_kitchen_status_idx').on(table.orderId, table.kitchenStatus),
    check('order_items_quantity_check', sql`${table.quantity} between 1 and 10`),
    check('order_items_unit_price_cents_check', sql`${table.unitPriceCents} >= 0`),
    check('order_items_subtotal_cents_check', sql`${table.subtotalCents} >= 0`),
    check('order_items_spice_level_check', sql`${table.spiceLevel} between 0 and 3`),
    check(
      'order_items_kitchen_status_check',
      sql`${table.kitchenStatus} in ('queued', 'cooking', 'done')`,
    ),
  ],
);

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
export type Restaurant = typeof restaurants.$inferSelect;
export type NewRestaurant = typeof restaurants.$inferInsert;
export type Cinema = typeof cinemas.$inferSelect;
export type NewCinema = typeof cinemas.$inferInsert;
export type Film = typeof films.$inferSelect;
export type NewFilm = typeof films.$inferInsert;
export type Hall = typeof halls.$inferSelect;
export type NewHall = typeof halls.$inferInsert;
export type Showtime = typeof showtimes.$inferSelect;
export type NewShowtime = typeof showtimes.$inferInsert;
export type Table = typeof tables.$inferSelect;
export type NewTable = typeof tables.$inferInsert;
export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
export type AgentCode = typeof agentCodes.$inferSelect;
export type NewAgentCode = typeof agentCodes.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type MenuCategory = typeof menuCategories.$inferSelect;
export type NewMenuCategory = typeof menuCategories.$inferInsert;
export type MenuItem = typeof menuItems.$inferSelect;
export type NewMenuItem = typeof menuItems.$inferInsert;
export type MenuItemVariant = typeof menuItemVariants.$inferSelect;
export type NewMenuItemVariant = typeof menuItemVariants.$inferInsert;
export type MenuItemAddon = typeof menuItemAddons.$inferSelect;
export type NewMenuItemAddon = typeof menuItemAddons.$inferInsert;
export type MenuItemDailyStock = typeof menuItemDailyStock.$inferSelect;
export type NewMenuItemDailyStock = typeof menuItemDailyStock.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
// 叫 Row 后缀，避免和 agent-core 的 ToolCall 重名
export type ToolCallRow = typeof toolCalls.$inferSelect;
export type NewToolCallRow = typeof toolCalls.$inferInsert;
/**
 * 呼叫服务员请求（C15a）。
 *
 * 桌号 / 餐厅只记会话当时的值；列表展示桌号标签时再 join tables。
 * 一会话同时最多一条 open（由服务端逻辑保证，不做部分唯一索引以免改类型时难迁）。
 */
export const staffRequests = pgTable(
  'staff_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'restrict' }),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    tableId: uuid('table_id').references(() => tables.id, { onDelete: 'restrict' }),
    type: staffRequestTypeEnum('type').notNull().default('call_staff'),
    status: staffRequestStatusEnum('status').notNull().default('open'),
    /** 可选备注（工具可带 ≤50 字）；按钮入口通常为空 */
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [index('staff_requests_status_created_at_idx').on(table.status, table.createdAt)],
);

export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
export type OrderItem = typeof orderItems.$inferSelect;
export type NewOrderItem = typeof orderItems.$inferInsert;
export type StaffRequest = typeof staffRequests.$inferSelect;
export type NewStaffRequest = typeof staffRequests.$inferInsert;

/** 外部调用方凭证状态 */
export const externalClientStatusEnum = pgEnum('external_client_status', ['active', 'disabled']);

/** 外部能力调用结果 */
export const externalCallResultEnum = pgEnum('external_call_result', [
  'success',
  'rejected',
  'error',
]);

/**
 * 外部调用凭证（C17b）。
 * 只存哈希和前缀，明文只在创建时返回一次。
 */
export const externalClients = pgTable('external_clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /** SHA-256 hex of the bearer token */
  tokenHash: text('token_hash').notNull().unique(),
  /** 前几位，方便后台辨认 */
  tokenPrefix: text('token_prefix').notNull(),
  /** 允许的能力名列表（对应 EXTERNAL_SKILL_DEFINITIONS.name） */
  allowedSkills: text('allowed_skills')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  status: externalClientStatusEnum('status').notNull().default('active'),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  ...timestamps,
});

/**
 * 外部能力调用日志（成功 / 拒绝 / 出错都记）。
 * 入参里的电话会在写入前打码。
 */
export const externalCalls = pgTable(
  'external_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id').references(() => externalClients.id, { onDelete: 'set null' }),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    skill: text('skill').notNull(),
    arguments: jsonb('arguments').$type<unknown>().notNull(),
    result: externalCallResultEnum('result').notNull(),
    rejectReason: text('reject_reason'),
    durationMs: integer('duration_ms'),
    /** 调用方传入的追踪编号（C21a）；可空，不带也照常工作 */
    traceId: text('trace_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('external_calls_created_at_idx').on(table.createdAt),
    index('external_calls_trace_id_idx').on(table.traceId),
  ],
);

export type ExternalClient = typeof externalClients.$inferSelect;
export type NewExternalClient = typeof externalClients.$inferInsert;
export type ExternalCall = typeof externalCalls.$inferSelect;
export type NewExternalCall = typeof externalCalls.$inferInsert;

/** 订位状态（C17d） */
export const reservationStatusEnum = pgEnum('reservation_status', [
  'pending_confirm',
  'confirmed',
  'cancelled',
  'expired',
]);

/**
 * 订位。确认令牌只存哈希；待确认 15 分钟懒过期。
 */
export const reservations = pgTable(
  'reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    partySize: integer('party_size').notNull(),
    /** 到店时间（timestamptz，业务按 UTC+8 解释） */
    reservedFor: timestamp('reserved_for', { withTimezone: true }).notNull(),
    contactName: text('contact_name').notNull(),
    contactPhone: text('contact_phone').notNull(),
    note: text('note'),
    status: reservationStatusEnum('status').notNull().default('pending_confirm'),
    /** 确认令牌 SHA-256 hex；明文只出现在确认链接里 */
    confirmTokenHash: text('confirm_token_hash').notNull().unique(),
    sourceClientId: uuid('source_client_id').references(() => externalClients.id, {
      onDelete: 'set null',
    }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    /**
     * 待确认的后续动作（C21c）：cancel；确认前订位仍有效。
     */
    pendingAction: text('pending_action'),
    /** 取消确认令牌哈希（与出票 confirm_token_hash 分开） */
    actionTokenHash: text('action_token_hash').unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('reservations_restaurant_reserved_for_idx').on(table.restaurantId, table.reservedFor),
    check('reservations_party_size_check', sql`${table.partySize} between 1 and 20`),
    check(
      'reservations_note_len_check',
      sql`${table.note} IS NULL OR char_length(${table.note}) <= 100`,
    ),
  ],
);

export type Reservation = typeof reservations.$inferSelect;
export type NewReservation = typeof reservations.$inferInsert;

/** 影票订单状态（C18d；C19f 追加 refunded） */
export const ticketOrderStatusEnum = pgEnum('ticket_order_status', [
  'pending_confirm',
  'issued',
  'cancelled',
  'expired',
  'refunded',
]);

/** 单张票明细（出票时固化单价，改规则不影响已出票） */
export type TicketLineItem = {
  seat: string;
  ticket_type: 'adult' | 'student' | 'child';
  unit_price_cents: number;
};

/**
 * 影票订单（锁座 / 出票）。确认令牌只存哈希；待确认 10 分钟懒过期。
 * 防超卖：业务层对 showtime 行 FOR UPDATE + 座位重叠检查（见 cinema-tickets）。
 * issued 座位永久占用，cancelled/expired/refunded 释放。
 */
export const ticketOrders = pgTable(
  'ticket_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cinemaId: uuid('cinema_id')
      .notNull()
      .references(() => cinemas.id, { onDelete: 'restrict' }),
    showtimeId: uuid('showtime_id')
      .notNull()
      .references(() => showtimes.id, { onDelete: 'restrict' }),
    /** 座位标签，如 ["A1","A2"] */
    seats: text('seats')
      .array()
      .notNull(),
    seatCount: integer('seat_count').notNull(),
    /** 服务端计价合计（分）；与 line_items 一致 */
    totalCents: integer('total_cents').notNull(),
    /** 每张票明细：座位、票种、单价（出票时写入，之后不改） */
    lineItems: jsonb('line_items')
      .$type<TicketLineItem[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    contactName: text('contact_name').notNull(),
    contactPhone: text('contact_phone').notNull(),
    status: ticketOrderStatusEnum('status').notNull().default('pending_confirm'),
    /** 确认令牌 SHA-256 hex；明文只出现在确认链接里 */
    confirmTokenHash: text('confirm_token_hash').notNull().unique(),
    sourceClientId: uuid('source_client_id').references(() => externalClients.id, {
      onDelete: 'set null',
    }),
    /** 出票后 6 位取票码 */
    pickupCode: text('pickup_code'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    /** 检票核销时间（C19e） */
    checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
    /** 检票来源，如 admin */
    checkedInSource: text('checked_in_source'),
    /** 改签来源订单（新票指向旧票） */
    exchangeFromOrderId: uuid('exchange_from_order_id'),
    /**
     * 待确认的后续动作（C19f）：refund / exchange；确认前原票仍有效。
     */
    pendingAction: text('pending_action'),
    /** 退/改确认令牌哈希（与出票 confirm_token_hash 分开） */
    actionTokenHash: text('action_token_hash').unique(),
    /** 改签时指向新锁座订单 */
    exchangeToOrderId: uuid('exchange_to_order_id'),
    /** unpaid / paid_virtual。虚拟币付款，不是真钱。 */
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    paymentIdempotencyKey: text('payment_idempotency_key'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('ticket_orders_showtime_status_idx').on(table.showtimeId, table.status),
    index('ticket_orders_cinema_created_at_idx').on(table.cinemaId, table.createdAt),
    check('ticket_orders_seat_count_check', sql`${table.seatCount} between 1 and 6`),
    check('ticket_orders_total_cents_check', sql`${table.totalCents} >= 0`),
    check(
      'ticket_orders_pickup_code_check',
      sql`${table.pickupCode} IS NULL OR ${table.pickupCode} ~ '^[0-9]{6}$'`,
    ),
    check(
      'ticket_orders_payment_status_check',
      sql`${table.paymentStatus} in ('unpaid', 'paid_virtual')`,
    ),
  ],
);

export type TicketOrder = typeof ticketOrders.$inferSelect;
export type NewTicketOrder = typeof ticketOrders.$inferInsert;

/**
 * C25b：占座明细（数据库兜底一座一票）。
 *
 * ticket_orders.seats 是数组，数据库挡不住并发双卖。这里一行一座，并用
 * **部分唯一索引** 保证同一场次同一座位只有一条 active 行：
 *   `ticket_seats_showtime_seat_active_uidx ON (showtime_id, seat) WHERE active`
 * 订单变 cancelled / expired / refunded 时由代码在同一事务里置 active=false，
 * 座位即可再次被锁。撞唯一约束（23505）→ 接口返回 409 seat_taken，不 500。
 */
export const ticketSeats = pgTable(
  'ticket_seats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketOrderId: uuid('ticket_order_id')
      .notNull()
      .references(() => ticketOrders.id, { onDelete: 'cascade' }),
    showtimeId: uuid('showtime_id')
      .notNull()
      .references(() => showtimes.id, { onDelete: 'restrict' }),
    /** 座位标签，如 "A3" */
    seat: text('seat').notNull(),
    /** true = 仍占座；false = 已释放（可再锁） */
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // 部分唯一索引：一座一票的最终防线。where active 只约束仍占座的行。
    uniqueIndex('ticket_seats_showtime_seat_active_uidx')
      .on(table.showtimeId, table.seat)
      .where(sql`${table.active}`),
    index('ticket_seats_ticket_order_id_idx').on(table.ticketOrderId),
  ],
);

export type TicketSeat = typeof ticketSeats.$inferSelect;

/** 私人助理约会方案状态（C21c） */
export const assistantPlanStatusEnum = pgEnum('assistant_plan_status', [
  'draft',
  'pending_confirm',
  'arranged',
  'partial_failed',
  'cancelled',
]);

/**
 * 私人助理自己的约会方案（C21c）。
 * 只存助理侧数据；商家订位/影票仍在各自表里，此处只记 id 与确认链接。
 * 边界：私人助理模块可读写本表；不得读写商家订位/影票表本身。
 */
export const assistantPlans = pgTable(
  'assistant_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    traceId: text('trace_id').notNull(),
    clientId: uuid('client_id').references(() => externalClients.id, {
      onDelete: 'set null',
    }),
    requirements: jsonb('requirements').$type<unknown>().notNull(),
    options: jsonb('options').$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    selectedIndex: integer('selected_index'),
    selectedOption: jsonb('selected_option').$type<unknown>(),
    reservationId: uuid('reservation_id').references(() => reservations.id, {
      onDelete: 'set null',
    }),
    reservationConfirmUrl: text('reservation_confirm_url'),
    ticketOrderId: uuid('ticket_order_id').references(() => ticketOrders.id, {
      onDelete: 'set null',
    }),
    ticketConfirmUrl: text('ticket_confirm_url'),
    status: assistantPlanStatusEnum('status').notNull().default('draft'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('assistant_plans_trace_id_idx').on(table.traceId),
    index('assistant_plans_created_at_idx').on(table.createdAt),
  ],
);

export type AssistantPlan = typeof assistantPlans.$inferSelect;
export type NewAssistantPlan = typeof assistantPlans.$inferInsert;

/**
 * 至洵个人 Agent 的资料（C22b）。只有一行；没填过的字段保持空，不编造。
 */
export const personalProfile = pgTable(
  'personal_profile',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => externalClients.id, { onDelete: 'cascade' })
      .unique(),
    displayName: text('display_name'),
    phone: text('phone'),
    /** 忌口，如「不吃香菜」 */
    dietary: text('dietary'),
    /** 口味，如「爱吃辣」 */
    taste: text('taste'),
    defaultBudgetYuan: integer('default_budget_yuan'),
    onboarded: boolean('onboarded').notNull().default(false),
    ...timestamps,
  },
  (table) => [
    check(
      'personal_profile_budget_check',
      sql`${table.defaultBudgetYuan} IS NULL OR ${table.defaultBudgetYuan} >= 0`,
    ),
  ],
);

/** 常去的人：只记称呼和忌口 */
export const personalCompanions = pgTable('personal_companions', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id')
    .notNull()
    .references(() => externalClients.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  dietary: text('dietary'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 聊天里确认过才写入的记忆；可删除 */
export const personalMemories = pgTable('personal_memories', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id')
    .notNull()
    .references(() => externalClients.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PersonalProfile = typeof personalProfile.$inferSelect;
export type PersonalCompanion = typeof personalCompanions.$inferSelect;
export type PersonalMemory = typeof personalMemories.$inferSelect;

/**
 * 虚拟钱包账本（C22c）。只追加，不修改。余额是合计，不能为负。
 * 金额单位是分。正数入账，负数扣款。
 */
export const walletLedger = pgTable(
  'wallet_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => externalClients.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    /** seed / debit / refund */
    kind: text('kind').notNull(),
    merchantName: text('merchant_name'),
    itemLabel: text('item_label').notNull(),
    status: text('status').notNull().default('posted'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('wallet_ledger_idempotency_key_uidx').on(table.idempotencyKey),
    index('wallet_ledger_client_created_idx').on(table.clientId, table.createdAt),
    check(
      'wallet_ledger_kind_check',
      sql`${table.kind} in ('seed', 'debit', 'refund', 'reversal')`,
    ),
    check('wallet_ledger_status_check', sql`${table.status} in ('posted')`),
  ],
);

/** 付款确认页上的一笔待付账单。金额由服务端写入，确认时不信请求体里的金额。 */
export const personalPaymentDrafts = pgTable(
  'personal_payment_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => externalClients.id, { onDelete: 'cascade' }),
    merchantName: text('merchant_name').notNull(),
    itemLabel: text('item_label').notNull(),
    amountCents: integer('amount_cents').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    ticketOrderId: uuid('ticket_order_id'),
    cinemaAgentId: text('cinema_agent_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('personal_payment_drafts_idempotency_uidx').on(table.idempotencyKey),
    check('personal_payment_drafts_amount_check', sql`${table.amountCents} > 0`),
  ],
);

export type WalletLedgerEntry = typeof walletLedger.$inferSelect;
export type PersonalPaymentDraft = typeof personalPaymentDrafts.$inferSelect;


/**
 * 规划对话（个人 Agent / 助理共用）：按对话编号存条件、上一轮方案、已生成的方案页，
 * 以及给前端恢复用的聊天记录（含当轮方案卡片）。重启服务或刷新页面后能接着聊。
 * 只存助理侧数据，不存商家订单本身。
 */
export const plannerConversations = pgTable(
  'planner_conversations',
  {
    id: text('id').primaryKey(),
    clientId: uuid('client_id').references(() => externalClients.id, { onDelete: 'cascade' }),
    state: jsonb('state').$type<unknown>().notNull().default(sql`'{}'::jsonb`),
    messages: jsonb('messages').$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index('planner_conversations_client_updated_idx').on(table.clientId, table.updatedAt)],
);

export type PlannerConversation = typeof plannerConversations.$inferSelect;

/** 逛店记忆三类；CHECK 再拦一遍 */
export const visitorMemoryKindEnum = pgEnum('visitor_memory_kind', [
  'shop_visit',
  'preference',
  'last_topic',
]);

export const VISITOR_MEMORY_EMBEDDING_DIMS = 512;
export const VISITOR_MEMORY_SUMMARY_MAX_CHARS = 200;
export const FAKE_EMBEDDING_MODEL = 'fake-hash-512';
export const TRANSFORMERS_EMBEDDING_MODEL = 'bge-small-zh-v1.5@fp32';

/**
 * C34e：按顾客编号隔离的逛店记忆。visitor_id 存 cookie 原文的 sha256，不存原文。
 * 唯一约束在迁移里用 UNIQUE NULLS NOT DISTINCT，同一家店同一类只留一行。
 */
export const visitorMemory = pgTable(
  'visitor_memory',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    visitorId: text('visitor_id').notNull(),
    mallAgentId: uuid('mall_agent_id').notNull(),
    kind: visitorMemoryKindEnum('kind').notNull(),
    shopId: uuid('shop_id'),
    summary: text('summary').notNull(),
    contentHash: text('content_hash').notNull(),
    embedding: vector('embedding', { dimensions: VISITOR_MEMORY_EMBEDDING_DIMS }).notNull(),
    embeddingModel: text('embedding_model').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('visitor_memory_visitor_mall_updated_idx').on(
      table.visitorId,
      table.mallAgentId,
      table.updatedAt,
    ),
    check(
      'visitor_memory_kind_check',
      sql`${table.kind} in ('shop_visit', 'preference', 'last_topic')`,
    ),
    check(
      'visitor_memory_summary_len_check',
      sql`char_length(${table.summary}) <= ${VISITOR_MEMORY_SUMMARY_MAX_CHARS}`,
    ),
  ],
);

export type VisitorMemory = typeof visitorMemory.$inferSelect;

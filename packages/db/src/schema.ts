import {
  boolean,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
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
  openingHours: jsonb('opening_hours').$type<Record<string, string>>(),
  isOpen: boolean('is_open').notNull().default(true),
  ...timestamps,
});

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

/** Agent 身份，可挂在某张桌上（table_id 可空，用于非桌位场景） */
export const agents = pgTable('agents', {
  id: uuid('id').primaryKey().defaultRandom(),
  restaurantId: uuid('restaurant_id')
    .notNull()
    .references(() => restaurants.id, { onDelete: 'restrict' }),
  tableId: uuid('table_id').references(() => tables.id, { onDelete: 'restrict' }),
  name: text('name').notNull(),
  status: agentStatusEnum('status').notNull().default('active'),
  ...timestamps,
});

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

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
export type Restaurant = typeof restaurants.$inferSelect;
export type NewRestaurant = typeof restaurants.$inferInsert;
export type Table = typeof tables.$inferSelect;
export type NewTable = typeof tables.$inferInsert;
export type Agent = typeof agents.$inferSelect;
export type NewAgent = typeof agents.$inferInsert;
export type AgentCode = typeof agentCodes.$inferSelect;
export type NewAgentCode = typeof agentCodes.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

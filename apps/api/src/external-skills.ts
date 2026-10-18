/**
 * 对外能力白名单 —— 按商家类型分表。
 * Agent Card、POST /skills/:skill 网关白名单、后台凭证勾选三处都从这份注册表生成。
 */

import type { ChatModel } from "@agent-code/agent-core";
import type { Db } from "@agent-code/db";

/** 门店 Agent 的商家类型（与 agents.kind 正交） */
export type BusinessType = "restaurant" | "cinema" | "mall" | "generic";

export type ExternalSkillDefinition = {
  /** 能力名，也是 URL 里的 :skill */
  name: string;
  /** 一句说明（给人 / 外部 AI 看） */
  description: string;
  /** JSON Schema，校验请求体 */
  inputSchema: Record<string, unknown>;
  /** 返回说明（写在 Card 上） */
  returns: string;
};

export type ExternalSkillContext = {
  db: Db;
  agentId: string;
  businessType: BusinessType;
  /** 餐厅门店 Agent 有值；影院 / 商场 Agent 为 null */
  restaurantId: string | null;
  /** 影院门店 Agent 有值；餐厅 / 商场 Agent 为 null */
  cinemaId: string | null;
  /** 商场导览 Agent 有值；餐厅 / 影院 / generic 挂商场时可有值 */
  mallId: string | null;
  /** 薄模板店家 Agent 有值 */
  genericMerchantId: string | null;
  clientId: string;
  chatModel: ChatModel;
  webBaseUrl: string;
  /** Agent Card / 发现入口里的 API 根（无尾斜杠）；商场 ask 拼 card_url 用 */
  apiBaseUrl: string;
  /** 可注入「现在」，订位 / 锁座过期懒检查用 */
  now?: Date;
};

export type ExternalSkillHandler = (
  args: Record<string, unknown>,
  context: ExternalSkillContext,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/**
 * 餐厅对外能力清单（顺序即 Card 展示顺序）。
 */
export const RESTAURANT_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [
  {
    name: "get_restaurant_info",
    description: "查询门店基本信息：店名、地址、营业时间、是否营业、桌数。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns: "{ name, address, opening_hours, is_open, table_count }",
  },
  {
    name: "get_menu",
    description:
      "按分类列出当前在售菜品（含价格、辣度、标签，以及可选规格 variants、加料 addons、可选辣度 spice_choices）。下架菜不出现。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns:
      "{ currency, categories: [{ id, name, items: [{ id, name, price_cents, spicy_level, description, tags, variants: [{ id, name, price_cents, is_default }], addons: [{ id, name, price_cents }], spice_choices: number[] }] }] }",
  },
  {
    name: "recommend_items",
    description:
      "按人数、预算、忌口由店家服务端配好一整桌菜（凉菜/热菜/汤 + 按人数的主食与饮品）；价格一律服务端核算，忽略外部价格。勿传任何价格字段。",
    inputSchema: {
      type: "object",
      properties: {
        party_size: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "用餐人数（决定菜道数≈人数+1，以及主食/饮品份数）",
        },
        budget_cents: {
          type: "integer",
          minimum: 1,
          maximum: 100000000,
          description: "预算（分）；尽量贴近不超，不够则减道数并返回 within_budget=false",
        },
        constraints: {
          type: "object",
          properties: {
            no_spicy: { type: "boolean" },
            vegetarian: { type: "boolean" },
            no_cilantro: { type: "boolean" },
            no_peanut: { type: "boolean" },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    returns:
      "{ party_size, budget_cents, within_budget, budget_shortfall_cents, total_cents, per_capita_cents, missing_categories, dish_count, highlights: [{ name, unit_price_cents, quantity, subtotal_cents, reason }], items: [{ item_id, name, quantity, unit_price_cents, subtotal_cents, reason, category, kind }], bill_text }",
  },
  {
    name: "ask",
    description: "向门店 Agent 提问（只读：查菜单/推荐）；不会下单或改单。",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
    returns: "{ answer, item_ids, rejected_tools }",
  },
  {
    name: "check_availability",
    description: "查询某日可订时段（UTC+8，营业时间内每 30 分钟一档）。",
    inputSchema: {
      type: "object",
      required: ["date", "party_size"],
      properties: {
        date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        party_size: { type: "integer", minimum: 1, maximum: 20 },
      },
      additionalProperties: false,
    },
    returns: "{ date, party_size, slots: string[] /* ISO */, timezone }",
  },
  {
    name: "create_reservation_request",
    description: "发起订位请求（pending_confirm）；需真人打开确认链接后才生效。",
    inputSchema: {
      type: "object",
      required: ["party_size", "reserved_for", "contact_name", "contact_phone"],
      properties: {
        party_size: { type: "integer", minimum: 1, maximum: 20 },
        reserved_for: { type: "string", minLength: 1, description: "到店时间 ISO-8601" },
        contact_name: { type: "string", minLength: 1, maxLength: 40 },
        contact_phone: { type: "string", minLength: 5, maxLength: 20 },
        note: { type: "string", maxLength: 100 },
      },
      additionalProperties: false,
    },
    returns:
      "{ reservation_id, status, confirm_url, reserved_for, party_size, expires_in_seconds }",
  },
  {
    name: "get_reservation_status",
    description: "查询本凭证发起的订位状态；别人的订位返回 404。",
    inputSchema: {
      type: "object",
      required: ["reservation_id"],
      properties: {
        reservation_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns: "{ reservation_id, status, reserved_for, party_size, contact_name, contact_phone }",
  },
  {
    name: "request_reservation_cancel",
    description:
      "对本凭证已确认且到店前的订位发起取消；返回确认链接，需真人确认后才生效。别人的订位 404。",
    inputSchema: {
      type: "object",
      required: ["reservation_id"],
      properties: {
        reservation_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns:
      "{ reservation_id, status, pending_action, confirm_url, expires_in_seconds, note }",
  },
];

/**
 * 影院对外能力清单（C18c 只读 + C18d 锁座/查票）。
 */
export const CINEMA_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [
  {
    name: "get_cinema_info",
    description: "查询影院基本信息：店名、地址、营业时间、是否营业、厅数（演示用）。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns: "{ name, address, opening_hours, is_open, hall_count, demo, note }",
  },
  {
    name: "list_films",
    description:
      "列出上映中的影片（虚构片名，演示用）。含分级提示 rating_note（如「建议 13 岁以上」）。下架不出现。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns: "{ films: [{ id, title, duration_minutes, genre_tags, synopsis, rating_note }] }",
  },
  {
    name: "list_showtimes",
    description:
      "按日期（YYYY-MM-DD，UTC+8）列可售场次；可选影片 id、语言（mandarin/original）、规格（2D/3D/IMAX）。散场=开场+广告+片长。已开场、开场前停售窗口内的场次不返回。返回含分级提示与各票种价格。",
    inputSchema: {
      type: "object",
      required: ["date"],
      properties: {
        date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        film_id: { type: "string", format: "uuid" },
        language: { type: "string", enum: ["mandarin", "original"] },
        format: { type: "string", enum: ["2D", "3D", "IMAX"] },
      },
      additionalProperties: false,
    },
    returns:
      "{ date, timezone, showtimes: [{ id, film_id, film_title, rating_note, hall_name, language, format, starts_at, ends_at, price_cents, remaining_seats }] }",
  },
  {
    name: "get_seat_map",
    description:
      "查询场次座位图：可选 / 已售 / 已被锁 / 不可售；每座含 kind（standard/couple/accessible/blocked）。不透露购买人。",
    inputSchema: {
      type: "object",
      required: ["showtime_id"],
      properties: {
        showtime_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns:
      "{ showtime_id, hall_name, seats: [{ row, col, label, status, kind }], available_count }",
  },
  {
    name: "hold_seats",
    description:
      "锁座并创建待确认订单（pending_confirm，10 分钟）；需真人打开确认链接后才出票。每座可选票种 adult/student/child（不带按普通票 adult）。情侣座必须成对；不得留下夹心孤座；开场前停售窗口内拒绝。票价由服务端按时段+票种计算，忽略客户端价格字段。学生/儿童入场请出示证件。演示用，不收费。",
    inputSchema: {
      type: "object",
      required: ["showtime_id", "seats", "contact_name", "contact_phone"],
      properties: {
        showtime_id: { type: "string", format: "uuid" },
        seats: {
          type: "array",
          minItems: 1,
          maxItems: 6,
          items: { type: "string", minLength: 2, maxLength: 4 },
        },
        ticket_types: {
          type: "array",
          minItems: 1,
          maxItems: 6,
          items: { type: "string", minLength: 1, maxLength: 20 },
          description: "与 seats 等长；adult/student/child；省略则全部按 adult；未知票种 400",
        },
        contact_name: { type: "string", minLength: 1, maxLength: 40 },
        contact_phone: { type: "string", minLength: 5, maxLength: 20 },
        /** 客户端价格字段会被忽略；允许传入以证明无法覆盖服务端计价 */
        total_cents: { type: "integer" },
        price_cents: { type: "integer" },
      },
      additionalProperties: false,
    },
    returns:
      "{ order_id, status, seats, seat_count, line_items, total_cents, confirm_url, expires_in_seconds, note, id_notes }",
  },
  {
    name: "submit_virtual_payment",
    description:
      "对已确认、尚未付款的出票单提交虚拟币付款。金额必须等于服务端票价，否则拒绝。同一个防重复编号只记一次。这是虚拟币，不是真钱。",
    inputSchema: {
      type: "object",
      required: ["order_id", "amount_cents", "idempotency_key"],
      properties: {
        order_id: { type: "string", format: "uuid" },
        amount_cents: { type: "integer", minimum: 0 },
        idempotency_key: { type: "string", minLength: 8, maxLength: 120 },
      },
      additionalProperties: false,
    },
    returns: "{ order_id, payment_status, amount_cents, currency, deduped }",
  },
  {
    name: "get_ticket_status",
    description:
      "查询本凭证发起的影票订单状态；别人的订单返回 404。出票后含取票码；可反映 refunded / 改签后的新票。",
    inputSchema: {
      type: "object",
      required: ["order_id"],
      properties: {
        order_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns:
      "{ order_id, status, showtime_id, seats, seat_count, line_items, total_cents, contact_name, contact_phone, pickup_code?, pending_action? }",
  },
  {
    name: "request_refund",
    description:
      "对本凭证已出票订单发起退票（需真人确认链接才生效）。开场前可配时限内、未核销。确认前原票仍有效。演示不退款，只释放座位。",
    inputSchema: {
      type: "object",
      required: ["order_id"],
      properties: {
        order_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns: "{ order_id, pending_action, confirm_url, expires_in_seconds, note }",
  },
  {
    name: "request_exchange",
    description:
      "改签：新场次+等量新座位（可带票种）。先锁新座，返回差价与确认链接；真人确认后事务内旧票作废、新票出票。不确认则新座到期释放、原票不变。",
    inputSchema: {
      type: "object",
      required: ["order_id", "showtime_id", "seats"],
      properties: {
        order_id: { type: "string", format: "uuid" },
        showtime_id: { type: "string", format: "uuid" },
        seats: {
          type: "array",
          minItems: 1,
          maxItems: 6,
          items: { type: "string", minLength: 2, maxLength: 4 },
        },
        ticket_types: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 20 },
        },
      },
      additionalProperties: false,
    },
    returns:
      "{ order_id, new_order_id, old_total_cents, new_total_cents, price_diff_cents, confirm_url, ... }",
  },
  {
    name: "ask",
    description: "向影院 Agent 提问（只读：查影片/场次/座位）；不会锁座或出票。",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
    returns: "{ answer, rejected_tools }",
  },
];


/**
 * 通用薄模板店家对外能力（只读名片 / 外链）。
 * 不暴露点餐、锁座、付款 —— 对齐「连接优先」：店家是薄模板。
 */
export const GENERIC_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [
  {
    name: "get_profile",
    description: "查询薄模板店家名片：店名、简介、标签、楼层、外链、所属商场。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns:
      "{ name, description, address, tags, floor, unit_number, external_url, opening_hours, is_open, mall, discoverable_in_mall }",
  },
  {
    name: "list_links",
    description: "列出薄模板店家对外链接（如小程序/官网占位 URL）；无外链则 links 为空数组。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns: "{ name, links: [{ label, url }] }",
  },
  {
    name: "ask",
    description:
      "向薄店家 Agent 只读提问（名片/外链）。凭证勾选 ask 即可走 POST …/message:send（与商场 ask 同一勾选语义）。不会下单、订位或付款。",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
    returns:
      "{ reply, answer, merchants: [{ id, name, type, floor, tags, reason, card_url, external_url, avatar_state }], followups, rejected_tools }",
  },
];

/**
 * 商场导览对外能力清单（只读发现：搜店、步行、商场信息、问答）。
 * 不替商家下单 / 锁座 / 订位。
 */
export const MALL_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [
  {
    name: "search_merchants",
    description:
      "在本商场内搜索可发现的商家（餐厅/影院/通用薄模板）。可按类型、标签、关键词过滤；可选 at（ISO）按营业时间判断 is_open。不返回价格/菜单/场次。party_size 仅作提示，不参与过滤。",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["restaurant", "cinema", "generic"] },
        tags: {
          type: "array",
          items: { type: "string", minLength: 1, maxLength: 40 },
          maxItems: 10,
        },
        keyword: { type: "string", minLength: 1, maxLength: 80 },
        at: { type: "string", minLength: 1, description: "判断营业用的时刻 ISO-8601" },
        party_size: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "人数提示（不参与过滤）",
        },
      },
      additionalProperties: false,
    },
    returns:
      "{ merchants: [{ id, name, type, floor, unit_number, tags, description, address, opening_hours, is_open, card_url }], at, timezone }",
  },
  {
    name: "get_merchant",
    description:
      "按商家门店 Agent id 查询本商场内可发现商家详情（不含价格/菜单/场次）。不在本商场或不可发现 → 404。",
    inputSchema: {
      type: "object",
      required: ["merchant_id"],
      properties: {
        merchant_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns:
      "{ id, name, type, floor, unit_number, tags, description, address, opening_hours, is_open, card_url }",
  },
  {
    name: "walking_minutes",
    description:
      "估算两家本商场可发现商家之间的步行分钟数（同层固定 + 每跨一层额外；不接地图）。",
    inputSchema: {
      type: "object",
      required: ["from_merchant_id", "to_merchant_id"],
      properties: {
        from_merchant_id: { type: "string", format: "uuid" },
        to_merchant_id: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    returns: "{ from_merchant_id, to_merchant_id, minutes, from_floor, to_floor }",
  },
  {
    name: "ask_shop_agent",
    description:
      "向本商场内某家可发现薄店家（generic）的 Agent 发一句只读提问；服务端带凭证调用该店 message:send。餐厅/影院不走店家问答，只覆盖薄店 generic。一次最多问 N 家（当前 N=3）。",
    inputSchema: {
      type: "object",
      required: ["merchant_id", "question"],
      properties: {
        merchant_id: { type: "string", format: "uuid" },
        question: { type: "string", minLength: 1, maxLength: 200 },
      },
      additionalProperties: false,
    },
    returns:
      "{ ok, shop_name, shop_reply, external_url, merchant } 或 { ok:false, error, message, merchant? }",
  },
  {
    name: "get_mall_info",
    description: "查询商场基本信息，以及各楼层可发现商家数量分布。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns:
      "{ name, address, opening_hours, description, is_enabled, floors: [{ floor, merchant_count }] }",
  },
  {
    name: "ask",
    description:
      "向商场导览 Agent 提问（只读：搜店/查店/步行/商场信息）；返回结构化反馈。不会订位、锁座、下单或付款。若要订位/买票，请去对应商家 Agent；付款请走店家外链。",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", minLength: 1, maxLength: 200 },
        /** C28a：可选会话标识；带上同一个就能连问「那家在几楼」 */
        session_id: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" },
      },
      additionalProperties: false,
    },
    returns:
      "{ reply, answer, merchants: [{ id, name, type, floor, tags, reason, card_url, external_url, avatar_state }], followups, rejected_tools, session_id?, needs_clarification?, resolved_merchant? }",
  },
];

/** 按商家类型取能力表 */
export const SKILL_DEFINITIONS_BY_TYPE: Record<BusinessType, ExternalSkillDefinition[]> = {
  restaurant: RESTAURANT_SKILL_DEFINITIONS,
  cinema: CINEMA_SKILL_DEFINITIONS,
  mall: MALL_SKILL_DEFINITIONS,
  generic: GENERIC_SKILL_DEFINITIONS,
};

/**
 * @deprecated 兼容旧引用：等同于餐厅能力表。
 * 新代码请用 RESTAURANT_SKILL_DEFINITIONS / SKILL_DEFINITIONS_BY_TYPE。
 */
export const EXTERNAL_SKILL_DEFINITIONS = RESTAURANT_SKILL_DEFINITIONS;

const handlers = new Map<string, ExternalSkillHandler>();

/** 注册能力实现（同名覆盖） */
export function registerExternalSkillHandler(name: string, handler: ExternalSkillHandler): void {
  handlers.set(name, handler);
}

export function getExternalSkillHandler(name: string): ExternalSkillHandler | undefined {
  return handlers.get(name);
}

/** 按商家类型 + 名字查定义；不属于该类型 → undefined（网关记 404） */
export function getExternalSkillDefinition(
  businessType: BusinessType,
  name: string,
): ExternalSkillDefinition | undefined {
  return SKILL_DEFINITIONS_BY_TYPE[businessType].find((skill) => skill.name === name);
}

/** 某类型 Card 上的能力条目（不含内部 handler） */
export function listExternalSkillsForCard(businessType: BusinessType): Array<{
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  returns: string;
}> {
  return SKILL_DEFINITIONS_BY_TYPE[businessType].map((skill) => ({
    name: skill.name,
    description: skill.description,
    input_schema: skill.inputSchema,
    returns: skill.returns,
  }));
}

/** 某类型全部能力名 */
export function listExternalSkillNamesForType(businessType: BusinessType): string[] {
  return SKILL_DEFINITIONS_BY_TYPE[businessType].map((skill) => skill.name);
}

/**
 * 全部能力名（后台勾选默认全选、跨类型汇总）。
 * 同名不会出现两次。
 */
export function listExternalSkillNames(): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const type of Object.keys(SKILL_DEFINITIONS_BY_TYPE) as BusinessType[]) {
    for (const skill of SKILL_DEFINITIONS_BY_TYPE[type]) {
      if (!seen.has(skill.name)) {
        seen.add(skill.name);
        names.push(skill.name);
      }
    }
  }
  return names;
}

/** 按类型分组的能力名（后台「对外接口」分组勾选） */
export function listExternalSkillsGrouped(): Record<BusinessType, string[]> {
  return {
    restaurant: listExternalSkillNamesForType("restaurant"),
    cinema: listExternalSkillNamesForType("cinema"),
    mall: listExternalSkillNamesForType("mall"),
    generic: listExternalSkillNamesForType("generic"),
  };
}

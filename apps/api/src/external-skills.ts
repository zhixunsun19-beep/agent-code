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
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    returns: "{ name, address, opening_hours, is_open, table_count }",
  },
  {
    name: "ask",
    description: "向门店 Agent 提问（只读：店名/地址/营业时间/简介）；不会下单或订位。",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: { question: { type: "string", minLength: 1, maxLength: 200 } },
      additionalProperties: false,
    },
    returns: "{ answer, item_ids, rejected_tools }",
  },
];

export const CINEMA_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [
  {
    name: "get_cinema_info",
    description: "查询影院基本信息：店名、地址、营业时间、是否营业（演示用）。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    returns: "{ name, address, opening_hours, is_open, hall_count, demo, note }",
  },
  {
    name: "ask",
    description: "向影院 Agent 提问（只读：店名/地址/营业时间/简介）；不卖票、不锁座。",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: { question: { type: "string", minLength: 1, maxLength: 200 } },
      additionalProperties: false,
    },
    returns: "{ answer, rejected_tools }",
  },
];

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
      "在本商场内搜索可发现的商家（餐厅/影院/通用薄模板）。可按楼层、品类、类型、标签、关键词过滤；可选 at（ISO）按营业时间判断 is_open。不返回价格/菜单/场次。party_size 仅作提示，不参与过滤。",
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
        floor: { type: "integer", minimum: -5, maximum: 80, description: "只看这一层" },
        hall: { type: "string", minLength: 1, maxLength: 8, description: "馆别，如 X馆、A馆、B馆" },
        level: { type: "string", minLength: 1, maxLength: 8, description: "铺位层原文，如 LG、3F，不编层号" },
        unverified_floors: { type: "boolean", description: "只看楼层待确认的店" },
        category: {
          type: "string",
          minLength: 1,
          maxLength: 20,
          description: "店铺品类，如服装、数码、茶饮、咖啡",
        },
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

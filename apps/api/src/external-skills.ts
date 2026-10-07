/**
 * 对外能力白名单 —— Agent Card 与 POST /skills/:skill 共用这一份。
 * 新增能力只改这里（定义）和对应 handler 注册处。
 */

import type { ChatModel } from "@agent-code/agent-core";
import type { Db } from "@agent-code/db";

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
  restaurantId: string;
  clientId: string;
  chatModel: ChatModel;
  webBaseUrl: string;
  /** 可注入「现在」，订位过期懒检查用 */
  now?: Date;
};

export type ExternalSkillHandler = (
  args: Record<string, unknown>,
  context: ExternalSkillContext,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/**
 * 对外能力清单（顺序即 Card 展示顺序）。
 */
export const EXTERNAL_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [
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
    description: "按分类列出当前在售菜品（含价格、辣度、标签）。下架菜不出现。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    returns: "{ currency, categories: [{ id, name, items: [...] }] }",
  },
  {
    name: "recommend_items",
    description: "按人数、预算、忌口推荐菜品组合；价格一律服务端核算，忽略外部价格。",
    inputSchema: {
      type: "object",
      properties: {
        party_size: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: "用餐人数",
        },
        budget_cents: {
          type: "integer",
          minimum: 1,
          maximum: 100000000,
          description: "预算（分）",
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
    returns: "{ items: [{ item_id, name, quantity, unit_price_cents, subtotal_cents, reason }], total_cents, ... }",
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
    returns: "{ reservation_id, status, confirm_url, reserved_for, party_size, expires_in_seconds }",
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
];

const handlers = new Map<string, ExternalSkillHandler>();

/** 注册能力实现（同名覆盖） */
export function registerExternalSkillHandler(name: string, handler: ExternalSkillHandler): void {
  handlers.set(name, handler);
}

export function getExternalSkillHandler(name: string): ExternalSkillHandler | undefined {
  return handlers.get(name);
}

/** 按名字查定义；不存在返回 undefined */
export function getExternalSkillDefinition(
  name: string,
): ExternalSkillDefinition | undefined {
  return EXTERNAL_SKILL_DEFINITIONS.find((skill) => skill.name === name);
}

/** Card 上的能力条目（不含内部 handler） */
export function listExternalSkillsForCard(): Array<{
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  returns: string;
}> {
  return EXTERNAL_SKILL_DEFINITIONS.map((skill) => ({
    name: skill.name,
    description: skill.description,
    input_schema: skill.inputSchema,
    returns: skill.returns,
  }));
}

/** 全部能力名（后台勾选默认全选、鉴权用） */
export function listExternalSkillNames(): string[] {
  return EXTERNAL_SKILL_DEFINITIONS.map((skill) => skill.name);
}

/**
 * 对外能力白名单 —— Agent Card 与 POST /skills/:skill 共用这一份。
 * 新增能力只改这里（定义）和对应 handler 注册处。
 */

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
  /** 可注入「现在」，订位过期懒检查用 */
  now?: Date;
};

export type ExternalSkillHandler = (
  args: Record<string, unknown>,
  context: ExternalSkillContext,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/**
 * 对外能力清单（顺序即 Card 展示顺序）。
 * C17b 先挂 get_restaurant_info；C17c/d 继续追加。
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

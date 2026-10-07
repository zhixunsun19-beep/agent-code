/**
 * 对外能力白名单 —— Agent Card 与 POST /skills/:skill 共用这一份。
 * 新增能力只改这里（定义）和对应 handler 注册处。
 */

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

/**
 * 对外能力清单（顺序即 Card 展示顺序）。
 * C17a 先搭骨架；C17c / C17d 往里追加定义。
 */
export const EXTERNAL_SKILL_DEFINITIONS: ExternalSkillDefinition[] = [];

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

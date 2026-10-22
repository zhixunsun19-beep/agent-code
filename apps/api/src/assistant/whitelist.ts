/**
 * 私人助理允许通过 call_skill 调用的公开能力名单。
 * 点餐/订位/买票已归档；只留商场与店家只读查询。
 */

export const ASSISTANT_CHAT_SKILLS = [
  "search_merchants",
  "get_merchant",
  "walking_minutes",
  "get_mall_info",
  "ask",
  "ask_shop_agent",
  "get_restaurant_info",
  "get_cinema_info",
  "get_profile",
  "list_links",
] as const;

export const ASSISTANT_PLAN_ACTION_SKILLS = [] as const;

export const ASSISTANT_ALLOWED_SKILLS = [...ASSISTANT_CHAT_SKILLS] as const;

export type AssistantChatSkill = (typeof ASSISTANT_CHAT_SKILLS)[number];
export type AssistantPlanActionSkill = never;
export type AssistantAllowedSkill = (typeof ASSISTANT_ALLOWED_SKILLS)[number];

const CHAT_SET = new Set<string>(ASSISTANT_CHAT_SKILLS);
const PLAN_ACTION_SET = new Set<string>(ASSISTANT_PLAN_ACTION_SKILLS);
const ALLOWED_SET = new Set<string>(ASSISTANT_ALLOWED_SKILLS);

export function isAssistantChatSkill(skill: string): skill is AssistantChatSkill {
  return CHAT_SET.has(skill);
}

export function isAssistantPlanActionSkill(skill: string): skill is AssistantPlanActionSkill {
  return PLAN_ACTION_SET.has(skill);
}

export function isAssistantAllowedSkill(skill: string): skill is AssistantAllowedSkill {
  return ALLOWED_SET.has(skill);
}

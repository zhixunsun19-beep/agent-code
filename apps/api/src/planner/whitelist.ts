/**
 * 私人助理允许通过 call_skill 调用的公开能力名单（C21a / C21g）。
 * 名单外在本地拦下，不发 HTTP。不含任何确认类能力。
 *
 * C21g：聊天与方案页拆成两份——聊天只读；写类能力仅方案页按钮接口可用。
 */

/** 聊天模型能用的只读能力 */
export const ASSISTANT_CHAT_SKILLS = [
  // 商场只读
  "search_merchants",
  "get_merchant",
  "walking_minutes",
  "get_mall_info",
  "ask",
  // 餐厅只读
  "get_restaurant_info",
  "get_menu",
  "recommend_items",
  "check_availability",
  "get_reservation_status",
  // 影院只读
  "get_cinema_info",
  "list_films",
  "list_showtimes",
  "get_seat_map",
  "get_ticket_status",
] as const;

/** 会改东西的能力：仅方案页 /plans 等按钮接口可经 HTTP 调用 */
export const ASSISTANT_PLAN_ACTION_SKILLS = [
  "create_reservation_request",
  "request_reservation_cancel",
  "hold_seats",
  "request_refund",
  "submit_virtual_payment",
] as const;

/** 凭证允许的全集（assistant:init / 外部客户端）；聊天执行层另用 CHAT 名单拦写类 */
export const ASSISTANT_ALLOWED_SKILLS = [
  ...ASSISTANT_CHAT_SKILLS,
  ...ASSISTANT_PLAN_ACTION_SKILLS,
] as const;

export type AssistantChatSkill = (typeof ASSISTANT_CHAT_SKILLS)[number];
export type AssistantPlanActionSkill = (typeof ASSISTANT_PLAN_ACTION_SKILLS)[number];
export type AssistantAllowedSkill = (typeof ASSISTANT_ALLOWED_SKILLS)[number];

const CHAT_SET = new Set<string>(ASSISTANT_CHAT_SKILLS);
const PLAN_ACTION_SET = new Set<string>(ASSISTANT_PLAN_ACTION_SKILLS);
const ALLOWED_SET = new Set<string>(ASSISTANT_ALLOWED_SKILLS);

export function isAssistantChatSkill(skill: string): skill is AssistantChatSkill {
  return CHAT_SET.has(skill);
}

export function isAssistantPlanActionSkill(
  skill: string,
): skill is AssistantPlanActionSkill {
  return PLAN_ACTION_SET.has(skill);
}

export function isAssistantAllowedSkill(skill: string): skill is AssistantAllowedSkill {
  return ALLOWED_SET.has(skill);
}

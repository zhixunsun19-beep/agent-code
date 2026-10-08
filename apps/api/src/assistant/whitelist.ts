/**
 * 私人助理允许通过 call_skill 调用的公开能力名单（C21a）。
 * 名单外在本地拦下，不发 HTTP。不含任何确认类能力。
 */

export const ASSISTANT_ALLOWED_SKILLS = [
  // 商场只读
  "search_merchants",
  "get_merchant",
  "walking_minutes",
  "get_mall_info",
  "ask",
  // 餐厅只读 + 发起
  "get_restaurant_info",
  "get_menu",
  "recommend_items",
  "check_availability",
  "get_reservation_status",
  "create_reservation_request",
  "request_reservation_cancel",
  // 影院只读 + 发起
  "get_cinema_info",
  "list_films",
  "list_showtimes",
  "get_seat_map",
  "get_ticket_status",
  "hold_seats",
  "request_refund",
] as const;

export type AssistantAllowedSkill = (typeof ASSISTANT_ALLOWED_SKILLS)[number];

const ALLOWED_SET = new Set<string>(ASSISTANT_ALLOWED_SKILLS);

export function isAssistantAllowedSkill(skill: string): skill is AssistantAllowedSkill {
  return ALLOWED_SET.has(skill);
}

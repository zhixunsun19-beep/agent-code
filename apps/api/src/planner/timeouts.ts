/**
 * 私人助理一轮超时与重试边界（C21f）。
 */

/** 服务端整轮总时限（毫秒）；商家等待最多约 60s；转发超时应更大 */
export const ASSISTANT_TOTAL_TIMEOUT_MS = 60_000;
/** 模型单次调用超时 */
export const ASSISTANT_MODEL_TIMEOUT_MS = 20_000;
/** 商家公开接口单次超时 */
export const ASSISTANT_MERCHANT_TIMEOUT_MS = 8_000;
/** Next 转发超时（须大于服务端总时限） */
export const ASSISTANT_PROXY_TIMEOUT_MS = 65_000;

/** 只读能力：可自动重试 1 次 */
export const ASSISTANT_READONLY_SKILLS = new Set([
  "search_merchants",
  "get_merchant",
  "walking_minutes",
  "get_mall_info",
  "ask",
  "get_restaurant_info",
  "get_menu",
  "recommend_items",
  "check_availability",
  "get_reservation_status",
  "get_cinema_info",
  "list_films",
  "list_showtimes",
  "get_seat_map",
  "get_ticket_status",
]);

/** 会改东西的请求：一律不自动重试 */
export const ASSISTANT_MUTATING_SKILLS = new Set([
  "hold_seats",
  "create_reservation_request",
  "request_reservation_cancel",
  "request_refund",
  "submit_virtual_payment",
]);

export function isReadonlyAssistantSkill(skill: string): boolean {
  return ASSISTANT_READONLY_SKILLS.has(skill);
}

export function isMutatingAssistantSkill(skill: string): boolean {
  return ASSISTANT_MUTATING_SKILLS.has(skill);
}

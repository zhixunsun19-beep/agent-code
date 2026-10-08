/**
 * 私人助理会话条件（C21f）：按对话编号保留「当前约会条件」，不碰商家库。
 * 进程内 Map；前端也会回传 requirements 作兜底。
 */

import type { DateRequirements } from "./requirements";

const store = new Map<string, DateRequirements>();

export function getConversationRequirements(
  conversationId: string | null | undefined,
): DateRequirements | null {
  if (!conversationId) return null;
  return store.get(conversationId) ?? null;
}

export function setConversationRequirements(
  conversationId: string,
  requirements: DateRequirements,
): void {
  store.set(conversationId, requirements);
}

/** 测试用：清空 */
export function clearConversationRequirements(): void {
  store.clear();
}

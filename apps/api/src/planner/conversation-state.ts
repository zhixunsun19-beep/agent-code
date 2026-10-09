/**
 * 私人助理会话状态（C21f / C21h）：按对话编号保留条件、方案、菜单与确认草稿。
 * 进程内 Map；前端也会回传 requirements 作兜底。
 */

import type { DatePlanOption } from "./plan-flow";
import type { DateRequirements } from "./requirements";

export type ConversationContact = {
  name: string;
  phone: string;
};

export type ConversationSessionState = {
  requirements: DateRequirements | null;
  /** 最近一轮方案（含完整菜单） */
  options: DatePlanOption[];
  /** 助理推荐的那套（默认选中） */
  recommendedOptionId: string | null;
  /** 「我只能查、不能替你订」是否已说过 */
  saidQueryOnlyLimit: boolean;
  /** 说「行」后已生成的方案页（同方案不重复建） */
  draftPlanId: string | null;
  draftPlanUrl: string | null;
  draftPlanOptionId: string | null;
  contact: ConversationContact | null;
  /** 问过「要我记住吗」、还没得到回答的那条 */
  pendingMemory: string | null;
};

const store = new Map<string, ConversationSessionState>();

function emptyState(): ConversationSessionState {
  return {
    requirements: null,
    options: [],
    recommendedOptionId: null,
    saidQueryOnlyLimit: false,
    draftPlanId: null,
    draftPlanUrl: null,
    draftPlanOptionId: null,
    contact: null,
    pendingMemory: null,
  };
}

export function getConversationState(
  conversationId: string | null | undefined,
): ConversationSessionState | null {
  if (!conversationId) return null;
  return store.get(conversationId) ?? null;
}

export function ensureConversationState(conversationId: string): ConversationSessionState {
  let state = store.get(conversationId);
  if (!state) {
    state = emptyState();
    store.set(conversationId, state);
  }
  return state;
}

export function getConversationRequirements(
  conversationId: string | null | undefined,
): DateRequirements | null {
  return getConversationState(conversationId)?.requirements ?? null;
}

export function setConversationRequirements(
  conversationId: string,
  requirements: DateRequirements,
): void {
  const state = ensureConversationState(conversationId);
  state.requirements = requirements;
}

export function setConversationOptions(
  conversationId: string,
  options: DatePlanOption[],
  recommendedOptionId?: string | null,
): void {
  const state = ensureConversationState(conversationId);
  state.options = options;
  state.recommendedOptionId =
    recommendedOptionId ?? (options[0]?.id ?? null);
  // 新方案出来后，旧的「行」草稿作废
  state.draftPlanId = null;
  state.draftPlanUrl = null;
  state.draftPlanOptionId = null;
}

export function getConversationOptions(
  conversationId: string | null | undefined,
): DatePlanOption[] {
  return getConversationState(conversationId)?.options ?? [];
}

export function markSaidQueryOnlyLimit(conversationId: string): void {
  ensureConversationState(conversationId).saidQueryOnlyLimit = true;
}

export function hasSaidQueryOnlyLimit(conversationId: string | null | undefined): boolean {
  return Boolean(getConversationState(conversationId)?.saidQueryOnlyLimit);
}

export function setConversationContact(
  conversationId: string,
  contact: ConversationContact,
): void {
  ensureConversationState(conversationId).contact = contact;
}

export function setPendingMemory(conversationId: string, content: string | null): void {
  ensureConversationState(conversationId).pendingMemory = content;
}

export function getPendingMemory(conversationId: string | null | undefined): string | null {
  return getConversationState(conversationId)?.pendingMemory ?? null;
}

export function setConversationDraftPlan(
  conversationId: string,
  draft: { planId: string; planUrl: string; optionId: string },
): void {
  const state = ensureConversationState(conversationId);
  state.draftPlanId = draft.planId;
  state.draftPlanUrl = draft.planUrl;
  state.draftPlanOptionId = draft.optionId;
}

/** 测试用：清空 */
export function clearConversationRequirements(): void {
  store.clear();
}

export function clearConversationState(): void {
  store.clear();
}

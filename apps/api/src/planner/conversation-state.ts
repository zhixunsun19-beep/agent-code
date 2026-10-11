/**
 * 私人助理会话状态（C21f / C21h）：按对话编号保留条件、方案、菜单与确认草稿。
 * 进程内 Map；前端也会回传 requirements 作兜底。
 */

import type { DietaryExclusion } from "./dietary-exclusion";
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
  /** 按忌口整家排除的店（只在服务端用，不给模型看） */
  exclusion: DietaryExclusion | null;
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
    exclusion: null,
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

export function getConversationExclusion(
  conversationId: string | null | undefined,
): DietaryExclusion | null {
  return getConversationState(conversationId)?.exclusion ?? null;
}

export function setConversationExclusion(
  conversationId: string,
  exclusion: DietaryExclusion | null,
): void {
  ensureConversationState(conversationId).exclusion = exclusion;
}

/** 存库用的那部分状态（不含联系人：联系人每轮从资料重新读） */
export type PersistedConversationState = Pick<
  ConversationSessionState,
  | "requirements"
  | "options"
  | "recommendedOptionId"
  | "saidQueryOnlyLimit"
  | "draftPlanId"
  | "draftPlanUrl"
  | "draftPlanOptionId"
  | "pendingMemory"
  | "exclusion"
>;

export function exportConversationState(
  conversationId: string,
): PersistedConversationState | null {
  const state = store.get(conversationId);
  if (!state) return null;
  return {
    requirements: state.requirements,
    options: state.options,
    recommendedOptionId: state.recommendedOptionId,
    saidQueryOnlyLimit: state.saidQueryOnlyLimit,
    draftPlanId: state.draftPlanId,
    draftPlanUrl: state.draftPlanUrl,
    draftPlanOptionId: state.draftPlanOptionId,
    pendingMemory: state.pendingMemory,
    exclusion: state.exclusion,
  };
}

/** 进程里没有这段对话时，用库里存的恢复（服务重启后接着聊） */
export function importConversationState(
  conversationId: string,
  persisted: Partial<PersistedConversationState> | null | undefined,
): void {
  if (!persisted || store.has(conversationId)) return;
  const state = emptyState();
  state.requirements = persisted.requirements ?? null;
  state.options = Array.isArray(persisted.options) ? persisted.options : [];
  state.recommendedOptionId = persisted.recommendedOptionId ?? null;
  state.saidQueryOnlyLimit = Boolean(persisted.saidQueryOnlyLimit);
  state.draftPlanId = persisted.draftPlanId ?? null;
  state.draftPlanUrl = persisted.draftPlanUrl ?? null;
  state.draftPlanOptionId = persisted.draftPlanOptionId ?? null;
  state.pendingMemory = persisted.pendingMemory ?? null;
  state.exclusion = persisted.exclusion ?? null;
  store.set(conversationId, state);
}

/** 测试用：清空 */
export function clearConversationRequirements(): void {
  store.clear();
}

export function clearConversationState(): void {
  store.clear();
}

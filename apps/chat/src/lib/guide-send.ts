/** C50d：发送锁。进行中不可再发；失败可重试同一轮；组字中回车不提交。 */
export type SendStatus = "ready" | "sending" | "failed";

export const ASKING_STATUS = "正在问商场…";
export const FAILED_STATUS = "这轮没问到";
export const RETRY_LABEL = "再试一次";
export const RATE_LIMIT_COOLDOWN_MS = 2000;

export function canAcceptSend(input: {
  status: SendStatus;
  cooldownUntil: number;
  now?: number;
}): boolean {
  if (input.status === "sending") return false;
  const now = input.now ?? Date.now();
  if (now < input.cooldownUntil) return false;
  return input.status === "ready" || input.status === "failed";
}

export function shouldBlockEnter(input: { key: string; isComposing: boolean }): boolean {
  return input.key === "Enter" && input.isComposing;
}

export function nextCooldownUntil(status: number, now = Date.now()): number {
  return status === 429 ? now + RATE_LIMIT_COOLDOWN_MS : 0;
}

/** C50d：前端等待上限。超时后解锁，不取消后台请求；迟到回复按请求编号丢弃。 */
export const GUIDE_WAIT_TIMEOUT_MS = 20_000;

export function isStaleGuideResponse(input: {
  requestId: number;
  activeRequestId: number;
}): boolean {
  return input.activeRequestId !== input.requestId;
}

/** 超时或失败后：输入框已有新草稿就保留，空着才回填可重试原文。 */
export function draftAfterUnlock(currentDraft: string, retryText: string | null): string {
  const draft = currentDraft.trim();
  if (draft) return currentDraft;
  return retryText ?? "";
}

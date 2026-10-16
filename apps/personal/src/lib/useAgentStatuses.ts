"use client";

/**
 * C26c：批量头像状态 hook。
 *
 * 输入一批店铺 agent id，输出 id → 状态 的映射。列表父组件调一次，把状态按 id 传给每个头像，
 * 几十个头像共用一个请求（超过 50 个自动分批）。
 * 写法照 OrderStatusView：每 5 秒问一次、cache: "no-store"、页面不可见就不发、
 * 回到可见立刻问一次、卸载清理定时器、请求失败保持上一次状态不闪。
 * 以后接口换成 SSE，只改这个文件，输入输出不变，AgentAvatar 不用动。
 *
 * apps/admin 和 apps/personal 各放一份完全相同的文件（有测试比对）。
 */
import { useEffect, useMemo, useState } from "react";

export type AgentStatusState = "idle" | "thinking" | "speaking" | "offline";
export const AGENT_STATUS_POLL_MS = 5000;
const BATCH = 50;
/** 单次请求最多等 8 秒；卡住了就放弃，下一轮再来 */
export const AGENT_STATUS_TIMEOUT_MS = 8000;

const STATES: readonly string[] = ["idle", "thinking", "speaking", "offline"];

/**
 * 超时和「卸载时中止」都用 AbortController 手动组合（不依赖 AbortSignal.timeout / AbortSignal.any，
 * 老浏览器也能用；假定时器的测试里也能控制）。
 */
async function fetchBatch(
  ids: string[],
  unmountSignal: AbortSignal,
): Promise<Record<string, AgentStatusState> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AGENT_STATUS_TIMEOUT_MS);
  const onUnmount = () => controller.abort();
  if (unmountSignal.aborted) controller.abort();
  else unmountSignal.addEventListener("abort", onUnmount, { once: true });
  try {
    const res = await fetch(`/api/agents/status?ids=${ids.map(encodeURIComponent).join(",")}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { statuses?: Array<{ agent_id?: unknown; state?: unknown }> };
    const out: Record<string, AgentStatusState> = {};
    for (const row of body.statuses ?? []) {
      if (typeof row.agent_id === "string" && typeof row.state === "string" && STATES.includes(row.state)) {
        out[row.agent_id] = row.state as AgentStatusState;
      }
    }
    return out;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    unmountSignal.removeEventListener("abort", onUnmount);
  }
}

export function useAgentStatuses(
  ids: readonly string[],
  intervalMs: number = AGENT_STATUS_POLL_MS,
): Record<string, AgentStatusState> {
  const [statuses, setStatuses] = useState<Record<string, AgentStatusState>>({});
  const key = useMemo(() => [...new Set(ids)].sort().join(","), [ids]);

  useEffect(() => {
    const list = key ? key.split(",") : [];
    if (list.length === 0) return;
    let cancelled = false;
    const unmount = new AbortController();
    // 正在请求的标记：上一轮还没返回就跳过这一轮，避免网络慢时请求越堆越多
    let inFlight = false;

    async function tick() {
      if (document.visibilityState === "hidden" || inFlight) return;
      inFlight = true;
      try {
        await run();
      } finally {
        inFlight = false;
      }
    }

    async function run() {
      const merged: Record<string, AgentStatusState> = {};
      let failed = false;
      for (let i = 0; i < list.length; i += BATCH) {
        const part = await fetchBatch(list.slice(i, i + BATCH), unmount.signal);
        if (part === null) {
          failed = true;
          break;
        }
        Object.assign(merged, part);
      }
      // 失败：保持上一次的状态，不闪
      if (!cancelled && !failed) setStatuses(merged);
    }

    function onVisibility() {
      if (document.visibilityState === "visible") void tick();
    }

    void tick();
    const timer = setInterval(() => void tick(), intervalMs);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      unmount.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [key, intervalMs]);

  return statuses;
}

/**
 * C26c：店铺 Agent「正在处理 / 刚回答完」的内存记录，给头像状态用。
 *
 * `external_calls` 是调用结束后才写的，看不到「处理中」，所以在外部能力路由里进出时自己记：
 * - begin(agentId)：处理中 +1，返回 end()；
 * - 兜底：一次处理最多算 10 秒（防止异常没走到 end 导致一直 thinking）；
 * - end()：计数 −1，记下「最近完成时间」，5 秒内算 speaking。
 * 只存在内存里，只放时间戳，不放任何调用参数 / 订单 / 凭证。
 */

export const THINKING_MAX_MS = 10_000;
export const SPEAKING_WINDOW_MS = 5_000;

export type ActivityState = "thinking" | "speaking" | "idle";

export type AgentActivityTracker = {
  begin: (agentId: string) => () => void;
  /** 当前活动态（不含 offline，那由营业状态决定） */
  get: (agentId: string) => ActivityState;
};

type Entry = { active: Map<symbol, number>; lastDoneAt: number | null };

export function createAgentActivityTracker(options: { now?: () => number } = {}): AgentActivityTracker {
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, Entry>();

  function entryFor(agentId: string): Entry {
    let entry = entries.get(agentId);
    if (!entry) {
      entry = { active: new Map(), lastDoneAt: null };
      entries.set(agentId, entry);
    }
    return entry;
  }

  function prune(agentId: string, entry: Entry, t: number) {
    for (const [token, startedAt] of entry.active) {
      if (t - startedAt >= THINKING_MAX_MS) {
        entry.active.delete(token);
        // 超时兜底：当作它刚结束的时间点是 startedAt + 10s，不再续命
        entry.lastDoneAt = Math.max(entry.lastDoneAt ?? 0, startedAt + THINKING_MAX_MS);
      }
    }
    if (entry.active.size === 0 && (entry.lastDoneAt === null || t - entry.lastDoneAt >= SPEAKING_WINDOW_MS)) {
      entries.delete(agentId);
    }
  }

  return {
    begin(agentId) {
      const entry = entryFor(agentId);
      const token = Symbol("call");
      entry.active.set(token, now());
      let finished = false;
      return () => {
        if (finished) {
          return;
        }
        finished = true;
        const current = entries.get(agentId) ?? entryFor(agentId);
        // 已被兜底清掉的就不再重复记完成时间
        if (current.active.delete(token)) {
          current.lastDoneAt = now();
        }
      };
    },
    get(agentId) {
      const entry = entries.get(agentId);
      if (!entry) {
        return "idle";
      }
      const t = now();
      prune(agentId, entry, t);
      if (entry.active.size > 0) {
        return "thinking";
      }
      if (entry.lastDoneAt !== null && t - entry.lastDoneAt < SPEAKING_WINDOW_MS) {
        return "speaking";
      }
      return "idle";
    },
  };
}

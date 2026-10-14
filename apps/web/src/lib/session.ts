const sessionKey = (codeId: string) => `agent-code:session:${codeId}`;

/**
 * 模块级 Map：开发模式下 React 会把 effect 故意跑两遍。同一个 codeId 正在请求时
 * 直接复用那一次，保证同一个浏览器打开或刷新同一个码只建一条会话。
 */
const inFlight = new Map<string, Promise<string | null>>();

/**
 * 拿到这个码对应的会话 id；本地没有就建一个。
 * 建失败返回 null（调用方负责显示友好提示），不抛错。
 */
export async function getOrCreateSessionId(codeId: string): Promise<string | null> {
  const stored = window.localStorage.getItem(sessionKey(codeId));

  if (stored) {
    return stored;
  }

  const existing = inFlight.get(codeId);

  if (existing) {
    return existing;
  }

  const request = (async () => {
    try {
      const response = await fetch("/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ codeId }),
      });

      if (!response.ok) {
        return null;
      }

      const payload = (await response.json()) as { sessionId?: string };
      const sessionId = payload.sessionId ?? null;

      // 先写 localStorage
      if (sessionId) {
        window.localStorage.setItem(sessionKey(codeId), sessionId);
      }

      return sessionId;
    } catch (error) {
      // 建会话失败不影响页面显示，只在控制台留一行
      console.error("[session] 创建会话失败", error);

      return null;
    } finally {
      // …再把这次请求从 Map 里删掉
      inFlight.delete(codeId);
    }
  })();

  inFlight.set(codeId, request);

  return request;
}

/** 本地存的会话在库里没了（比如数据库重置过）时用 */
export function clearSessionId(codeId: string): void {
  window.localStorage.removeItem(sessionKey(codeId));
}

/** C24c：只读本地存的会话 id（不新建会话；订单状态页用，取不到就当「不是这桌」） */
export function readStoredSessionId(codeId: string): string | null {
  try {
    return window.localStorage.getItem(sessionKey(codeId));
  } catch {
    return null;
  }
}

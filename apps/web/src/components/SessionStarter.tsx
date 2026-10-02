"use client";

import { useEffect } from "react";

const sessionKey = (codeId: string) => `agent-code:session:${codeId}`;

/**
 * 模块级 Map：开发模式下 React 会把 effect 故意跑两遍。同一个 codeId 正在请求时
 * 直接复用那一次，保证同一个浏览器打开或刷新同一个码只建一条会话。
 */
const inFlight = new Map<string, Promise<string | null>>();

function createSession(codeId: string): Promise<string | null> {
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

      return payload.sessionId ?? null;
    } catch (error) {
      // 建会话失败不影响页面显示，只在控制台留一行
      console.error("[SessionStarter] 创建会话失败", error);

      return null;
    }
  })();

  inFlight.set(codeId, request);

  return request;
}

/** 只负责建会话，页面上不显示任何东西 */
export function SessionStarter({ codeId }: { codeId: string }) {
  useEffect(() => {
    if (window.localStorage.getItem(sessionKey(codeId))) {
      return;
    }

    let cancelled = false;

    void createSession(codeId).then((sessionId) => {
      if (!cancelled && sessionId) {
        window.localStorage.setItem(sessionKey(codeId), sessionId);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [codeId]);

  return null;
}

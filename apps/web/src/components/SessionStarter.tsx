"use client";

import { useEffect } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析，用别名测试会直接解析失败
import { getOrCreateSessionId } from "../lib/session";

/**
 * 只负责建会话，页面上不显示任何东西。
 *
 * 建会话、写 localStorage、防重复请求的逻辑都在 `@/lib/session` 里，
 * ChatPanel 发消息时复用同一个函数，两处不会各建一条会话。
 */
export function SessionStarter({ codeId }: { codeId: string }) {
  useEffect(() => {
    void getOrCreateSessionId(codeId);
  }, [codeId]);

  return null;
}

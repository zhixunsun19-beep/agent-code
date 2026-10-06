"use client";

import { useEffect, useState } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析，用别名测试会直接解析失败
import { clearSessionId, getOrCreateSessionId } from "../lib/session";
import { ChatPanel } from "./ChatPanel";

/** 字段和 C04 返回的 ResolvedCode 一致；web 这边自己定义一份，不跨包引后端类型 */
export type ResolvedCode = {
  code: string;
  agent: { id: string; name: string };
  restaurant: {
    id: string;
    name: string;
    address: string;
    openingHours: Record<string, string> | null;
    isOpen: boolean;
  };
  table: { id: string; label: string } | null;
};

const QUICK_ACTIONS = ["看菜单", "帮我推荐", "我有忌口", "我的订单"];

export function LandingView({ code }: { code: ResolvedCode }) {
  const [notice, setNotice] = useState<string | null>(null);
  const [calling, setCalling] = useState(false);

  const tableLabel = code.table?.label ?? null;

  const greeting = tableLabel
    ? `你好，我是 ${tableLabel} 号桌的点餐助手`
    : `你好，我是${code.restaurant.name}的点餐助手`;

  // 提示出现几秒后自动消失；组件卸载时清掉定时器
  useEffect(() => {
    if (!notice) {
      return;
    }

    const timer = window.setTimeout(() => setNotice(null), 3000);

    return () => window.clearTimeout(timer);
  }, [notice]);

  async function postStaffRequest(sessionId: string): Promise<Response> {
    return fetch(`/api/sessions/${sessionId}/staff-requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // 故意塞假桌号：服务端必须忽略，只信 session
      body: JSON.stringify({ tableId: "forged-table-id" }),
    });
  }

  async function handleCallStaff() {
    if (calling) {
      return;
    }

    setCalling(true);

    try {
      let sessionId = await getOrCreateSessionId(code.code);

      if (!sessionId) {
        setNotice("呼叫失败，请稍后再试");
        return;
      }

      let response = await postStaffRequest(sessionId);

      // 库重置后 localStorage 里可能是死会话：清掉再建一次（同 ChatPanel）
      if (response.status === 404) {
        clearSessionId(code.code);
        sessionId = await getOrCreateSessionId(code.code);
        if (!sessionId) {
          setNotice("呼叫失败，请稍后再试");
          return;
        }
        response = await postStaffRequest(sessionId);
      }

      if (!response.ok) {
        setNotice("呼叫失败，请稍后再试");
        return;
      }

      const payload = (await response.json()) as {
        request?: { message?: string; already_open?: boolean };
      };
      const message = payload.request?.message;

      if (typeof message === "string" && message.length > 0) {
        setNotice(message);
        return;
      }

      setNotice(
        payload.request?.already_open ? "已叫过，服务员正在来" : "已呼叫服务员，请稍候",
      );
    } catch {
      setNotice("呼叫失败，请稍后再试");
    } finally {
      setCalling(false);
    }
  }

  return (
    <div className="flex h-dvh flex-col bg-neutral-50">
      {/* 顶部：餐厅名 · 桌号 · 营业状态 */}
      <header className="border-b border-neutral-200 bg-white px-4 py-3">
        <h1 className="text-base font-semibold text-neutral-900">{code.restaurant.name}</h1>
        <p className="mt-1 text-sm text-neutral-500">
          {tableLabel ? <span>{tableLabel} 号桌</span> : null}
          {tableLabel ? <span aria-hidden="true"> · </span> : null}
          <span className={code.restaurant.isOpen ? "text-emerald-600" : "text-neutral-400"}>
            {code.restaurant.isOpen ? "营业中" : "休息中"}
          </span>
        </p>
      </header>

      {/* 中间：对话区（欢迎语 + 问答），占满中间并自己滚动 */}
      <ChatPanel codeId={code.code} greeting={greeting} />

      {/* 底部：呼叫服务员 + 四个快捷按钮（快捷仍「即将上线」） */}
      <footer className="space-y-3 border-t border-neutral-200 bg-white px-4 py-3">
        {notice ? (
          <p role="status" className="text-center text-sm text-neutral-500">
            {notice}
          </p>
        ) : null}

        <button
          type="button"
          onClick={() => {
            void handleCallStaff();
          }}
          disabled={calling}
          className="w-full rounded-xl border border-neutral-800 bg-neutral-900 px-3 py-2.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {calling ? "呼叫中…" : "呼叫服务员"}
        </button>

        <div className="grid grid-cols-2 gap-2">
          {QUICK_ACTIONS.map((action) => (
            <button
              key={action}
              type="button"
              onClick={() => setNotice("即将上线")}
              className="rounded-xl border border-neutral-300 px-3 py-2 text-sm text-neutral-700"
            >
              {action}
            </button>
          ))}
        </div>
      </footer>
    </div>
  );
}

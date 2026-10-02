"use client";

import { useEffect, useState } from "react";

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

  return (
    <div className="flex min-h-dvh flex-col bg-neutral-50">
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

      {/* 中间：聊天区域，先放一条欢迎语 */}
      <section className="flex-1 px-4 py-4">
        <div className="max-w-[85%] rounded-2xl rounded-tl-sm bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm">
          {greeting}
        </div>
      </section>

      {/* 底部：四个快捷按钮 + 占位输入框 */}
      <footer className="space-y-3 border-t border-neutral-200 bg-white px-4 py-3">
        {notice ? (
          <p role="status" className="text-center text-sm text-neutral-500">
            {notice}
          </p>
        ) : null}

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

        <input
          type="text"
          disabled
          placeholder="聊天功能即将上线"
          aria-label="聊天输入"
          className="w-full rounded-xl border border-neutral-200 bg-neutral-100 px-3 py-2 text-sm text-neutral-400"
        />
      </footer>
    </div>
  );
}

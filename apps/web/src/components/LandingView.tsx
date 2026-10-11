"use client";

import { useEffect, useRef, useState } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析，用别名测试会直接解析失败
import { getOrCreateSessionId } from "../lib/session";
import { ChatPanel, type ChatPanelHandle } from "./ChatPanel";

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

/** C23a：规格 / 加料（可选，老响应里没有也不影响） */
type MenuItemVariant = { id: string; name: string; priceCents: number; isDefault: boolean };
type MenuItemAddon = { id: string; name: string; priceCents: number };

type MenuItem = {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  spicyLevel: number;
  tags: string[];
  variants?: MenuItemVariant[];
  addons?: MenuItemAddon[];
  /** 这道菜可选的辣度；空数组 / 不传 = 不能选 */
  spiceChoices?: number[];
  /** C23b：今天卖完了（变灰 + 标「今日售罄」） */
  soldOut?: boolean;
  /** C23b：今天还剩几份；不限量为 null */
  remainingToday?: number | null;
};

type MenuCategory = {
  id: string;
  name: string;
  items: MenuItem[];
};

type MenuPayload = {
  restaurant: { id: string; name: string };
  currency: string;
  categories: MenuCategory[];
};

function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function spicyLabel(level: number): string {
  if (level <= 0) return "不辣";
  if (level === 1) return "微辣";
  if (level === 2) return "中辣";
  return "特辣";
}

export function LandingView({ code }: { code: ResolvedCode }) {
  const [notice, setNotice] = useState<string | null>(null);
  const [calling, setCalling] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuPayload | null>(null);
  const chatRef = useRef<ChatPanelHandle>(null);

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

  async function handleCallStaff() {
    if (calling) {
      return;
    }

    setCalling(true);

    try {
      const sessionId = await getOrCreateSessionId(code.code);

      if (!sessionId) {
        setNotice("呼叫失败，请稍后再试");
        return;
      }

      const response = await fetch(`/api/sessions/${sessionId}/staff-requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // 故意塞假桌号：服务端必须忽略，只信 session
        body: JSON.stringify({ tableId: "forged-table-id" }),
      });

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

  async function openMenuPanel() {
    setMenuOpen(true);
    setMenuError(null);

    if (menu) {
      return;
    }

    setMenuLoading(true);

    try {
      const response = await fetch(`/api/codes/${code.code}/menu`);
      if (!response.ok) {
        setMenuError("菜单暂时打不开，请稍后再试");
        return;
      }
      const payload = (await response.json()) as MenuPayload;
      setMenu(payload);
    } catch {
      setMenuError("菜单暂时打不开，请稍后再试");
    } finally {
      setMenuLoading(false);
    }
  }

  function handleQuickAction(action: string) {
    if (action === "看菜单") {
      void openMenuPanel();
      return;
    }

    if (action === "帮我推荐") {
      chatRef.current?.sendPreset("帮我推荐几道菜");
      return;
    }

    if (action === "我有忌口") {
      chatRef.current?.fillAndFocus("我不吃");
      return;
    }

    if (action === "我的订单") {
      const hasOrders = chatRef.current?.scrollToOrders() ?? false;
      if (!hasOrders) {
        setNotice("你还没有下单");
      }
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
      <ChatPanel ref={chatRef} codeId={code.code} greeting={greeting} />

      {/* 底部：呼叫服务员 + 四个快捷按钮 */}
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
          {["看菜单", "帮我推荐", "我有忌口", "我的订单"].map((action) => (
            <button
              key={action}
              type="button"
              onClick={() => handleQuickAction(action)}
              className="rounded-xl border border-neutral-300 px-3 py-2 text-sm text-neutral-700"
            >
              {action}
            </button>
          ))}
        </div>
      </footer>

      {menuOpen ? (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="菜单"
        >
          <div className="flex max-h-[85dvh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
              <h2 className="text-base font-semibold text-neutral-900">菜单</h2>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="rounded-lg px-2 py-1 text-sm text-neutral-600 hover:bg-neutral-100"
              >
                关闭
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {menuLoading ? <p className="text-sm text-neutral-500">加载中…</p> : null}
              {menuError ? <p className="text-sm text-rose-600">{menuError}</p> : null}
              {menu
                ? menu.categories.map((category) => (
                    <section key={category.id} className="mb-4">
                      <h3 className="mb-2 text-sm font-medium text-neutral-800">{category.name}</h3>
                      <ul className="space-y-3">
                        {category.items.map((item) => (
                          <li
                            key={item.id}
                            className={`border-b border-neutral-100 pb-3 last:border-0${
                              item.soldOut ? " opacity-50" : ""
                            }`}
                          >
                            <div className="flex items-baseline justify-between gap-2">
                              <p
                                className={`text-sm font-medium ${
                                  item.soldOut ? "text-neutral-400 line-through" : "text-neutral-900"
                                }`}
                              >
                                {item.name}
                              </p>
                              <p className="shrink-0 text-sm text-neutral-800">
                                {formatYuan(item.priceCents)} 元
                                {/* C23b：售罄变灰标「今日售罄」；份数不多时提示还剩几份 */}
                                {item.soldOut ? (
                                  <span className="ml-1 text-xs text-neutral-500">今日售罄</span>
                                ) : item.remainingToday !== null && item.remainingToday !== undefined ? (
                                  item.remainingToday <= 5 ? (
                                    <span className="ml-1 text-xs text-amber-600">
                                      今日仅剩 {item.remainingToday} 份
                                    </span>
                                  ) : null
                                ) : null}
                              </p>
                            </div>
                            <p className="mt-0.5 text-xs text-neutral-500">
                              {spicyLabel(item.spicyLevel)}
                              {item.description ? ` · ${item.description}` : ""}
                            </p>
                            {/* C23a：规格 / 可选辣度 / 加料，各一行小字 */}
                            {item.variants && item.variants.length > 0 ? (
                              <p className="mt-0.5 text-xs text-neutral-500">
                                规格：
                                {item.variants
                                  .map((variant) => `${variant.name} ${formatYuan(variant.priceCents)} 元`)
                                  .join(" / ")}
                              </p>
                            ) : null}
                            {item.spiceChoices && item.spiceChoices.length > 0 ? (
                              <p className="mt-0.5 text-xs text-neutral-500">
                                辣度可选：{item.spiceChoices.map((level) => spicyLabel(level)).join(" / ")}
                              </p>
                            ) : null}
                            {item.addons && item.addons.length > 0 ? (
                              <p className="mt-0.5 text-xs text-neutral-500">
                                加料：
                                {item.addons
                                  .map((addon) => `${addon.name} +${formatYuan(addon.priceCents)} 元`)
                                  .join(" / ")}
                              </p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))
                : null}
            </div>
            <p className="border-t border-neutral-200 px-4 py-3 text-center text-xs text-neutral-500">
              想点哪个直接跟助手说
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析，用别名测试会直接解析失败
import { getOrCreateSessionId } from "../lib/session";
import { ChatPanel, type ChatPanelHandle } from "./ChatPanel";
import { MenuBrowser, type MenuPayload } from "./MenuBrowser";
import { StoreHero } from "./StoreHero";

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

/** C24a：页面服务端顺手查到的店铺展示信息（电话、头图）；没查到就是 null */
export type StoreDisplay = {
  phone: string | null;
  coverImage: string | null;
};

export function LandingView({ code, store = null }: { code: ResolvedCode; store?: StoreDisplay | null }) {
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
      {/* 顶部：C24a 店铺头图区（店名 · 桌号 · 营业状态 · 电话 · 地址） */}
      <StoreHero
        name={code.restaurant.name}
        address={code.restaurant.address}
        phone={menu?.restaurant.phone ?? store?.phone ?? null}
        coverImage={menu?.restaurant.coverImage ?? store?.coverImage ?? null}
        tableLabel={tableLabel}
        isOpen={code.restaurant.isOpen}
      />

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
        <MenuBrowser
          codeId={code.code}
          menu={menu}
          loading={menuLoading}
          error={menuError}
          onClose={() => setMenuOpen(false)}
          onDraftCreated={(order) => {
            setMenuOpen(false);
            chatRef.current?.showDraft(order);
          }}
        />
      ) : null}
    </div>
  );
}

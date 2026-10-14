"use client";

import { useEffect, useMemo, useState } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析
import { getOrCreateSessionId } from "../lib/session";
import type { DraftOrderCard } from "./ChatPanel";

/**
 * C24a：顾客菜单（搜索 + 分类横条 + 左图右文卡片 + 详情弹窗 + 购物车备注）。
 *
 * 外观和交互参考 menufic（MIT）/ Kasirku（MIT）的设计思路，用本项目 React + Tailwind 重写，未引入其代码或依赖。
 * **页面上的价钱只是展示**：去下单时只把菜品 id、份数、备注发给服务器，金额由服务器算。
 */

export type MenuItemVariant = { id: string; name: string; priceCents: number; isDefault: boolean };
export type MenuItemAddon = { id: string; name: string; priceCents: number };

export type MenuItem = {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  spicyLevel: number;
  tags: string[];
  variants?: MenuItemVariant[];
  addons?: MenuItemAddon[];
  spiceChoices?: number[];
  soldOut?: boolean;
  remainingToday?: number | null;
  /** C24a：菜品图（data URL），没有为 null */
  image?: string | null;
  /** C24b：图片主色 #rrggbb，图片没出来前垫底 */
  imageColor?: string | null;
};

export type MenuCategory = {
  id: string;
  name: string;
  items: MenuItem[];
  /** C24b：现在是否在供应时间内（老响应没有 = 在供应） */
  servingNow?: boolean;
  availableFrom?: string | null;
  availableTo?: string | null;
};

export type MenuPayload = {
  restaurant: {
    id: string;
    name: string;
    address?: string;
    phone?: string | null;
    coverImage?: string | null;
  };
  currency: string;
  categories: MenuCategory[];
};

/** 购物车里的一行（只有 id、份数、备注；价钱只用来展示预估） */
export type CartLine = {
  itemId: string;
  name: string;
  priceCents: number;
  quantity: number;
  note: string;
};

export const SEARCH_DEBOUNCE_MS = 300;
export const NOTE_MAX_LENGTH = 50;

export function cartStorageKey(codeId: string): string {
  return `agent-code:cart:${codeId}`;
}

export function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

export function spicyLabel(level: number): string {
  if (level <= 0) return "不辣";
  if (level === 1) return "微辣";
  if (level === 2) return "中辣";
  return "特辣";
}

/** C24b：「11:00:00」→「11:00」 */
export function hhmm(value: string | null | undefined): string {
  return typeof value === "string" ? value.slice(0, 5) : "";
}

/** 按菜名和描述过滤（不区分大小写，去首尾空格） */
export function filterMenuItems(items: MenuItem[], keyword: string): MenuItem[] {
  const needle = keyword.trim().toLowerCase();

  if (!needle) {
    return items;
  }

  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle),
  );
}

function readCart(codeId: string): CartLine[] {
  try {
    const raw = window.localStorage.getItem(cartStorageKey(codeId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (line): line is CartLine =>
          line !== null &&
          typeof line === "object" &&
          typeof (line as CartLine).itemId === "string" &&
          typeof (line as CartLine).name === "string" &&
          typeof (line as CartLine).priceCents === "number" &&
          typeof (line as CartLine).quantity === "number",
      )
      .map((line) => ({
        ...line,
        quantity: Math.min(10, Math.max(1, Math.floor(line.quantity))),
        note: typeof line.note === "string" ? line.note.slice(0, NOTE_MAX_LENGTH) : "",
      }))
      .slice(0, 20);
  } catch {
    return [];
  }
}

function ItemThumb({ item, size }: { item: MenuItem; size: "card" | "detail" }) {
  const box =
    size === "card"
      ? "h-20 w-20 shrink-0 rounded-lg"
      : "aspect-[4/3] w-full rounded-xl";
  // 图片没加载出来时，先用主色（没有就灰色）垫底
  const style = { backgroundColor: item.imageColor ?? "#e5e5e5" };

  if (item.image) {
    return (
      <div className={`${box} overflow-hidden`} style={style}>
        {/* eslint-disable-next-line @next/next/no-img-element -- data URL，不走 next/image */}
        <img src={item.image} alt={item.name} className="h-full w-full object-cover" loading="lazy" />
      </div>
    );
  }

  return (
    <div
      className={`${box} flex items-center justify-center text-2xl font-semibold text-white/90`}
      style={style}
      aria-hidden="true"
    >
      {Array.from(item.name)[0] ?? ""}
    </div>
  );
}

export function MenuBrowser({
  codeId,
  menu,
  loading,
  error,
  onClose,
  onDraftCreated,
}: {
  codeId: string;
  menu: MenuPayload | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  /** 服务器建好草稿后回调（交给聊天区显示草稿卡） */
  onDraftCreated: (order: DraftOrderCard) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const [debounced, setDebounced] = useState("");
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [detail, setDetail] = useState<MenuItem | null>(null);
  const [cart, setCart] = useState<CartLine[]>(() =>
    typeof window === "undefined" ? [] : readCart(codeId),
  );
  const [cartOpen, setCartOpen] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [cartNotice, setCartNotice] = useState<string | null>(null);

  // 输入停 300 毫秒再过滤
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(keyword), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  // 购物车存 localStorage（键名带桌码）
  useEffect(() => {
    try {
      if (cart.length === 0) {
        window.localStorage.removeItem(cartStorageKey(codeId));
      } else {
        window.localStorage.setItem(cartStorageKey(codeId), JSON.stringify(cart));
      }
    } catch {
      // 存不了（隐私模式等）就只留在内存里
    }
  }, [cart, codeId]);

  // 详情弹窗：按 Esc 关闭
  useEffect(() => {
    if (!detail) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setDetail(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detail]);

  const sections = useMemo(() => {
    if (!menu) return [];
    return menu.categories
      .filter((category) => activeCategory === null || category.id === activeCategory)
      .map((category) => ({ ...category, items: filterMenuItems(category.items, debounced) }))
      .filter((category) => category.items.length > 0);
  }, [menu, activeCategory, debounced]);

  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const cartEstimate = cart.reduce((sum, line) => sum + line.priceCents * line.quantity, 0);

  function addToCart(item: MenuItem) {
    setCartNotice(null);
    setCart((previous) => {
      const existing = previous.find((line) => line.itemId === item.id);
      if (existing) {
        return previous.map((line) =>
          line.itemId === item.id ? { ...line, quantity: Math.min(10, line.quantity + 1) } : line,
        );
      }
      if (previous.length >= 20) return previous;
      return [
        ...previous,
        { itemId: item.id, name: item.name, priceCents: item.priceCents, quantity: 1, note: "" },
      ];
    });
  }

  function changeQuantity(itemId: string, delta: number) {
    setCart((previous) =>
      previous
        .map((line) =>
          line.itemId === itemId ? { ...line, quantity: Math.min(10, line.quantity + delta) } : line,
        )
        .filter((line) => line.quantity > 0),
    );
  }

  function changeNote(itemId: string, note: string) {
    setCart((previous) =>
      previous.map((line) =>
        line.itemId === itemId ? { ...line, note: note.slice(0, NOTE_MAX_LENGTH) } : line,
      ),
    );
  }

  async function placeDraft() {
    if (ordering || cart.length === 0) return;
    setOrdering(true);
    setCartNotice(null);

    try {
      const sessionId = await getOrCreateSessionId(codeId);
      if (!sessionId) {
        setCartNotice("下单没成功，请稍后再试");
        return;
      }

      // 只发菜品 id、份数、备注 —— **没有任何价格字段**，金额由服务器算
      const items = cart.map((line) => {
        const note = line.note.trim();
        return note
          ? { item_id: line.itemId, quantity: line.quantity, note }
          : { item_id: line.itemId, quantity: line.quantity };
      });

      const response = await fetch(`/api/sessions/${sessionId}/draft-order/items`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items }),
      });

      if (response.status === 409) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        if (payload.error === "order_locked") {
          setCartNotice("这桌已有确认过的订单，改单请跟助手说或找服务员");
        } else if (payload.error === "sold_out" || payload.error === "not_enough_left") {
          setCartNotice("有菜刚卖完或份数不够，请调整后再下单");
        } else {
          setCartNotice("有的菜现在点不了，请调整后再下单");
        }
        return;
      }

      if (!response.ok) {
        setCartNotice("下单没成功，请稍后再试");
        return;
      }

      const payload = (await response.json()) as { order?: DraftOrderCard };
      if (!payload.order) {
        setCartNotice("下单没成功，请稍后再试");
        return;
      }

      setCart([]);
      setCartOpen(false);
      // 菜单面板马上要关（组件卸载，effect 来不及跑），这里直接清掉本地购物车
      try {
        window.localStorage.removeItem(cartStorageKey(codeId));
      } catch {
        // 忽略
      }
      onDraftCreated(payload.order);
    } catch {
      setCartNotice("下单没成功，请稍后再试");
    } finally {
      setOrdering(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="菜单"
    >
      <div className="flex h-[92dvh] w-full max-w-5xl flex-col rounded-t-2xl bg-white shadow-xl sm:h-[88dvh] sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-3">
          <h2 className="text-base font-semibold text-neutral-900">菜单</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm text-neutral-600 hover:bg-neutral-100"
          >
            关闭
          </button>
        </div>

        {/* 搜索框 + 分类横条 */}
        <div className="space-y-2 border-b border-neutral-100 px-4 py-2">
          <input
            type="search"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜菜名或描述，比如：鱼"
            aria-label="搜索菜品"
            maxLength={40}
            className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm text-neutral-900"
          />
          {menu ? (
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist" aria-label="分类">
              {[{ id: null as string | null, name: "全部" }, ...menu.categories].map((category) => (
                <button
                  key={category.id ?? "all"}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === category.id}
                  onClick={() => setActiveCategory(category.id)}
                  className={`shrink-0 rounded-full px-3 py-1 text-sm ${
                    activeCategory === category.id
                      ? "bg-neutral-900 text-white"
                      : "border border-neutral-300 text-neutral-700"
                  }`}
                >
                  {category.name}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {loading ? <p className="text-sm text-neutral-500">加载中…</p> : null}
          {error ? <p className="text-sm text-rose-600">{error}</p> : null}
          {menu && sections.length === 0 && !loading ? (
            <p className="text-sm text-neutral-500">没有找到相关的菜</p>
          ) : null}
          {sections.map((category) => {
            const outOfHours = category.servingNow === false;
            return (
              <section
                key={category.id}
                className={`mb-5${outOfHours ? " opacity-50 grayscale" : ""}`}
                data-testid={`category-${category.id}`}
              >
                <h3 className="mb-2 text-sm font-medium text-neutral-800">
                  {category.name}
                  {category.availableFrom && category.availableTo ? (
                    <span className="ml-2 text-xs font-normal text-neutral-500">
                      供应时间 {hhmm(category.availableFrom)}–{hhmm(category.availableTo)}
                    </span>
                  ) : null}
                </h3>
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {category.items.map((item) => {
                    const disabled = Boolean(item.soldOut) || outOfHours;
                    return (
                      <li
                        key={item.id}
                        className={`flex gap-3 rounded-xl border border-neutral-200 p-2${
                          item.soldOut ? " opacity-50" : ""
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setDetail(item)}
                          aria-label={`查看 ${item.name} 详情`}
                          className="shrink-0"
                        >
                          <ItemThumb item={item} size="card" />
                        </button>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <button
                            type="button"
                            onClick={() => setDetail(item)}
                            className="text-left"
                          >
                            <p
                              className={`text-sm font-bold ${
                                item.soldOut ? "text-neutral-400 line-through" : "text-neutral-900"
                              }`}
                            >
                              {item.name}
                            </p>
                          </button>
                          <p className="text-sm font-semibold text-rose-600">
                            {formatYuan(item.priceCents)} 元
                            {item.soldOut ? (
                              <span className="ml-1 text-xs font-normal text-neutral-500">今日售罄</span>
                            ) : item.remainingToday !== null &&
                              item.remainingToday !== undefined &&
                              item.remainingToday <= 5 ? (
                              <span className="ml-1 text-xs font-normal text-amber-600">
                                今日仅剩 {item.remainingToday} 份
                              </span>
                            ) : null}
                          </p>
                          <p className="line-clamp-2 text-xs text-neutral-500">
                            {spicyLabel(item.spicyLevel)}
                            {item.description ? ` · ${item.description}` : ""}
                          </p>
                          <div className="mt-auto flex justify-end pt-1">
                            <button
                              type="button"
                              onClick={() => addToCart(item)}
                              disabled={disabled}
                              aria-label={`加入 ${item.name}`}
                              className="rounded-full bg-neutral-900 px-3 py-1 text-xs text-white disabled:bg-neutral-300"
                            >
                              加入
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>

        {/* 购物车条：预估合计只是展示，以下单时服务器算的为准 */}
        {cart.length > 0 ? (
          <div className="border-t border-neutral-200 px-4 py-2">
            {cartOpen ? (
              <ul className="mb-2 max-h-56 space-y-2 overflow-y-auto" aria-label="购物车">
                {cart.map((line) => (
                  <li key={line.itemId} className="rounded-lg bg-neutral-50 px-2 py-2 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-neutral-900">{line.name}</span>
                      <span className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          aria-label={`减少 ${line.name}`}
                          onClick={() => changeQuantity(line.itemId, -1)}
                          className="h-6 w-6 rounded-full border border-neutral-300"
                        >
                          −
                        </button>
                        <span className="w-6 text-center">{line.quantity}</span>
                        <button
                          type="button"
                          aria-label={`增加 ${line.name}`}
                          onClick={() => changeQuantity(line.itemId, 1)}
                          className="h-6 w-6 rounded-full border border-neutral-300"
                        >
                          +
                        </button>
                      </span>
                    </div>
                    <input
                      type="text"
                      value={line.note}
                      maxLength={NOTE_MAX_LENGTH}
                      onChange={(event) => changeNote(line.itemId, event.target.value)}
                      placeholder="备注（最多 50 字），比如：少放花椒"
                      aria-label={`备注 ${line.name}`}
                      className="mt-1 w-full rounded-lg border border-neutral-200 px-2 py-1 text-xs"
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            {cartNotice ? (
              <p role="alert" className="mb-1 text-xs text-rose-600">
                {cartNotice}
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCartOpen((open) => !open)}
                className="min-w-0 flex-1 text-left text-sm text-neutral-800"
                aria-expanded={cartOpen}
              >
                购物车 {cartCount} 份 · 预估 {formatYuan(cartEstimate)} 元
                <span className="block text-xs text-neutral-500">以下单时为准 · 点这里写备注</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void placeDraft();
                }}
                disabled={ordering}
                className="shrink-0 rounded-xl bg-rose-600 px-4 py-2 text-sm text-white disabled:bg-rose-300"
              >
                {ordering ? "生成中…" : "去下单"}
              </button>
            </div>
          </div>
        ) : null}

        <p className="border-t border-neutral-200 px-4 py-3 text-center text-xs text-neutral-500">
          想点哪个直接跟助手说
        </p>
      </div>

      {detail ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="菜品详情"
          onClick={() => setDetail(null)}
        >
          <div
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-4 shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <ItemThumb item={detail} size="detail" />
            <h4 className="mt-3 text-lg font-bold text-neutral-900">{detail.name}</h4>
            <p className="text-base font-semibold text-rose-600">{formatYuan(detail.priceCents)} 元</p>
            {detail.description ? (
              <p className="mt-2 text-sm text-neutral-700">{detail.description}</p>
            ) : null}
            {detail.variants && detail.variants.length > 0 ? (
              <p className="mt-2 text-xs text-neutral-500">
                规格：
                {detail.variants
                  .map((variant) => `${variant.name} ${formatYuan(variant.priceCents)} 元`)
                  .join(" / ")}
              </p>
            ) : null}
            {detail.spiceChoices && detail.spiceChoices.length > 0 ? (
              <p className="mt-1 text-xs text-neutral-500">
                辣度可选：{detail.spiceChoices.map((level) => spicyLabel(level)).join(" / ")}
              </p>
            ) : null}
            {detail.addons && detail.addons.length > 0 ? (
              <p className="mt-1 text-xs text-neutral-500">
                加料：
                {detail.addons
                  .map((addon) => `${addon.name} +${formatYuan(addon.priceCents)} 元`)
                  .join(" / ")}
              </p>
            ) : null}
            <p className="mt-2 text-xs text-neutral-400">规格、辣度、加料可以跟助手说</p>
            <button
              type="button"
              onClick={() => setDetail(null)}
              className="mt-4 w-full rounded-xl border border-neutral-300 py-2 text-sm text-neutral-700"
            >
              关闭详情
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

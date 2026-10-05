"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ADMIN_TOKEN_KEY,
  ORDERS_POLL_MS,
  clearStoredToken,
  formatSubmittedAt,
  formatYuan,
  readStoredToken,
  writeStoredToken,
  type KitchenOrder,
} from "../lib/orders";

type LoadState = "idle" | "loading" | "ready" | "error";

export { ORDERS_POLL_MS, ADMIN_TOKEN_KEY };

export function OrdersBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [orders, setOrders] = useState<KitchenOrder[]>([]);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);

  const previousIdsRef = useRef<Set<string> | null>(null);
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      tokenRef.current = stored;
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    if (!token) {
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    async function fetchOrders() {
      const currentToken = tokenRef.current;
      if (!currentToken || cancelled) {
        return;
      }

      setLoadState((prev) => (prev === "ready" ? prev : "loading"));

      try {
        const response = await fetch("/api/admin/orders", {
          headers: { Authorization: `Bearer ${currentToken}` },
        });

        if (cancelled) {
          return;
        }

        if (response.status === 401) {
          clearStoredToken();
          tokenRef.current = null;
          previousIdsRef.current = null;
          setToken(null);
          setOrders([]);
          setNewIds(new Set());
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          setLoadState("idle");
          return;
        }

        if (!response.ok) {
          setErrorMessage("加载订单失败，将自动重试");
          setLoadState("error");
          return;
        }

        const body = (await response.json()) as { orders?: KitchenOrder[] };
        const nextOrders = Array.isArray(body.orders) ? body.orders : [];
        const nextIds = new Set(nextOrders.map((order) => order.id));

        if (previousIdsRef.current === null) {
          setNewIds(new Set());
        } else {
          const appeared = new Set<string>();
          for (const id of nextIds) {
            if (!previousIdsRef.current.has(id)) {
              appeared.add(id);
            }
          }
          setNewIds(appeared);
        }

        previousIdsRef.current = nextIds;
        setOrders(nextOrders);
        setErrorMessage(null);
        setLoadState("ready");
      } catch {
        if (!cancelled) {
          setErrorMessage("网络异常，将自动重试");
          setLoadState("error");
        }
      }
    }

    void fetchOrders();
    timer = setInterval(() => {
      void fetchOrders();
    }, ORDERS_POLL_MS);

    return () => {
      cancelled = true;
      if (timer) {
        clearInterval(timer);
      }
    };
  }, [token]);

  function handleSave(event: FormEvent) {
    event.preventDefault();
    const next = tokenInput.trim();
    if (!next) {
      setErrorMessage("请输入管理员口令");
      return;
    }
    writeStoredToken(next);
    previousIdsRef.current = null;
    setTokenInput("");
    setErrorMessage(null);
    setAuthNeeded(false);
    setToken(next);
  }

  function handleClear() {
    clearStoredToken();
    tokenRef.current = null;
    previousIdsRef.current = null;
    setToken(null);
    setOrders([]);
    setNewIds(new Set());
    setAuthNeeded(true);
    setErrorMessage(null);
    setLoadState("idle");
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Agent Code · 厨房订单</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后查看已提交给厨房的订单（每 5 秒自动刷新）。</p>
        </div>
        <form onSubmit={handleSave} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token">
            管理员口令
          </label>
          <input
            id="admin-token"
            type="password"
            autoComplete="current-password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50 outline-none focus:border-zinc-400"
          />
          <button
            type="submit"
            className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white"
          >
            保存并查看
          </button>
        </form>
        {errorMessage ? <p className="text-sm text-rose-400">{errorMessage}</p> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Agent Code · 厨房订单</h1>
          <p className="mt-1 text-sm text-zinc-400">口令已保存 · 每 {ORDERS_POLL_MS / 1000} 秒自动刷新</p>
        </div>
        <button
          type="button"
          onClick={handleClear}
          className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500 hover:text-zinc-100"
        >
          清除口令
        </button>
      </header>

      {loadState === "loading" && orders.length === 0 ? (
        <p className="text-sm text-zinc-400">加载中…</p>
      ) : null}
      {errorMessage ? <p className="mb-4 text-sm text-amber-400">{errorMessage}</p> : null}

      {loadState === "ready" && orders.length === 0 ? (
        <p className="text-sm text-zinc-400">暂无已提交订单</p>
      ) : null}

      <ul className="flex flex-col gap-4">
        {orders.map((order) => (
          <li key={order.id} className="border-b border-zinc-800 pb-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-lg font-medium text-zinc-50">
                {order.table_label ? `${order.table_label} 号桌` : "未绑桌"}
              </span>
              <span className="font-mono text-sm text-zinc-400">#{order.order_id_tail}</span>
              {newIds.has(order.id) ? (
                <span className="text-xs font-semibold uppercase tracking-wide text-emerald-400">新</span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-zinc-400">
              提交时间：{formatSubmittedAt(order.submitted_at)} · 合计 {formatYuan(order.total_cents)} 元
            </p>
            <table className="mt-3 w-full text-left text-sm text-zinc-200">
              <thead className="text-zinc-500">
                <tr>
                  <th className="py-1 pr-2 font-normal">菜名</th>
                  <th className="py-1 pr-2 font-normal">份数</th>
                  <th className="py-1 pr-2 font-normal">单价</th>
                  <th className="py-1 pr-2 font-normal">小计</th>
                  <th className="py-1 font-normal">备注</th>
                </tr>
              </thead>
              <tbody>
                {order.items.map((item, index) => (
                  <tr key={`${order.id}-${index}-${item.name}`}>
                    <td className="py-1 pr-2">{item.name}</td>
                    <td className="py-1 pr-2">{item.quantity}</td>
                    <td className="py-1 pr-2">{formatYuan(item.unit_price_cents)} 元</td>
                    <td className="py-1 pr-2">{formatYuan(item.subtotal_cents)} 元</td>
                    <td className="py-1 text-zinc-400">{item.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </li>
        ))}
      </ul>
    </main>
  );
}

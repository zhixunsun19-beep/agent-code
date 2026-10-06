"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import {
  clearStoredToken,
  formatSubmittedAt,
  formatYuan,
  readStoredToken,
  writeStoredToken,
} from "../lib/orders";

type HistoryOrder = {
  id: string;
  order_id_tail: string;
  status: "submitted" | "preparing" | "ready" | "served";
  progress_label: string;
  submitted_at: string;
  table_label: string | null;
  total_cents: number;
  items: Array<{ name: string; quantity: number; note: string | null }>;
};

type HistoryResponse = {
  date: string;
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
  orders: HistoryOrder[];
};

function todayYmdLocalBeijingGuess(): string {
  // 管理端展示用：用本地偏移近似北京日；接口仍按服务端 UTC+8 切日
  const now = new Date();
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function HistoryBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [date, setDate] = useState(todayYmdLocalBeijingGuess);
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(
    async (currentToken: string, nextDate: string, nextStatus: string, nextPage: number) => {
      const params = new URLSearchParams({
        date: nextDate,
        page: String(nextPage),
      });
      if (nextStatus) {
        params.set("status", nextStatus);
      }

      try {
        const response = await fetch(`/api/admin/orders/history?${params.toString()}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        });

        if (response.status === 401) {
          clearStoredToken();
          setToken(null);
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          return;
        }

        if (response.status === 400) {
          setErrorMessage("日期或筛选无效");
          return;
        }

        if (!response.ok) {
          setErrorMessage("加载历史订单失败");
          return;
        }

        const body = (await response.json()) as HistoryResponse;
        setData(body);
        setErrorMessage(null);
      } catch {
        setErrorMessage("网络异常");
      }
    },
    [],
  );

  useEffect(() => {
    if (!token) {
      return;
    }
    void load(token, date, status, page);
  }, [token, date, status, page, load]);

  function handleSaveToken(event: FormEvent) {
    event.preventDefault();
    const next = tokenInput.trim();
    if (!next) {
      setErrorMessage("请输入管理员口令");
      return;
    }
    writeStoredToken(next);
    setTokenInput("");
    setErrorMessage(null);
    setAuthNeeded(false);
    setToken(next);
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">历史订单</h1>
          <p className="mt-2 text-sm text-zinc-400">输入管理员口令后查询历史订单。</p>
        </div>
        <form onSubmit={handleSaveToken} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="admin-token-history">
            管理员口令
          </label>
          <input
            id="admin-token-history"
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
          <button type="submit" className="rounded bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900">
            保存并查看
          </button>
        </form>
        {errorMessage ? <p className="text-sm text-rose-400">{errorMessage}</p> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen max-w-4xl px-6 py-8">
      <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">历史订单</h1>
      <p className="mt-1 text-sm text-zinc-400">只读查询；改进度请回订单页</p>

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          日期
          <input
            type="date"
            value={date}
            onChange={(event) => {
              setPage(1);
              setDate(event.target.value);
            }}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          进度
          <select
            value={status}
            onChange={(event) => {
              setPage(1);
              setStatus(event.target.value);
            }}
            className="rounded border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-50"
          >
            <option value="">全部</option>
            <option value="submitted">已提交</option>
            <option value="preparing">制作中</option>
            <option value="ready">可取餐</option>
            <option value="served">已完成</option>
          </select>
        </label>
      </div>

      {errorMessage ? <p className="mt-4 text-sm text-rose-400">{errorMessage}</p> : null}

      <div className="mt-6 space-y-4">
        {data?.orders.map((order) => (
          <article key={order.id} className="rounded border border-zinc-800 px-4 py-3 text-sm text-zinc-200">
            <div className="flex flex-wrap justify-between gap-2">
              <p>
                {formatSubmittedAt(order.submitted_at)} · {order.table_label ?? "—"} 号桌 · 末 6 位{" "}
                {order.order_id_tail}
              </p>
              <p>{order.progress_label}</p>
            </div>
            <ul className="mt-2 space-y-1 text-zinc-300">
              {order.items.map((item, index) => (
                <li key={`${order.id}-${item.name}-${index}`}>
                  {item.name} × {item.quantity}
                  {item.note ? <span className="text-zinc-500">（{item.note}）</span> : null}
                </li>
              ))}
            </ul>
            <p className="mt-2">合计：{formatYuan(order.total_cents)} 元</p>
          </article>
        ))}
        {data && data.orders.length === 0 ? (
          <p className="text-sm text-zinc-500">这一天没有符合条件的订单</p>
        ) : null}
      </div>

      {data ? (
        <div className="mt-6 flex items-center gap-3 text-sm text-zinc-300">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            className="rounded border border-zinc-700 px-3 py-1.5 disabled:opacity-40"
          >
            上一页
          </button>
          <span>
            第 {data.page} 页 · 共 {data.total} 条
          </span>
          <button
            type="button"
            disabled={!data.has_more}
            onClick={() => setPage((current) => current + 1)}
            className="rounded border border-zinc-700 px-3 py-1.5 disabled:opacity-40"
          >
            下一页
          </button>
        </div>
      ) : null}
    </main>
  );
}

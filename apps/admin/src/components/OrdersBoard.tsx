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
  type StaffRequestRow,
} from "../lib/orders";

type LoadState = "idle" | "loading" | "ready" | "error";

export { ORDERS_POLL_MS, ADMIN_TOKEN_KEY };

const KITCHEN_STATUS_LABEL: Record<string, string> = {
  submitted: "已提交",
  preparing: "制作中",
  ready: "可取餐",
  served: "已完成",
};

export function OrdersBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [orders, setOrders] = useState<KitchenOrder[]>([]);
  const [staffRequests, setStaffRequests] = useState<StaffRequestRow[]>([]);
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [progressingId, setProgressingId] = useState<string | null>(null);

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

    async function fetchBoard() {
      const currentToken = tokenRef.current;
      if (!currentToken || cancelled) {
        return;
      }

      setLoadState((prev) => (prev === "ready" ? prev : "loading"));

      try {
        const headers = { Authorization: `Bearer ${currentToken}` };
        const [ordersResponse, staffResponse] = await Promise.all([
          fetch("/api/admin/orders", { headers }),
          fetch("/api/admin/staff-requests", { headers }),
        ]);

        if (cancelled) {
          return;
        }

        if (ordersResponse.status === 401 || staffResponse.status === 401) {
          clearStoredToken();
          tokenRef.current = null;
          previousIdsRef.current = null;
          setToken(null);
          setOrders([]);
          setStaffRequests([]);
          setNewIds(new Set());
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          setLoadState("idle");
          return;
        }

        if (!ordersResponse.ok || !staffResponse.ok) {
          setErrorMessage("加载失败，将自动重试");
          setLoadState("error");
          return;
        }

        const ordersBody = (await ordersResponse.json()) as { orders?: KitchenOrder[] };
        const staffBody = (await staffResponse.json()) as { requests?: StaffRequestRow[] };
        const nextOrders = Array.isArray(ordersBody.orders) ? ordersBody.orders : [];
        const nextStaff = Array.isArray(staffBody.requests) ? staffBody.requests : [];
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
        setStaffRequests(nextStaff);
        setErrorMessage(null);
        setLoadState("ready");
      } catch {
        if (!cancelled) {
          setErrorMessage("网络异常，将自动重试");
          setLoadState("error");
        }
      }
    }

    void fetchBoard();
    timer = setInterval(() => {
      void fetchBoard();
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
    setStaffRequests([]);
    setNewIds(new Set());
    setAuthNeeded(true);
    setErrorMessage(null);
    setLoadState("idle");
  }

  async function handleResolve(requestId: string) {
    const currentToken = tokenRef.current;
    if (!currentToken || resolvingId) {
      return;
    }

    setResolvingId(requestId);

    try {
      const response = await fetch(`/api/admin/staff-requests/${requestId}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "content-type": "application/json",
        },
        body: "{}",
      });

      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (!response.ok) {
        setErrorMessage("标记已处理失败");
        return;
      }

      setStaffRequests((prev) => prev.filter((row) => row.id !== requestId));
    } catch {
      setErrorMessage("标记已处理失败");
    } finally {
      setResolvingId(null);
    }
  }

  async function handleProgress(orderId: string, nextStatus: "preparing" | "ready" | "served") {
    const currentToken = tokenRef.current;
    if (!currentToken || progressingId) {
      return;
    }

    setProgressingId(orderId);

    try {
      const response = await fetch(`/api/admin/orders/${orderId}/progress`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: nextStatus }),
      });

      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 409) {
        const errorBody = (await response.json().catch(() => ({}))) as { error?: string };
        setErrorMessage(errorBody.error === "not_accepted" ? "请先点「接单」" : "进度不能跳级或回退");
        return;
      }

      if (!response.ok) {
        setErrorMessage("推进进度失败");
        return;
      }

      const body = (await response.json()) as { order?: KitchenOrder };
      if (body.order) {
        setOrders((prev) => prev.map((row) => (row.id === orderId ? { ...row, ...body.order! } : row)));
      }
    } catch {
      setErrorMessage("推进进度失败");
    } finally {
      setProgressingId(null);
    }
  }

  /** C24c：店员手动点「接单」 */
  async function handleAccept(orderId: string) {
    const currentToken = tokenRef.current;
    if (!currentToken || progressingId) {
      return;
    }

    setProgressingId(orderId);

    try {
      const response = await fetch(`/api/admin/orders/${orderId}/accept`, {
        method: "POST",
        headers: { Authorization: `Bearer ${currentToken}` },
      });

      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (!response.ok) {
        setErrorMessage(response.status === 409 ? "这单已接单或还不能接" : "接单失败");
        return;
      }

      const body = (await response.json()) as { accepted_at?: string };
      setOrders((prev) =>
        prev.map((row) => (row.id === orderId ? { ...row, accepted_at: body.accepted_at ?? new Date().toISOString() } : row)),
      );
      setErrorMessage(null);
    } catch {
      setErrorMessage("接单失败");
    } finally {
      setProgressingId(null);
    }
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

  const activeOrders = orders.filter((order) => order.status !== "served");
  const servedOrders = orders.filter((order) => order.status === "served");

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

      {loadState === "loading" && orders.length === 0 && staffRequests.length === 0 ? (
        <p className="text-sm text-zinc-400">加载中…</p>
      ) : null}
      {errorMessage ? <p className="mb-4 text-sm text-amber-400">{errorMessage}</p> : null}

      <section className="mb-8" aria-labelledby="staff-requests-heading">
        <h2 id="staff-requests-heading" className="mb-3 text-lg font-medium text-zinc-100">
          呼叫
        </h2>
        {staffRequests.length === 0 ? (
          <p className="text-sm text-zinc-500">暂无待处理呼叫</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {staffRequests.map((request) => (
              <li
                key={request.id}
                className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3"
              >
                <div>
                  <p className="text-base text-zinc-50">
                    {request.table_label ? `${request.table_label} 号桌` : "未绑桌"} · 呼叫服务员
                  </p>
                  <p className="mt-1 text-sm text-zinc-400">{formatSubmittedAt(request.created_at)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void handleResolve(request.id);
                  }}
                  disabled={resolvingId === request.id}
                  className="rounded border border-zinc-600 px-3 py-1.5 text-sm text-zinc-100 hover:border-zinc-400 disabled:opacity-50"
                >
                  已处理
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="orders-heading">
        <h2 id="orders-heading" className="mb-3 text-lg font-medium text-zinc-100">
          订单
        </h2>

        {loadState === "ready" && orders.length === 0 ? (
          <p className="text-sm text-zinc-400">暂无已提交订单</p>
        ) : null}

        <ul className="flex flex-col gap-4">
          {activeOrders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              isNew={newIds.has(order.id)}
              busy={progressingId === order.id}
              onProgress={handleProgress}
              onAccept={handleAccept}
            />
          ))}
          {servedOrders.map((order) => (
            <OrderCard
              key={order.id}
              order={order}
              isNew={false}
              busy={false}
              dimmed
              onProgress={handleProgress}
              onAccept={handleAccept}
            />
          ))}
        </ul>
      </section>
    </main>
  );
}

function nextProgressStatus(
  status: KitchenOrder["status"],
): "preparing" | "ready" | "served" | null {
  if (status === "submitted") return "preparing";
  if (status === "preparing") return "ready";
  if (status === "ready") return "served";
  return null;
}

function progressButtonLabel(status: KitchenOrder["status"]): string | null {
  if (status === "submitted") return "制作中";
  if (status === "preparing") return "可取餐";
  if (status === "ready") return "已完成";
  return null;
}

function OrderCard({
  order,
  isNew,
  busy,
  dimmed = false,
  onProgress,
  onAccept,
}: {
  order: KitchenOrder;
  isNew: boolean;
  busy: boolean;
  dimmed?: boolean;
  onProgress: (orderId: string, next: "preparing" | "ready" | "served") => void;
  onAccept?: (orderId: string) => void;
}) {
  const needsAccept = order.status === "submitted" && order.accepted_at === null;
  const next = needsAccept ? null : nextProgressStatus(order.status);
  const buttonLabel = progressButtonLabel(order.status);

  return (
    <li className={`border-b border-zinc-800 pb-4 ${dimmed ? "opacity-45" : ""}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-lg font-medium text-zinc-50">
          {order.table_label ? `${order.table_label} 号桌` : "未绑桌"}
        </span>
        <span className="font-mono text-sm text-zinc-400">#{order.order_id_tail}</span>
        <span className="text-sm text-zinc-300">
          {needsAccept ? "待店员确认" : (KITCHEN_STATUS_LABEL[order.status] ?? order.status)}
        </span>
        {isNew ? (
          <span className="text-xs font-semibold uppercase tracking-wide text-emerald-400">新</span>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-zinc-400">
        提交时间：{formatSubmittedAt(order.submitted_at)} · 合计 {formatYuan(order.total_cents)} 元
      </p>
      {needsAccept ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onAccept?.(order.id)}
          className="mt-2 rounded border border-emerald-600 px-3 py-1 text-sm text-emerald-200 hover:border-emerald-400 disabled:opacity-50"
        >
          接单
        </button>
      ) : null}
      {next && buttonLabel ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onProgress(order.id, next)}
          className="mt-2 rounded border border-zinc-600 px-3 py-1 text-sm text-zinc-100 hover:border-zinc-400 disabled:opacity-50"
        >
          {buttonLabel}
        </button>
      ) : null}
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
  );
}

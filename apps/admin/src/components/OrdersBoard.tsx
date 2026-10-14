"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ADMIN_TOKEN_KEY,
  ORDERS_PAGE_SIZE,
  ORDERS_POLL_MS,
  ORDER_FILTERS,
  clearStoredToken,
  ordersListUrl,
  type OrderFilterKey,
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
  confirmed: "待确认（顾客还能改）",
  cancelled: "已取消",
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
  /** C24d：筛选 / 搜索 / 分页 */
  const [filter, setFilter] = useState<OrderFilterKey>("kitchen");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState<number | null>(null);
  /** C24d：取消二次确认 */
  const [cancelTarget, setCancelTarget] = useState<KitchenOrder | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  /** 店员操作成功后 +1，立刻重新拉一次列表（不等下一轮轮询） */
  const [refreshTick, setRefreshTick] = useState(0);
  const listUrl = ordersListUrl(filter, query, page);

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
          fetch(listUrl, { headers }),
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

        const ordersBody = (await ordersResponse.json()) as { orders?: KitchenOrder[]; total?: number };
        setTotal(typeof ordersBody.total === "number" ? ordersBody.total : null);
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
  }, [token, listUrl, refreshTick]);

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
        // 推进接口不带 stage / stage_label：清掉旧的（如「已接单」），按新 status 显示（如「制作中」）
        setOrders((prev) =>
          prev.map((row) =>
            row.id === orderId
              ? { ...row, ...body.order!, stage: body.order!.stage, stage_label: body.order!.stage_label }
              : row,
          ),
        );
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

  /** C24d：店员取消 —— 只有在确认框里点「确定取消」才发请求 */
  async function submitCancel() {
    const currentToken = tokenRef.current;
    const target = cancelTarget;
    const reason = cancelReason.trim();
    if (!currentToken || !target) return;
    if (!reason) {
      setErrorMessage("请填写取消原因");
      return;
    }

    setProgressingId(target.id);
    try {
      const response = await fetch(`/api/admin/orders/${target.id}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${currentToken}`, "content-type": "application/json" },
        body: JSON.stringify({ reason: reason.slice(0, 100) }),
      });
      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      if (!response.ok) {
        setErrorMessage(response.status === 409 ? "这单已上菜或已取消，不能再取消" : "取消失败");
        return;
      }
      setOrders((prev) =>
        prev.map((row) =>
          row.id === target.id
            ? {
                ...row,
                status: "cancelled",
                stage: "cancelled",
                stage_label: "店里取消了这单",
                cancelled_by: "staff",
                staff_cancel_reason: reason,
              }
            : row,
        ),
      );
      // 立刻和服务器对一次账（筛选视图里这单该消失的会马上消失）
      setRefreshTick((tick) => tick + 1);
      setCancelTarget(null);
      setCancelReason("");
      setErrorMessage(null);
    } catch {
      setErrorMessage("取消失败");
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

  const activeOrders = orders.filter((order) => order.status !== "served" && order.status !== "cancelled");
  const servedOrders = orders.filter((order) => order.status === "served" || order.status === "cancelled");
  const totalPages = total === null ? null : Math.max(1, Math.ceil(total / ORDERS_PAGE_SIZE));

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

        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="订单筛选">
          {ORDER_FILTERS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              aria-pressed={filter === entry.key}
              onClick={() => {
                previousIdsRef.current = null;
                setFilter(entry.key);
                setPage(1);
              }}
              className={`rounded border px-2 py-1 text-xs ${
                filter === entry.key ? "border-zinc-300 text-zinc-50" : "border-zinc-700 text-zinc-400"
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <form
          className="mb-4 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            previousIdsRef.current = null;
            setQuery(searchInput.trim());
            setPage(1);
          }}
        >
          <input
            aria-label="搜索桌号或单号"
            placeholder="桌号或单号"
            maxLength={40}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm text-zinc-50"
          />
          <button type="submit" className="rounded border border-zinc-600 px-3 py-1 text-sm text-zinc-200">
            搜索
          </button>
        </form>
        {totalPages !== null ? (
          <div className="mb-4 flex items-center gap-3 text-sm text-zinc-300">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              className="rounded border border-zinc-700 px-2 py-0.5 disabled:opacity-40"
            >
              上一页
            </button>
            <span>
              第 {page} / {totalPages} 页（共 {total} 单）
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((prev) => prev + 1)}
              className="rounded border border-zinc-700 px-2 py-0.5 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        ) : null}

        {cancelTarget ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="确定取消吗"
            className="mb-4 rounded border border-rose-700 bg-rose-950/40 p-4 text-sm text-zinc-100"
          >
            <p className="font-medium">
              确定取消吗？（{cancelTarget.table_label ? `${cancelTarget.table_label} 号桌` : "未绑桌"} #
              {cancelTarget.order_id_tail}）
            </p>
            <label className="mt-2 flex flex-col gap-1">
              取消原因（必填，最多 100 字）
              <input
                aria-label="取消原因"
                maxLength={100}
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-50"
              />
            </label>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={progressingId === cancelTarget.id || cancelReason.trim() === ""}
                onClick={() => {
                  void submitCancel();
                }}
                className="rounded border border-rose-500 px-3 py-1 text-rose-200 disabled:opacity-50"
              >
                确定取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setCancelTarget(null);
                  setCancelReason("");
                }}
                className="rounded border border-zinc-600 px-3 py-1"
              >
                再想想
              </button>
            </div>
          </div>
        ) : null}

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
              onCancel={(target) => {
                setCancelTarget(target);
                setCancelReason("");
              }}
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
  onCancel,
}: {
  order: KitchenOrder;
  isNew: boolean;
  busy: boolean;
  dimmed?: boolean;
  onProgress: (orderId: string, next: "preparing" | "ready" | "served") => void;
  onAccept?: (orderId: string) => void;
  onCancel?: (order: KitchenOrder) => void;
}) {
  const needsAccept =
    (order.status === "submitted" && order.accepted_at === null) || order.status === "confirmed";
  const cancellable =
    order.status === "confirmed" || order.status === "submitted" || order.status === "preparing";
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
          {order.stage_label ??
            (needsAccept ? "待店员确认" : (KITCHEN_STATUS_LABEL[order.status] ?? order.status))}
        </span>
        {isNew ? (
          <span className="text-xs font-semibold uppercase tracking-wide text-emerald-400">新</span>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-zinc-400">
        提交时间：{formatSubmittedAt(order.submitted_at)} · 合计 {formatYuan(order.total_cents)} 元
      </p>
      {(order.service_fee_cents ?? 0) > 0 || (order.tax_cents ?? 0) > 0 ? (
        <p className="text-xs text-zinc-500">
          菜品小计 {formatYuan(order.items_subtotal_cents ?? order.total_cents)} 元
          {(order.service_fee_cents ?? 0) > 0 ? ` · 服务费 ${formatYuan(order.service_fee_cents ?? 0)} 元` : ""}
          {(order.tax_cents ?? 0) > 0 ? ` · 税 ${formatYuan(order.tax_cents ?? 0)} 元` : ""}
        </p>
      ) : null}
      {order.status === "cancelled" && order.staff_cancel_reason ? (
        <p className="text-xs text-rose-300">取消原因：{order.staff_cancel_reason}</p>
      ) : null}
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
      {cancellable && onCancel ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onCancel(order)}
          className="ml-2 mt-2 rounded border border-rose-700 px-3 py-1 text-sm text-rose-200 disabled:opacity-50"
        >
          取消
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

"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ADMIN_TOKEN_KEY,
  KITCHEN_BOARD_POLL_MS,
  KITCHEN_ITEM_LABEL,
  clearStoredToken,
  formatSubmittedAt,
  kitchenOptionLabel,
  readStoredToken,
  writeStoredToken,
  type KitchenBoardRow,
  type KitchenItemStatus,
} from "../lib/orders";

type LoadState = "idle" | "loading" | "ready" | "error";

export { KITCHEN_BOARD_POLL_MS, ADMIN_TOKEN_KEY };

/** 三栏：待做 / 在做 / 已出餐（顺序即后厨从左到右的流转方向） */
const COLUMNS: Array<{ status: KitchenItemStatus; title: string }> = [
  { status: "queued", title: "待做" },
  { status: "cooking", title: "在做" },
  { status: "done", title: "已出餐" },
];

/** 这一道下一步能推成什么（done 没有下一步） */
function nextItemStatus(status: KitchenItemStatus): "cooking" | "done" | null {
  if (status === "queued") return "cooking";
  if (status === "cooking") return "done";
  return null;
}

function actionLabel(status: KitchenItemStatus): string | null {
  if (status === "queued") return "开始做";
  if (status === "cooking") return "已出餐";
  return null;
}

export function KitchenBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [rows, setRows] = useState<KitchenBoardRow[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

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
        const response = await fetch("/api/admin/kitchen", {
          headers: { Authorization: `Bearer ${currentToken}` },
        });

        if (cancelled) {
          return;
        }

        if (response.status === 401) {
          clearStoredToken();
          tokenRef.current = null;
          setToken(null);
          setRows([]);
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          setLoadState("idle");
          return;
        }

        if (!response.ok) {
          setErrorMessage("加载失败，将自动重试");
          setLoadState("error");
          return;
        }

        const body = (await response.json()) as { items?: KitchenBoardRow[] };
        setRows(Array.isArray(body.items) ? body.items : []);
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
    }, KITCHEN_BOARD_POLL_MS);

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
    setTokenInput("");
    setErrorMessage(null);
    setAuthNeeded(false);
    setToken(next);
  }

  function handleClear() {
    clearStoredToken();
    tokenRef.current = null;
    setToken(null);
    setRows([]);
    setAuthNeeded(true);
    setErrorMessage(null);
    setLoadState("idle");
  }

  async function handleAdvance(row: KitchenBoardRow) {
    const currentToken = tokenRef.current;
    const target = nextItemStatus(row.kitchen_status);
    if (!currentToken || !target || busyItemId) {
      return;
    }

    setBusyItemId(row.order_item_id);

    try {
      const response = await fetch(`/api/admin/kitchen/items/${row.order_item_id}/status`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: target }),
      });

      if (response.status === 401) {
        handleClear();
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }

      if (response.status === 409) {
        setErrorMessage("这一道刚被别人改过，看板已刷新");
        return;
      }

      if (!response.ok) {
        setErrorMessage("推进失败");
        return;
      }

      const body = (await response.json()) as { item?: KitchenBoardRow };
      if (body.item) {
        const updated = body.item;
        setRows((prev) =>
          prev.map((entry) => (entry.order_item_id === updated.order_item_id ? updated : entry)),
        );
      }
    } catch {
      setErrorMessage("推进失败");
    } finally {
      setBusyItemId(null);
    }
  }

  if (authNeeded || !token) {
    return (
      <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-6 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Agent Code · 后厨看板</h1>
          <p className="mt-2 text-sm text-zinc-400">
            输入管理员口令后按道出餐（每 {KITCHEN_BOARD_POLL_MS / 1000} 秒自动刷新）。
          </p>
        </div>
        <form onSubmit={handleSave} className="flex flex-col gap-3">
          <label className="text-sm text-zinc-300" htmlFor="kitchen-token">
            管理员口令
          </label>
          <input
            id="kitchen-token"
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
    <main className="mx-auto min-h-screen max-w-6xl px-6 py-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Agent Code · 后厨看板</h1>
          <p className="mt-1 text-sm text-zinc-400">口令已保存 · 每 {KITCHEN_BOARD_POLL_MS / 1000} 秒自动刷新</p>
        </div>
        <button
          type="button"
          onClick={handleClear}
          className="rounded border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 hover:border-zinc-500 hover:text-zinc-100"
        >
          清除口令
        </button>
      </header>

      {loadState === "loading" && rows.length === 0 ? (
        <p className="text-sm text-zinc-400">加载中…</p>
      ) : null}
      {errorMessage ? <p className="mb-4 text-sm text-amber-400">{errorMessage}</p> : null}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {COLUMNS.map((column) => {
          const columnRows = rows.filter((row) => row.kitchen_status === column.status);

          return (
            <section key={column.status} aria-label={column.title} className="flex flex-col gap-3">
              <h2 className="text-lg font-medium text-zinc-100">
                {column.title}
                <span className="ml-2 text-sm text-zinc-500">{columnRows.length}</span>
              </h2>

              {columnRows.length === 0 ? (
                <p className="text-sm text-zinc-600">—</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {columnRows.map((row) => (
                    <KitchenCard
                      key={row.order_item_id}
                      row={row}
                      busy={busyItemId === row.order_item_id}
                      onAdvance={handleAdvance}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {loadState === "ready" && rows.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-400">暂无已提交给厨房的菜</p>
      ) : null}
    </main>
  );
}

function KitchenCard({
  row,
  busy,
  onAdvance,
}: {
  row: KitchenBoardRow;
  busy: boolean;
  onAdvance: (row: KitchenBoardRow) => void;
}) {
  const target = nextItemStatus(row.kitchen_status);
  const label = actionLabel(row.kitchen_status);
  const optionLabel = kitchenOptionLabel(row);

  return (
    <li className="rounded border border-zinc-800 bg-zinc-900/50 px-3 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-base font-medium text-zinc-50">
          {row.table_label ? `${row.table_label} 号桌` : "未绑桌"}
        </span>
        <span className="font-mono text-xs text-zinc-500">#{row.order_id_tail}</span>
        {row.accepted === false ? (
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-xs font-semibold text-amber-300">待接单</span>
        ) : (
          <span className="text-xs text-zinc-400">{KITCHEN_ITEM_LABEL[row.kitchen_status]}</span>
        )}
      </div>

      <p className="mt-1 text-sm text-zinc-100">
        {row.name} × {row.quantity}
      </p>
      {optionLabel ? <p className="text-xs text-zinc-400">{optionLabel}</p> : null}
      {row.note ? <p className="text-xs text-zinc-400">备注：{row.note}</p> : null}
      <p className="mt-1 text-xs text-zinc-500">提交时间：{formatSubmittedAt(row.submitted_at)}</p>

      {row.accepted === false ? (
        <p className="mt-2 text-xs text-amber-400">待店员接单（接单后才能开始做）</p>
      ) : null}
      {target && label ? (
        <button
          type="button"
          disabled={busy || row.accepted === false}
          onClick={() => onAdvance(row)}
          className="mt-2 rounded border border-zinc-600 px-3 py-1 text-sm text-zinc-100 hover:border-zinc-400 disabled:opacity-50"
        >
          {label}
        </button>
      ) : null}
    </li>
  );
}

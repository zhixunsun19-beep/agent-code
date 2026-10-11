"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type ReservationRow = {
  id: string;
  status: string;
  reserved_for: string;
  party_size: number;
  contact_name: string;
  contact_phone: string;
  source_client_id: string | null;
};

const RESERVATION_STATUS_ZH: Record<string, string> = {
  pending_confirm: "待顾客确认",
  confirmed: "已订好",
  cancelled: "已取消",
  expired: "已过期",
  completed: "已到店",
  no_show: "未到店",
};

function formatBeijing(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function todayYmd(): string {
  const now = new Date();
  // 后台按本地日历日；与 API 的 UTC+8 在中国时区一致
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function ReservationsBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [date, setDate] = useState(todayYmd);
  const [rows, setRows] = useState<ReservationRow[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(
    async (currentToken: string, ymd: string) => {
      try {
        const response = await fetch(`/api/admin/reservations?date=${encodeURIComponent(ymd)}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        });
        if (response.status === 401) {
          clearStoredToken();
          setToken(null);
          setAuthNeeded(true);
          setErrorMessage("口令错误或已失效，请重新输入");
          return;
        }
        if (!response.ok) {
          setErrorMessage("加载订位失败");
          return;
        }
        const body = (await response.json()) as { reservations?: ReservationRow[] };
        setRows(Array.isArray(body.reservations) ? body.reservations : []);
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
    void load(token, date);
  }, [token, date, load]);

  function handleSave(event: FormEvent) {
    event.preventDefault();
    const next = tokenInput.trim();
    if (!next) {
      setErrorMessage("请输入管理员口令");
      return;
    }
    writeStoredToken(next);
    setToken(next);
    setAuthNeeded(false);
  }

  async function cancel(id: string) {
    if (!token) {
      return;
    }
    const response = await fetch(`/api/admin/reservations/${id}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.ok) {
      await load(token, date);
    }
  }

  if (authNeeded || !token) {
    return (
      <div className="mx-auto max-w-lg px-6 py-10">
        <h1 className="mb-4 text-xl font-semibold">订位</h1>
        <form onSubmit={handleSave} className="space-y-3">
          <input
            className="w-full rounded border border-zinc-700 bg-zinc-900 px-3 py-2"
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            placeholder="管理员口令"
          />
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1.5 text-zinc-900">
            进入
          </button>
        </form>
        {errorMessage ? <p className="mt-3 text-sm text-red-400">{errorMessage}</p> : null}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-xl font-semibold">订位</h1>
        <label className="text-sm">
          日期{" "}
          <input
            type="date"
            className="ml-2 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
      </div>
      {errorMessage ? <p className="text-sm text-red-400">{errorMessage}</p> : null}
      <table className="w-full text-left text-sm">
        <thead className="text-zinc-400">
          <tr>
            <th className="py-1">状态</th>
            <th>时间</th>
            <th>人数</th>
            <th>联系人</th>
            <th>电话</th>
            <th>来源</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-zinc-800">
              <td className="py-2">{RESERVATION_STATUS_ZH[row.status] ?? row.status}</td>
              <td>{formatBeijing(row.reserved_for)}</td>
              <td>{row.party_size}</td>
              <td>{row.contact_name}</td>
              <td>{row.contact_phone}</td>
              <td>
                <code className="text-xs">{row.source_client_id?.slice(0, 8) ?? "—"}</code>
              </td>
              <td>
                {row.status === "confirmed" ? (
                  <button
                    type="button"
                    className="text-amber-300 underline"
                    onClick={() => void cancel(row.id)}
                  >
                    取消
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

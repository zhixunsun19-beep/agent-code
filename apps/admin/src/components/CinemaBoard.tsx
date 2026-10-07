"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type ShowtimeRow = {
  id: string;
  film_title: string;
  hall_name: string;
  starts_at: string;
  price_cents: number;
  is_on_sale: boolean;
  sold: number;
  held: number;
  remaining: number;
  capacity: number;
};

type TicketOrderRow = {
  id: string;
  status: string;
  film_title: string;
  hall_name: string;
  starts_at: string;
  seats: string[];
  contact_name: string;
  contact_phone: string;
  source_client_id: string | null;
  pickup_code: string | null;
};

function todayYmdUtc8(): string {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function CinemaBoard() {
  const [tokenInput, setTokenInput] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [authNeeded, setAuthNeeded] = useState(true);
  const [date, setDate] = useState(todayYmdUtc8);
  const [showtimes, setShowtimes] = useState<ShowtimeRow[]>([]);
  const [orders, setOrders] = useState<TicketOrderRow[]>([]);
  const [cinemaName, setCinemaName] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(async (currentToken: string, ymd: string) => {
    try {
      const [showsRes, ordersRes] = await Promise.all([
        fetch(`/api/admin/cinema/showtimes?date=${encodeURIComponent(ymd)}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
        fetch(`/api/admin/cinema/ticket-orders?date=${encodeURIComponent(ymd)}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
      ]);

      if (showsRes.status === 401 || ordersRes.status === 401) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      if (!showsRes.ok || !ordersRes.ok) {
        setErrorMessage("加载影院数据失败");
        return;
      }

      const showsBody = (await showsRes.json()) as {
        cinema_name?: string | null;
        showtimes?: ShowtimeRow[];
      };
      const ordersBody = (await ordersRes.json()) as { ticket_orders?: TicketOrderRow[] };

      setCinemaName(showsBody.cinema_name ?? null);
      setShowtimes(Array.isArray(showsBody.showtimes) ? showsBody.showtimes : []);
      setOrders(Array.isArray(ordersBody.ticket_orders) ? ordersBody.ticket_orders : []);
      setErrorMessage(null);
    } catch {
      setErrorMessage("网络异常");
    }
  }, []);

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

  async function cancelIssued(id: string) {
    if (!token) {
      return;
    }
    const response = await fetch(`/api/admin/cinema/ticket-orders/${id}/cancel`, {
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
        <h1 className="mb-4 text-xl font-semibold">影院</h1>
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
    <div className="mx-auto max-w-5xl space-y-8 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">影院</h1>
          {cinemaName ? <p className="mt-1 text-sm text-zinc-400">{cinemaName}</p> : null}
        </div>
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

      <section className="space-y-3">
        <h2 className="text-lg">场次（售出 / 锁定 / 剩余）</h2>
        <table className="w-full text-left text-sm">
          <thead className="text-zinc-400">
            <tr>
              <th className="py-1">开场</th>
              <th>影片</th>
              <th>影厅</th>
              <th>售出</th>
              <th>锁定</th>
              <th>剩余</th>
            </tr>
          </thead>
          <tbody>
            {showtimes.map((row) => (
              <tr key={row.id} className="border-t border-zinc-800">
                <td className="py-2">{new Date(row.starts_at).toLocaleString()}</td>
                <td>{row.film_title}</td>
                <td>{row.hall_name}</td>
                <td>{row.sold}</td>
                <td>{row.held}</td>
                <td>{row.remaining}</td>
              </tr>
            ))}
            {showtimes.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-3 text-zinc-500">
                  当日无场次
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg">影票订单</h2>
        <table className="w-full text-left text-sm">
          <thead className="text-zinc-400">
            <tr>
              <th className="py-1">状态</th>
              <th>场次</th>
              <th>座位</th>
              <th>联系人</th>
              <th>电话</th>
              <th>来源</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orders.map((row) => (
              <tr key={row.id} className="border-t border-zinc-800">
                <td className="py-2">{row.status}</td>
                <td>
                  {row.film_title} · {row.hall_name}
                  <br />
                  <span className="text-xs text-zinc-400">
                    {new Date(row.starts_at).toLocaleString()}
                  </span>
                </td>
                <td>{row.seats.join(", ")}</td>
                <td>{row.contact_name}</td>
                <td>{row.contact_phone}</td>
                <td>
                  <code className="text-xs">{row.source_client_id?.slice(0, 8) ?? "—"}</code>
                </td>
                <td>
                  {row.status === "issued" ? (
                    <button
                      type="button"
                      className="text-amber-300 underline"
                      onClick={() => void cancelIssued(row.id)}
                    >
                      取消出票
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
            {orders.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-3 text-zinc-500">
                  当日无订单
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>
    </div>
  );
}

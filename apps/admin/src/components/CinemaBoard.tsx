"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { clearStoredToken, readStoredToken, writeStoredToken } from "../lib/orders";

type ShowtimeRow = {
  id: string;
  film_title: string;
  hall_name: string;
  /** C25d：排片一览按厅分组 */
  hall_id?: string;
  language?: string;
  format?: string;
  starts_at: string;
  ends_at?: string;
  /** C25d：占用区间结束（散场+清场），时间轴块宽用 */
  occupies_until?: string;
  price_cents: number;
  is_on_sale: boolean;
  sold: number;
  held: number;
  remaining: number;
  capacity: number;
  /** C25d：可售座位（总座 − 不可售） */
  sellable_seats?: number;
  /** C25d：上座率 0–1；可售为 0 时为 null */
  occupancy_rate?: number | null;
  /** C25d：营业额（已出票且未退，单位分） */
  revenue_cents?: number;
};

/** C25d：今日三张卡片的数 + 口径说明（口径由服务器给，页面照抄） */
type CinemaStats = {
  sold_tickets: number;
  revenue_cents: number;
  checked_in: number;
  basis?: { sales: string; checkin: string };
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
  payment_status?: string;
  payment_label?: string | null;
  status_label?: string | null;
};

type FilmRow = {
  id: string;
  title: string;
  duration_minutes: number;
  rating_note: string;
  is_showing: boolean;
};

type HallRow = {
  id: string;
  name: string;
  supported_formats: string[];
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
  /** C25d：影厅筛选，空串 = 全部 */
  const [hallFilter, setHallFilter] = useState("");
  /** C25d：今日三张卡片（口径由服务器给） */
  const [stats, setStats] = useState<CinemaStats | null>(null);
  const [showtimes, setShowtimes] = useState<ShowtimeRow[]>([]);
  const [orders, setOrders] = useState<TicketOrderRow[]>([]);
  const [films, setFilms] = useState<FilmRow[]>([]);
  const [halls, setHalls] = useState<HallRow[]>([]);
  const [cinemaName, setCinemaName] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const [newFilmTitle, setNewFilmTitle] = useState("");
  const [newFilmDuration, setNewFilmDuration] = useState("100");
  const [newFilmRating, setNewFilmRating] = useState("建议 13 岁以上（演示）");

  const [showFilmId, setShowFilmId] = useState("");
  const [showHallId, setShowHallId] = useState("");
  const [showStartsAt, setShowStartsAt] = useState("");
  const [showPrice, setShowPrice] = useState("4500");
  const [showLanguage, setShowLanguage] = useState("mandarin");
  const [showFormat, setShowFormat] = useState("2D");

  const [pickupCode, setPickupCode] = useState("");
  const [checkinView, setCheckinView] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    const stored = readStoredToken();
    if (stored) {
      setToken(stored);
      setAuthNeeded(false);
    }
  }, []);

  const load = useCallback(
    async (currentToken: string, ymd: string, hallFilter?: string) => {
    try {
      // C25d：按影厅筛选（后端只加 hall_id 查询参数）
      const hallQuery = hallFilter ? `&hall_id=${encodeURIComponent(hallFilter)}` : "";
      const [showsRes, ordersRes, filmsRes, hallsRes, statsRes] = await Promise.all([
        fetch(`/api/admin/cinema/showtimes?date=${encodeURIComponent(ymd)}${hallQuery}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
        fetch(`/api/admin/cinema/ticket-orders?date=${encodeURIComponent(ymd)}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
        fetch(`/api/admin/cinema/films`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
        fetch(`/api/admin/cinema/halls`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
        // C25d：今日三张卡片
        fetch(`/api/admin/cinema/stats?date=${encodeURIComponent(ymd)}`, {
          headers: { Authorization: `Bearer ${currentToken}` },
        }),
      ]);

      if (
        showsRes.status === 401 ||
        ordersRes.status === 401 ||
        filmsRes.status === 401 ||
        hallsRes.status === 401 ||
        statsRes.status === 401
      ) {
        clearStoredToken();
        setToken(null);
        setAuthNeeded(true);
        setErrorMessage("口令错误或已失效，请重新输入");
        return;
      }
      if (!showsRes.ok || !ordersRes.ok || !filmsRes.ok || !hallsRes.ok) {
        setErrorMessage("加载影院数据失败");
        return;
      }

      const showsBody = (await showsRes.json()) as {
        cinema_name?: string | null;
        showtimes?: ShowtimeRow[];
      };
      const ordersBody = (await ordersRes.json()) as { ticket_orders?: TicketOrderRow[] };
      const filmsBody = (await filmsRes.json()) as { films?: FilmRow[] };
      const hallsBody = (await hallsRes.json()) as { halls?: HallRow[] };
      const statsBody = statsRes.ok
        ? ((await statsRes.json()) as CinemaStats)
        : null;

      setCinemaName(showsBody.cinema_name ?? null);
      setShowtimes(Array.isArray(showsBody.showtimes) ? showsBody.showtimes : []);
      setOrders(Array.isArray(ordersBody.ticket_orders) ? ordersBody.ticket_orders : []);
      const filmRows = Array.isArray(filmsBody.films) ? filmsBody.films : [];
      setFilms(filmRows);
      const hallRows = Array.isArray(hallsBody.halls) ? hallsBody.halls : [];
      setHalls(hallRows);
      setShowFilmId((prev) => prev || filmRows[0]?.id || "");
      setShowHallId((prev) => prev || hallRows[0]?.id || "");
      setStats(statsBody);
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
    // C25d：影厅筛选变化时重新拉（后端按 hall_id 过滤）
    void load(token, date, hallFilter || undefined);
  }, [token, date, hallFilter, load]);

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
      await load(token, date, hallFilter || undefined);
    }
  }

  async function refundIssued(id: string) {
    if (!token) return;
    const response = await fetch(`/api/admin/cinema/ticket-orders/${id}/refund`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.ok) {
      setInfoMessage("已退票（座位释放）");
      await load(token, date, hallFilter || undefined);
    } else {
      const body = (await response.json()) as { error?: string };
      setErrorMessage(body.error ?? "退票失败");
    }
  }

  async function createFilm(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    setInfoMessage(null);
    const response = await fetch(`/api/admin/cinema/films`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: newFilmTitle.trim(),
        duration_minutes: Number(newFilmDuration),
        rating_note: newFilmRating.trim(),
      }),
    });
    if (!response.ok) {
      setErrorMessage("新增影片失败");
      return;
    }
    setNewFilmTitle("");
    setInfoMessage("影片已新增");
    await load(token, date, hallFilter || undefined);
  }

  async function delistFilm(id: string) {
    if (!token) return;
    const response = await fetch(`/api/admin/cinema/films/${id}/delist`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.ok) {
      setInfoMessage("影片已下架（未真删）");
      await load(token, date, hallFilter || undefined);
    }
  }

  async function createShowtime(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    setInfoMessage(null);
    setErrorMessage(null);
    const starts = showStartsAt.trim();
    const iso = starts.includes("T") ? new Date(starts).toISOString() : starts;
    const response = await fetch(`/api/admin/cinema/showtimes`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        film_id: showFilmId,
        hall_id: showHallId,
        starts_at: iso,
        price_cents: Number(showPrice),
        language: showLanguage,
        format: showFormat,
      }),
    });
    const body = (await response.json()) as {
      error?: string;
      message?: string;
      ends_at?: string;
    };
    if (!response.ok) {
      setErrorMessage(body.message ?? body.error ?? "排片失败");
      return;
    }
    setInfoMessage(
      body.ends_at ? `排片成功，散场 ${new Date(body.ends_at).toLocaleString()}` : "排片成功",
    );
    await load(token, date, hallFilter || undefined);
  }

  async function lookupCheckin(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    setCheckinView(null);
    const response = await fetch(
      `/api/admin/cinema/checkin?pickup_code=${encodeURIComponent(pickupCode.trim())}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const body = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      setErrorMessage(String(body.message ?? body.error ?? "查票失败"));
      return;
    }
    setCheckinView(body);
    setErrorMessage(null);
  }

  async function confirmCheckin() {
    if (!token) return;
    const response = await fetch(`/api/admin/cinema/checkin`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pickup_code: pickupCode.trim() }),
    });
    const body = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      setErrorMessage(String(body.message ?? body.error ?? "核销失败"));
      return;
    }
    setInfoMessage(`核销成功 ${String(body.checked_in_at ?? "")}`);
    setCheckinView(null);
    await load(token, date, hallFilter || undefined);
  }

  async function stopSale(id: string) {
    if (!token) return;
    const response = await fetch(`/api/admin/cinema/showtimes/${id}/stop-sale`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.ok) {
      setInfoMessage("已停售");
      await load(token, date, hallFilter || undefined);
    } else {
      const body = (await response.json()) as { message?: string; error?: string };
      setErrorMessage(body.message ?? body.error ?? "停售失败");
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
      {infoMessage ? <p className="text-sm text-emerald-400">{infoMessage}</p> : null}

      <section className="space-y-3">
        <h2 className="text-lg">影片</h2>
        <form onSubmit={createFilm} className="flex flex-wrap items-end gap-2 text-sm">
          <label>
            片名
            <input
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={newFilmTitle}
              onChange={(e) => setNewFilmTitle(e.target.value)}
              required
            />
          </label>
          <label>
            片长(分)
            <input
              className="ml-1 w-20 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={newFilmDuration}
              onChange={(e) => setNewFilmDuration(e.target.value)}
              required
            />
          </label>
          <label>
            分级
            <input
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={newFilmRating}
              onChange={(e) => setNewFilmRating(e.target.value)}
            />
          </label>
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1 text-zinc-900">
            新增
          </button>
        </form>
        <ul className="space-y-1 text-sm">
          {films.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-3 border-t border-zinc-800 py-2">
              <span>
                {f.title} · {f.duration_minutes} 分 · {f.rating_note || "无分级"}
                {!f.is_showing ? <span className="ml-2 text-amber-400">已下架</span> : null}
              </span>
              {f.is_showing ? (
                <button
                  type="button"
                  className="text-amber-300 underline"
                  onClick={() => void delistFilm(f.id)}
                >
                  下架
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg">排片</h2>
        <form onSubmit={createShowtime} className="flex flex-wrap items-end gap-2 text-sm">
          <label>
            影片
            <select
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={showFilmId}
              onChange={(e) => setShowFilmId(e.target.value)}
            >
              {films
                .filter((f) => f.is_showing)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
            </select>
          </label>
          <label>
            影厅
            <select
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={showHallId}
              onChange={(e) => setShowHallId(e.target.value)}
            >
              {halls.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}（{h.supported_formats.join("/")}）
                </option>
              ))}
            </select>
          </label>
          <label>
            开场(本地)
            <input
              type="datetime-local"
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={showStartsAt}
              onChange={(e) => setShowStartsAt(e.target.value)}
              required
            />
          </label>
          <label>
            票价(分)
            <input
              className="ml-1 w-24 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={showPrice}
              onChange={(e) => setShowPrice(e.target.value)}
              required
            />
          </label>
          <label>
            语言
            <select
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={showLanguage}
              onChange={(e) => setShowLanguage(e.target.value)}
            >
              <option value="mandarin">国语</option>
              <option value="original">原声</option>
            </select>
          </label>
          <label>
            规格
            <select
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1"
              value={showFormat}
              onChange={(e) => setShowFormat(e.target.value)}
            >
              <option value="2D">2D</option>
              <option value="3D">3D</option>
              <option value="IMAX">IMAX</option>
            </select>
          </label>
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1 text-zinc-900">
            排一场
          </button>
        </form>
      </section>

      {/* C25d：数字卡片（口径由服务器给，页面照抄显示） */}
      <section className="space-y-2">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded border border-zinc-800 p-3">
            <p className="text-xs text-zinc-400">今日售票</p>
            <p className="text-2xl font-semibold">{stats?.sold_tickets ?? "—"}</p>
          </div>
          <div className="rounded border border-zinc-800 p-3">
            <p className="text-xs text-zinc-400">今日票房</p>
            <p className="text-2xl font-semibold">
              {stats ? `¥${(stats.revenue_cents / 100).toFixed(0)}` : "—"}
            </p>
          </div>
          <div className="rounded border border-zinc-800 p-3">
            <p className="text-xs text-zinc-400">今日检票</p>
            <p className="text-2xl font-semibold">{stats?.checked_in ?? "—"}</p>
          </div>
        </div>
        <p className="text-xs text-zinc-500">
          口径：{stats?.basis?.sales ?? "按出票日期，已出票且未退"}
          ；{stats?.basis?.checkin ?? "按检票时间"}
          （北京时间当天）
        </p>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg">场次（售出 / 锁定 / 剩余）</h2>
          {/* C25d：按影厅筛选 */}
          <label className="text-xs text-zinc-400">
            影厅{" "}
            <select
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-sm"
              value={hallFilter}
              onChange={(e) => setHallFilter(e.target.value)}
            >
              <option value="">全部</option>
              {halls.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <table className="w-full text-left text-sm">
          <thead className="text-zinc-400">
            <tr>
              <th className="py-1">开场</th>
              <th>散场</th>
              <th>影片</th>
              <th>影厅</th>
              <th>版本</th>
              <th>售出</th>
              <th>锁定</th>
              <th>剩余</th>
              {/* C25d：上座率与营业额 */}
              <th>上座率</th>
              <th>营业额</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {showtimes.map((row) => (
              <tr key={row.id} className="border-t border-zinc-800">
                <td className="py-2">{new Date(row.starts_at).toLocaleString()}</td>
                <td>{row.ends_at ? new Date(row.ends_at).toLocaleString() : "—"}</td>
                <td>
                  {row.film_title}
                  {!row.is_on_sale ? (
                    <span className="ml-1 text-xs text-amber-400">停售</span>
                  ) : null}
                </td>
                <td>{row.hall_name}</td>
                <td>
                  {row.language ?? "—"}/{row.format ?? "—"}
                </td>
                <td>{row.sold}</td>
                <td>{row.held}</td>
                <td>{row.remaining}</td>
                {/* 可售为 0 时服务器给 null，这里显示「—」而不是 0% */}
                <td>
                  {row.occupancy_rate === null || row.occupancy_rate === undefined
                    ? "—"
                    : `${(row.occupancy_rate * 100).toFixed(0)}%`}
                </td>
                <td>
                  {row.revenue_cents === undefined
                    ? "—"
                    : `¥${(row.revenue_cents / 100).toFixed(0)}`}
                </td>
                <td>
                  {row.is_on_sale ? (
                    <button
                      type="button"
                      className="text-amber-300 underline"
                      onClick={() => void stopSale(row.id)}
                    >
                      停售
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
            {showtimes.length === 0 ? (
              <tr>
                <td colSpan={11} className="py-3 text-zinc-500">
                  当日无场次
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      {/* C25d：排片一览（按厅横排的时间轴，纯 CSS 绝对定位） */}
      <CinemaTimeline showtimes={showtimes} />

      <section className="space-y-3">
        <h2 className="text-lg">检票</h2>
        <form onSubmit={lookupCheckin} className="flex flex-wrap items-end gap-2 text-sm">
          <label>
            取票码
            <input
              className="ml-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono tracking-widest"
              value={pickupCode}
              onChange={(e) => setPickupCode(e.target.value)}
              placeholder="6 位数字"
              maxLength={6}
              required
            />
          </label>
          <button type="submit" className="rounded bg-zinc-100 px-3 py-1 text-zinc-900">
            查询
          </button>
        </form>
        {checkinView ? (
          <div className="space-y-2 rounded border border-zinc-700 p-3 text-sm">
            <p>
              {String(checkinView.film_title)} · {String(checkinView.hall_name)} ·{" "}
              {new Date(String(checkinView.starts_at)).toLocaleString()}
            </p>
            <p>座位：{Array.isArray(checkinView.seats) ? checkinView.seats.join(", ") : ""}</p>
            {checkinView.id_check_required ? (
              <p className="font-semibold text-amber-300">查证件（学生/儿童票）</p>
            ) : null}
            {checkinView.checked_in_at ? (
              <p className="text-amber-300">已检过（{String(checkinView.checked_in_at)}）</p>
            ) : (
              <button
                type="button"
                className="rounded bg-emerald-500 px-3 py-1 text-zinc-900"
                onClick={() => void confirmCheckin()}
              >
                核销
              </button>
            )}
          </div>
        ) : null}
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
                <td className="py-2">{row.status_label ?? row.payment_label ?? row.status}</td>
                <td>
                  {row.film_title} · {row.hall_name}
                  <br />
                  <span className="text-xs text-zinc-400">
                    {new Date(row.starts_at).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}
                  </span>
                </td>
                <td>{row.seats.join(", ")}</td>
                <td>{row.contact_name}</td>
                <td>{row.contact_phone}</td>
                <td>
                  <code className="text-xs">{row.source_client_id?.slice(0, 8) ?? "—"}</code>
                </td>
                <td className="space-x-2">
                  {row.status === "issued" ? (
                    <>
                      <button
                        type="button"
                        className="text-amber-300 underline"
                        onClick={() => void cancelIssued(row.id)}
                      >
                        取消出票
                      </button>
                      <button
                        type="button"
                        className="text-rose-300 underline"
                        onClick={() => void refundIssued(row.id)}
                      >
                        退票
                      </button>
                    </>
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

/**
 * C25d：排片一览 —— 按厅横排的时间轴。
 *
 * 纯 CSS 绝对定位（不引图表库）：横轴 = 当天 10:00–24:00，
 * 块宽 = 散场 + 清场（服务器给的 occupies_until，与撞场判断同一个区间）。
 *
 * 重叠的块标红 —— **只是显示**：撞场真正挡住的地方是 cinema-scheduling.ts，
 * 前端不重新实现一遍撞场规则。
 */
function CinemaTimeline({ showtimes }: { showtimes: ShowtimeRow[] }) {
  const DAY_START_HOUR = 10;
  const DAY_END_HOUR = 24;
  const totalMinutes = (DAY_END_HOUR - DAY_START_HOUR) * 60;

  // 北京时间当天第几分钟（与 server 端 beijing 时间口径一致）
  function minuteOfDay(iso: string): number {
    const d = new Date(new Date(iso).getTime() + 8 * 60 * 60 * 1000);
    return d.getUTCHours() * 60 + d.getUTCMinutes();
  }

  const byHall = new Map<string, ShowtimeRow[]>();
  for (const row of showtimes) {
    const key = row.hall_id ?? row.hall_name;
    const arr = byHall.get(key) ?? [];
    arr.push(row);
    byHall.set(key, arr);
  }
  if (byHall.size === 0) {
    return null;
  }

  return (
    <section className="space-y-3">
      <h2 className="text-lg">排片一览</h2>
      <p className="text-xs text-zinc-500">
        横轴 {DAY_START_HOUR}:00–{DAY_END_HOUR}:00，块宽含映前广告与清场；红色表示时段重叠
        （撞场由服务器挡，这里只显示）
      </p>
      {[...byHall.entries()].map(([hallKey, rows]) => {
        // 同一厅内两两判断区间是否重叠（半开区间：首尾相接不算撞）
        const overlapping = new Set<string>();
        for (let i = 0; i < rows.length; i += 1) {
          for (let j = i + 1; j < rows.length; j += 1) {
            const a = rows[i]!;
            const b = rows[j]!;
            const aEnd = new Date(a.occupies_until ?? a.ends_at ?? a.starts_at).getTime();
            const bStart = new Date(b.starts_at).getTime();
            const bEnd = new Date(b.occupies_until ?? b.ends_at ?? b.starts_at).getTime();
            const aStart = new Date(a.starts_at).getTime();
            if (aStart < bEnd && bStart < aEnd) {
              overlapping.add(a.id);
              overlapping.add(b.id);
            }
          }
        }
        return (
          <div key={hallKey}>
            <p className="mb-1 text-xs text-zinc-400">{rows[0]?.hall_name ?? hallKey}</p>
            <div className="relative h-9 rounded border border-zinc-800">
              {/* 整点刻度 */}
              {Array.from({ length: DAY_END_HOUR - DAY_START_HOUR + 1 }, (_, i) => {
                const hour = DAY_START_HOUR + i;
                if (hour > DAY_END_HOUR) return null;
                return (
                  <span
                    key={hour}
                    className="absolute top-0 bottom-0 border-l border-zinc-800 text-[10px] text-zinc-600"
                    style={{ left: `${((hour - DAY_START_HOUR) * 60 / totalMinutes) * 100}%` }}
                  >
                    <span className="pl-0.5">{hour}:00</span>
                  </span>
                );
              })}
              {rows.map((row) => {
                const startMin = Math.max(0, minuteOfDay(row.starts_at) - DAY_START_HOUR * 60);
                const endIso = row.occupies_until ?? row.ends_at ?? row.starts_at;
                const endMin = Math.min(
                  totalMinutes,
                  Math.max(startMin + 30, minuteOfDay(endIso) - DAY_START_HOUR * 60),
                );
                const widthPct = ((endMin - startMin) / totalMinutes) * 100;
                const isBad = overlapping.has(row.id);
                return (
                  <span
                    key={row.id}
                    title={`${row.film_title} · ${row.hall_name}`}
                    className={`absolute top-1 bottom-1 overflow-hidden rounded px-1 text-[10px] leading-tight ${
                      isBad
                        ? "bg-red-500/80 text-white"
                        : row.is_on_sale
                          ? "bg-zinc-700 text-zinc-100"
                          : "bg-zinc-800 text-zinc-400"
                    }`}
                    style={{ left: `${(startMin / totalMinutes) * 100}%`, width: `${widthPct}%` }}
                  >
                    {row.film_title}
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}

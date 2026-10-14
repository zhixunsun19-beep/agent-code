"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Cinema = {
  id: string;
  name: string;
  address: string;
  description: string;
  cover_image: string | null;
  is_open: boolean;
};

type Showtime = {
  id: string;
  hall_id: string;
  hall_name: string;
  starts_at: string;
  ends_at: string;
  language: string;
  format: string;
  from_price_cents: number;
  prices_by_ticket_type: Record<string, number>;
  seats_left: number | null;
  sale_state: "on_sale" | "started" | "stopped";
  sale_reason: string | null;
};

type Film = {
  id: string;
  title: string;
  duration_minutes: number;
  rating_note: string;
  genre_tags: string[];
  poster_image: string | null;
  showtimes: Showtime[];
};

type FilmsResponse = {
  date: string;
  films: Film[];
};

const LANGUAGE_ZH: Record<string, string> = {
  mandarin: "国语",
  original: "原声",
};

/** 分 → 元，只做显示；真实金额由服务器算 */
function yuan(cents: number): string {
  return `¥${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** 开场时间 HH:mm（北京时间） */
function startHm(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 8 * 60 * 60 * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** 没海报时：片名首字 + 按片名算的稳定主色（纯 CSS，不依赖图片） */
function fallbackColor(title: string): string {
  let hash = 0;
  for (const ch of title) hash = (hash * 31 + ch.codePointAt(0)!) % 360;
  return `hsl(${hash}, 45%, 32%)`;
}

function firstChar(title: string): string {
  return title.trim().slice(0, 1) || "影";
}

/** 今天 / 明天 / 后天，用浏览器本地日历日拼（服务器只认 YYYY-MM-DD） */
function ymdOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

const DAY_TABS = [
  { label: "今天", offset: 0 },
  { label: "明天", offset: 1 },
  { label: "后天", offset: 2 },
] as const;

function dayHint(offset: number): string {
  if (offset === 0) return "";
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getMonth() + 1}月${d.getDate()}日 周${"日一二三四五六"[d.getDay()]}`;
}

export function CinemaHomeClient({ cinemaId }: { cinemaId: string }) {
  const [cinema, setCinema] = useState<Cinema | null>(null);
  const [date, setDate] = useState(() => ymdOffset(0));
  const [films, setFilms] = useState<Film[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openFilmId, setOpenFilmId] = useState<string | null>(null);

  useEffect(() => {
    void fetch(`/api/personal/cinema/${encodeURIComponent(cinemaId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: Cinema) => setCinema(body))
      .catch(() => setError("读不到影院信息"));
  }, [cinemaId]);

  useEffect(() => {
    setFilms(null);
    void fetch(
      `/api/personal/cinema/${encodeURIComponent(cinemaId)}/films?date=${encodeURIComponent(date)}`,
      { cache: "no-store" },
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: FilmsResponse) => setFilms(body.films ?? []))
      .catch(() => setError("读不到当天场次"));
  }, [cinemaId, date]);

  return (
    <div className="flex flex-col gap-4">
      <Link href="/" className="text-sm text-slate-500">
        ← 返回
      </Link>

      {/* 影院头图 + 地址 */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {cinema?.cover_image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cinema.cover_image} alt="" className="h-40 w-full object-cover" />
        ) : (
          <div
            className="flex h-28 w-full items-end justify-start p-4 text-2xl font-bold text-white/90"
            style={{ background: fallbackColor(cinema?.name ?? "影院") }}
          >
            {firstChar(cinema?.name ?? "影院")}
          </div>
        )}
        <div className="flex flex-col gap-1 p-4">
          <h1 className="text-lg font-semibold">{cinema?.name ?? "影院"}</h1>
          <p className="text-sm text-slate-600">{cinema?.address ?? ""}</p>
          {cinema && !cinema.is_open ? (
            <p className="text-xs text-amber-700">影院当前暂停营业</p>
          ) : null}
        </div>
      </section>

      {/* 日期横条 */}
      <nav className="flex gap-2" aria-label="选择日期">
        {DAY_TABS.map((tab) => {
          const ymd = ymdOffset(tab.offset);
          const active = ymd === date;
          return (
            <button
              key={tab.label}
              type="button"
              onClick={() => setDate(ymd)}
              aria-current={active ? "date" : undefined}
              className={`flex-1 rounded-lg border px-2 py-2 text-center text-sm ${
                active
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700"
              }`}
            >
              <span className="block font-medium">{tab.label}</span>
              <span className="block text-xs opacity-70">{dayHint(tab.offset)}</span>
            </button>
          );
        })}
      </nav>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {!error && films === null ? <p className="text-sm text-slate-500">正在读场次…</p> : null}
      {films && films.length === 0 ? (
        <p className="text-sm text-slate-500">这天没有场次，换一天看看。</p>
      ) : null}

      {/* 影片卡片 + 当天场次 */}
      {films?.map((film) => {
        const open = openFilmId === film.id;
        return (
          <section key={film.id} className="rounded-xl border border-slate-200 bg-white">
            <button
              type="button"
              onClick={() => setOpenFilmId(open ? null : film.id)}
              aria-expanded={open}
              className="flex w-full items-center gap-3 p-3 text-left"
            >
              <span
                className="flex h-16 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md text-xl font-bold text-white/90"
                style={{ background: fallbackColor(film.title) }}
              >
                {film.poster_image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={film.poster_image} alt="" className="h-full w-full object-cover" />
                ) : (
                  firstChar(film.title)
                )}
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="font-medium">{film.title}</span>
                <span className="text-xs text-slate-500">
                  {film.duration_minutes} 分钟
                  {film.rating_note ? ` · ${film.rating_note}` : ""}
                  {film.genre_tags.length > 0 ? ` · ${film.genre_tags.join("/")}` : ""}
                </span>
                <span className="text-xs text-slate-400">
                  {film.showtimes.length} 场 · {open ? "收起" : "看场次"}
                </span>
              </span>
            </button>

            {open ? (
              <ul className="flex flex-col gap-2 border-t border-slate-100 p-3">
                {film.showtimes.map((show) => {
                  const buyable = show.sale_state === "on_sale" && (show.seats_left ?? 0) > 0;
                  return (
                    <li key={show.id}>
                      {buyable ? (
                        <Link
                          href={`/cinema/showtime/${show.id}`}
                          className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 hover:bg-slate-50"
                        >
                          <span className="flex flex-col text-sm">
                            <span className="font-medium">
                              {startHm(show.starts_at)} · {show.hall_name}
                            </span>
                            <span className="text-xs text-slate-500">
                              {show.format} · {LANGUAGE_ZH[show.language] ?? show.language} · 剩{" "}
                              {show.seats_left} 座
                            </span>
                          </span>
                          <span className="text-sm font-semibold">
                            {yuan(show.from_price_cents)} 起
                          </span>
                        </Link>
                      ) : (
                        <div
                          aria-disabled="true"
                          className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-slate-400"
                        >
                          <span className="flex flex-col text-sm">
                            <span className="font-medium">
                              {startHm(show.starts_at)} · {show.hall_name}
                            </span>
                            <span className="text-xs">
                              {show.format} ·{" "}
                              {show.sale_reason ??
                                (show.seats_left === 0 ? "已售完" : "不可选")}
                            </span>
                          </span>
                          <span className="text-sm">{yuan(show.from_price_cents)} 起</span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        );
      })}

      <p className="pb-4 text-xs text-slate-400">演示数据，票价由服务器计算，不收真钱。</p>
    </div>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

type Seat = {
  row: string;
  col: number;
  label: string;
  status: "available" | "sold" | "held" | "blocked";
  kind: "standard" | "couple" | "accessible" | "blocked";
  locked_by_me: boolean;
};

type SeatMap = {
  showtime_id: string;
  cinema_id: string;
  film_title: string;
  hall_name: string;
  starts_at: string;
  row_count: number;
  seats_per_row: number;
  available_count: number;
  from_price_cents: number;
  prices_by_ticket_type: Record<string, number>;
  expires_in_seconds: number;
  sale_state: "on_sale" | "started" | "stopped";
  sale_reason: string | null;
  seats: Seat[];
};

type HoldResult = {
  order_id: string;
  total_cents: number;
  expires_in_seconds: number;
  error?: string;
  message?: string;
};

function yuan(cents: number): string {
  return `¥${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

function hm(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 8 * 60 * 60 * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function mmss(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** 座位配色：可选 / 我锁着 / 别人锁着 / 已售 / 不可售 */
function seatClass(seat: Seat, selected: boolean): string {
  if (seat.status === "blocked") return "bg-slate-200 text-slate-400 border-slate-200";
  if (seat.locked_by_me) return "bg-amber-400 border-amber-500 text-amber-950";
  if (seat.status === "sold") return "bg-slate-700 border-slate-700 text-slate-300";
  if (seat.status === "held") return "bg-orange-200 border-orange-300 text-orange-900";
  if (selected) return "bg-emerald-600 border-emerald-700 text-white";
  return "bg-white border-slate-300 text-slate-700 hover:bg-slate-100";
}

const LEGEND: Array<{ label: string; cls: string }> = [
  { label: "可选", cls: "bg-white border-slate-300" },
  { label: "已选", cls: "bg-emerald-600 border-emerald-700" },
  { label: "我锁着的", cls: "bg-amber-400 border-amber-500" },
  { label: "别人锁着", cls: "bg-orange-200 border-orange-300" },
  { label: "已售", cls: "bg-slate-700 border-slate-700" },
  { label: "不可售", cls: "bg-slate-200 border-slate-200" },
  { label: "情侣座", cls: "bg-pink-100 border-pink-400" },
  { label: "无障碍座", cls: "bg-sky-100 border-sky-400" },
];

export function ShowtimeSeatClient({ showtimeId }: { showtimeId: string }) {
  const router = useRouter();
  const [map, setMap] = useState<SeatMap | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  /** 倒计时剩余秒数；服务器 expires_in_seconds 为准 */
  const [remain, setRemain] = useState<number | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(
      `/api/personal/cinema/showtimes/${encodeURIComponent(showtimeId)}/seats`,
      { cache: "no-store" },
    );
    if (!res.ok) {
      setError(res.status === 404 ? "这场不存在或已下架" : "读不到座位图");
      return;
    }
    const body = (await res.json()) as SeatMap;
    setMap(body);
    // 服务器算的 10 分钟有效期；倒计时以服务器返回值为准
    setRemain(body.expires_in_seconds);
  }, [showtimeId]);

  useEffect(() => {
    void load();
  }, [load]);

  // 倒计时归零 → 提示超时并刷新座位图（服务器端是懒过期，刷新后座位回到可选）
  useEffect(() => {
    if (remain === null) return;
    if (remain <= 0) {
      setError("锁座已超时，请重新选座");
      setSelected([]);
      void load();
      setRemain(null);
      return;
    }
    const timer = setTimeout(() => setRemain((v) => (v === null ? null : v - 1)), 1000);
    return () => clearTimeout(timer);
  }, [remain, load]);

  const rows = useMemo(() => {
    if (!map) return [] as Seat[][];
    const grouped = new Map<string, Seat[]>();
    for (const seat of map.seats) {
      const arr = grouped.get(seat.row) ?? [];
      arr.push(seat);
      grouped.set(seat.row, arr);
    }
    return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) =>
      v.sort((x, y) => x.col - y.col),
    );
  }, [map]);

  function toggle(seat: Seat) {
    if (seat.status !== "available") return;
    setSelected((prev) =>
      prev.includes(seat.label) ? prev.filter((s) => s !== seat.label) : [...prev, seat.label],
    );
  }

  /** 锁座：只传座位，绝不传任何价格字段（服务器也不接受） */
  async function hold() {
    if (selected.length === 0 || holding) return;
    setHolding(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/personal/cinema/showtimes/${encodeURIComponent(showtimeId)}/hold`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ seats: selected }),
        },
      );
      const body = (await res.json()) as HoldResult;
      if (!res.ok) {
        // 服务器给的中文原因直接显示：情侣座要成对、会留孤座、被别人锁了、资料没填…
        setError(body.message ?? body.error ?? "锁座失败，请重试");
        await load();
        setSelected([]);
        return;
      }
      // 锁座成功 → 建付款单 → 跳现有付款页（不新做付款页），本人点确认才出票
      const pay = await fetch("/api/personal/ticket-payments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket_order_id: body.order_id }),
      });
      if (!pay.ok) {
        setError("锁座成功，但建付款单失败，请到「我的票」里继续");
        return;
      }
      const payBody = (await pay.json()) as { pay_url?: string };
      router.push(payBody.pay_url ?? `/pay/${body.order_id}`);
    } catch {
      setError("网络断了，请重试");
    } finally {
      setHolding(false);
    }
  }

  if (error && !map) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-red-600">{error}</p>
        <button type="button" className="text-sm underline" onClick={() => void load()}>
          重试
        </button>
      </div>
    );
  }
  if (!map) {
    return <p className="text-sm text-slate-500">正在读座位图…</p>;
  }

  const buyable = map.sale_state === "on_sale";
  const estimated = map.from_price_cents * Math.max(1, selected.length);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold">{map.film_title}</h1>
        <p className="text-sm text-slate-600">
          {hm(map.starts_at)} · {map.hall_name}
        </p>
        <p className="text-xs text-slate-500">剩 {map.available_count} 座 · {yuan(map.from_price_cents)} 起</p>
      </div>

      {!buyable ? (
        <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600">
          {map.sale_reason ?? "这场不能选了"}
        </p>
      ) : null}

      {/* 屏幕（银幕）在上方 */}
      <div className="rounded-lg bg-slate-800 py-1 text-center text-xs text-slate-300">银幕</div>

      {/* 座位网格：普通 div，不用座位图组件库 */}
      <div className="flex flex-col gap-1">
        {rows.map((row) => (
          <div key={row[0]?.row ?? ""} className="flex items-center gap-1">
            <span className="w-4 shrink-0 text-center text-xs text-slate-400">{row[0]?.row}</span>
            <div className="flex flex-wrap gap-1">
              {row.map((seat) => {
                const isSelected = selected.includes(seat.label);
                const disabled = seat.status !== "available";
                return (
                  <button
                    key={seat.label}
                    type="button"
                    onClick={() => toggle(seat)}
                    disabled={disabled}
                    aria-pressed={isSelected}
                    aria-label={`${seat.label} ${seat.locked_by_me ? "我锁着" : seat.status}`}
                    title={seat.label}
                    className={`h-7 w-7 rounded border text-[10px] ${seatClass(seat, isSelected)} ${
                      seat.kind === "couple" ? "ring-1 ring-pink-400" : ""
                    } ${seat.kind === "accessible" ? "ring-1 ring-sky-400" : ""} ${
                      disabled ? "cursor-not-allowed" : ""
                    }`}
                  >
                    {seat.col}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* 图例 */}
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
        {LEGEND.map((item) => (
          <li key={item.label} className="flex items-center gap-1">
            <span className={`inline-block h-3 w-3 rounded border ${item.cls}`} />
            {item.label}
          </li>
        ))}
      </ul>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {/* 已锁座时的倒计时 */}
      {remain !== null && remain > 0 ? (
        <p className="text-sm text-amber-700">锁座倒计时 {mmss(remain)}，超时座位会自动释放</p>
      ) : null}

      <div className="sticky bottom-0 flex items-center gap-3 border-t border-slate-200 bg-white py-3">
        <div className="flex flex-col text-sm">
          <span>
            已选 {selected.length} 座
            {selected.length > 0 ? `（${selected.join("、")}）` : ""}
          </span>
          <span className="text-xs text-slate-500">
            {selected.length > 0 ? `约 ${yuan(estimated)}（最终以服务器为准）` : "点座位选，最多 6 个"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void hold()}
          disabled={!buyable || selected.length === 0 || holding}
          className="ml-auto rounded-lg bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-40"
        >
          {holding ? "锁座中…" : "去付款"}
        </button>
      </div>

      <p className="pb-4 text-xs text-slate-400">演示数据，用虚拟币付款，不收真钱。</p>
    </div>
  );
}
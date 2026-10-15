"use client";

import { useEffect, useState } from "react";

import {
  formatBeijingChinese,
  ticketStatusTone,
  ticketStatusToZh,
  yuanLabel,
} from "../lib/statusZh";

type Ticket = {
  order_id: string;
  status: string;
  film_title: string;
  cinema_name: string;
  hall_name: string;
  starts_at: string;
  seats: string[];
  seat_count: number;
  total_cents: number;
  pickup_code: string | null;
  checked_in_at: string | null;
  payment_status: string;
  paid_cents: number;
  refund_cents: number;
  pending_action: string | null;
  refund_deadline_at: string;
  refundable: boolean;
  refund_preview_cents: number | null;
};

const TONE_CLASS: Record<string, string> = {
  ok: "bg-emerald-100 text-emerald-800",
  warn: "bg-amber-100 text-amber-800",
  info: "bg-slate-200 text-slate-600",
  done: "bg-sky-100 text-sky-800",
};

/** 5 秒轮询：后台检票后状态自动跟上，不加 websocket */
const POLL_MS = 5000;

export function MyTicketsClient() {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/personal/cinema/tickets", { cache: "no-store" });
        if (!res.ok) {
          if (alive) setError("读不到票");
          return;
        }
        const body = (await res.json()) as { tickets: Ticket[] };
        if (alive) {
          setTickets(body.tickets ?? []);
          setError(null);
        }
      } catch {
        if (alive) setError("网络断了，正在重试…");
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  /**
   * 退票：转调 personal 的退票接口，**不是一键退**。
   *
   * 服务器只发起（写入待确认 + 真人确认令牌），需要顾客去确认页点一下才生效 ——
   * 复用 C19f 的既有规则（手续费/截止时间都没改）。
   *
   * 不带 Authorization —— `/api/*` 由 next.config rewrites 代理到后端，
   * personal 的凭证由后端自己读（personal/routes.ts 的 requireClient）。
   */
  async function requestRefund(orderId: string) {
    setBusy(orderId);
    setError(null);
    try {
      const res = await fetch(`/api/personal/cinema/tickets/${orderId}/refund`, {
        method: "POST",
      });
      const body = (await res.json()) as { confirm_url?: string; error?: string; message?: string };
      if (!res.ok) {
        setError(body.message ?? body.error ?? "退票请求失败");
        return;
      }
      // 服务器要求真人确认：跳到确认页点一下，不在这里直接退
      if (body.confirm_url && typeof window !== "undefined") {
        window.location.href = body.confirm_url;
      }
    } catch {
      setError("网络断了，请重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">我的电影票</h1>
        <p className="text-xs text-slate-500">每 5 秒自动刷新状态</p>
      </header>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {tickets === null && !error ? <p className="text-sm text-slate-500">正在读票…</p> : null}
      {tickets?.length === 0 ? (
        <p className="text-sm text-slate-500">还没有票。先去逛逛影院吧。</p>
      ) : null}

      {tickets?.map((t) => {
        const tone = ticketStatusTone(t.status, {
          checked_in_at: t.checked_in_at,
          payment_status: t.payment_status,
        });
        const label = ticketStatusToZh(t.status, {
          checked_in_at: t.checked_in_at,
          payment_status: t.payment_status,
        });
        return (
          <section key={t.order_id} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-col gap-0.5">
                <h2 className="font-medium">{t.film_title}</h2>
                <p className="text-xs text-slate-500">
                  {t.cinema_name} · {formatBeijingChinese(t.starts_at)} · {t.hall_name}
                </p>
                <p className="text-xs text-slate-500">
                  {t.seats.join("、")} · {yuanLabel(t.total_cents)}
                </p>
              </div>
              <span className={`shrink-0 rounded-full px-2 py-1 text-xs ${TONE_CLASS[tone]}`}>
                {label}
              </span>
            </div>

            {/* 取票码：已出票才有 */}
            {t.pickup_code ? (
              <p className="mt-3 font-mono text-2xl tracking-widest">{t.pickup_code}</p>
            ) : null}

            {/* 待付款：走现有付款页 */}
            {t.status === "issued" && t.payment_status !== "paid_virtual" ? (
              <p className="mt-2 text-xs text-amber-700">还没付钱，付款后会正式出票。</p>
            ) : null}

            {/* 退票：金额和截止时间都是服务器算好的，页面只显示 */}
            {t.status === "issued" && !t.checked_in_at ? (
              t.refundable ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => void requestRefund(t.order_id)}
                    disabled={busy === t.order_id}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-40"
                  >
                    {busy === t.order_id ? "处理中…" : "申请退票"}
                  </button>
                  <span className="text-xs text-slate-500">
                    全额退 {t.refund_preview_cents !== null ? yuanLabel(t.refund_preview_cents) : ""}
                    ，需在 {formatBeijingChinese(t.refund_deadline_at)} 前
                  </span>
                </div>
              ) : (
                <p className="mt-3 text-xs text-slate-500">
                  过了退票时间（{formatBeijingChinese(t.refund_deadline_at)}），不能退了。
                </p>
              )
            ) : null}

            {t.status === "refunded" ? (
              <p className="mt-2 text-xs text-slate-500">
                已退票{yuanLabel(t.refund_cents)}（已退回虚拟钱包）。
              </p>
            ) : null}
          </section>
        );
      })}

      <p className="pb-4 text-xs text-slate-400">演示数据，用虚拟币付款，不收真钱。</p>
    </div>
  );
}
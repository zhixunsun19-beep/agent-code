"use client";

import { useCallback, useEffect, useState } from "react";

import {
  formatBeijingDateTime,
  formatBeijingTime,
  formatContact,
  formatYuanCents,
  ticketLoadError,
  ticketStatusZh,
} from "../lib/confirm-format";

type TicketLineItem = {
  seat: string;
  ticket_type: string;
  unit_price_cents: number;
};

export type TicketView = {
  order_id: string;
  status: string;
  cinema_name: string;
  film_title: string;
  hall_name: string;
  starts_at: string | null;
  ends_at?: string | null;
  seats: string[];
  seat_count: number;
  line_items?: TicketLineItem[];
  total_cents: number;
  contact_name: string;
  contact_phone: string;
  note: string;
  pickup_code?: string;
  pickup_qr_data_url?: string;
  confirm_kind?: string;
  pending_action?: string | null;
  action_outcome?: "pending" | "refunded" | "exchanged" | "withdrawn";
  payment_status?: string;
  refund_cents?: number;
};

function ticketTypeLabel(type: string): string {
  if (type === "student") return "学生票";
  if (type === "child") return "儿童票";
  return "普通票";
}

export function TicketConfirmClient({
  token,
  initialData = null,
  initialError = null,
}: {
  token: string;
  initialData?: TicketView | null;
  initialError?: string | null;
}) {
  const [data, setData] = useState<TicketView | null>(initialData);
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/tickets/confirm/${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!response.ok) {
      setError(ticketLoadError(response.status));
      return;
    }
    setData((await response.json()) as TicketView);
    setError(null);
  }, [token]);

  useEffect(() => {
    if (!initialData && !initialError) void load();
  }, [load, initialData, initialError]);

  const kind = data?.confirm_kind ?? data?.pending_action ?? "issue";
  const isRefund = kind === "refund";
  const isExchange = kind === "exchange";

  async function act(action: "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/tickets/confirm/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (response.status === 410) {
        setError("确认已超时，座位已释放，请让助理重新锁座");
        return;
      }
      const body = (await response.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
        pickup_code?: string;
      };
      if (response.status === 409 && body.error === "action_already_done") {
        setMessage("这一步已经处理过了，下面是最新状态");
        await load();
        return;
      }
      if (!response.ok) {
        setMessage("操作失败，请稍后重试");
        return;
      }
      if (isRefund) {
        setMessage(action === "confirm" ? "已退票，座位已释放" : "已撤回退票申请，原票仍然有效");
      } else if (isExchange) {
        setMessage(
          action === "confirm"
            ? body.pickup_code
              ? `改签成功，新取票码 ${body.pickup_code}`
              : "改签成功"
            : "已撤回改签申请，原票仍然有效",
        );
      } else if (body.status === "issued") {
        setMessage(body.pickup_code ? `已出票，取票码 ${body.pickup_code}` : "已出票");
      } else {
        setMessage("已取消，座位已释放");
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
        <h1 className="text-xl font-semibold">电影票确认</h1>
        <p className="mt-4 text-neutral-600">{error}</p>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
        <p className="text-neutral-500">加载中…</p>
      </main>
    );
  }

  const canAct = isRefund || isExchange ? Boolean(data.pending_action) : data.status === "pending_confirm";
  const title = isRefund ? "退票确认" : isExchange ? "改签确认" : "出票确认";
  const startsLabel = formatBeijingDateTime(data.starts_at);
  const endsLabel = formatBeijingTime(data.ends_at);
  const statusLabel =
    data.action_outcome === "withdrawn"
      ? `${ticketStatusZh(data.status)}（申请已撤回）`
      : ticketStatusZh(data.status);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
      <h1 className="text-xl font-semibold">{title}</h1>
      {data.note ? <p className="mt-2 text-sm text-amber-800">{data.note}</p> : null}
      <dl className="mt-6 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">影院</dt>
          <dd>{data.cinema_name || "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">影片</dt>
          <dd>{data.film_title || "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">场次</dt>
          <dd>{startsLabel ? `${startsLabel}${endsLabel ? `–${endsLabel}` : ""}` : "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">影厅</dt>
          <dd>{data.hall_name || "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">座位</dt>
          <dd>{data.seats.join("、")}</dd>
        </div>
        {Array.isArray(data.line_items) && data.line_items.length > 0 ? (
          <div className="space-y-1">
            <dt className="text-neutral-500">票明细</dt>
            <dd className="space-y-1">
              {data.line_items.map((item) => (
                <div key={`${item.seat}-${item.ticket_type}`} className="flex justify-between gap-4">
                  <span>
                    {item.seat} · {ticketTypeLabel(item.ticket_type)}
                    {item.ticket_type === "student" || item.ticket_type === "child"
                      ? "（入场请出示证件）"
                      : ""}
                  </span>
                  <span>{formatYuanCents(item.unit_price_cents)}</span>
                </div>
              ))}
            </dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">{isRefund ? "票款" : "合计"}</dt>
          <dd>
            {formatYuanCents(data.total_cents)}
            {isRefund && data.payment_status !== "paid_virtual" ? "（未付款）" : ""}
          </dd>
        </div>
        {data.refund_cents && data.refund_cents > 0 ? (
          <div className="flex justify-between gap-4">
            <dt className="text-neutral-500">退回</dt>
            <dd>{formatYuanCents(data.refund_cents)}（虚拟币，回到钱包）</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">联系人</dt>
          <dd>{formatContact(data.contact_name, data.contact_phone)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">状态</dt>
          <dd>{statusLabel}</dd>
        </div>
        {data.pickup_code ? (
          <div className="flex justify-between gap-4">
            <dt className="text-neutral-500">取票码</dt>
            <dd className="font-mono text-base tracking-widest">{data.pickup_code}</dd>
          </div>
        ) : null}
        {data.pickup_qr_data_url ? (
          <div className="flex flex-col items-center gap-2 pt-2">
            <dt className="text-neutral-500">取票二维码</dt>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={data.pickup_qr_data_url}
              alt="取票二维码"
              width={180}
              height={180}
              className="rounded border border-neutral-200"
            />
            <p className="text-xs text-neutral-500">仅含取票码，无个人信息</p>
          </div>
        ) : null}
      </dl>

      {message ? <p className="mt-4 text-sm text-emerald-700">{message}</p> : null}

      {canAct ? (
        <div className="mt-8 flex gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("confirm")}
            className="flex-1 rounded bg-neutral-900 px-3 py-2 text-white disabled:opacity-50"
          >
            {isRefund ? "确认退票" : isExchange ? "确认改签" : "确认出票"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("cancel")}
            className="flex-1 rounded border border-neutral-300 px-3 py-2 disabled:opacity-50"
          >
            {isRefund ? "不退了" : isExchange ? "不改了" : "不订了"}
          </button>
        </div>
      ) : null}
    </main>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";

type TicketLineItem = {
  seat: string;
  ticket_type: string;
  unit_price_cents: number;
};

type TicketView = {
  order_id: string;
  status: string;
  cinema_name: string;
  film_title: string;
  hall_name: string;
  starts_at: string;
  ends_at?: string;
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
  pending_action?: string;
};

function statusToZh(status: string): string {
  const map: Record<string, string> = {
    pending_confirm: "等你确认",
    confirmed: "已确认",
    issued: "已出票",
    expired: "已过期",
    cancelled: "已取消",
    refunded: "已退款",
  };
  return map[status] ?? status;
}

function ticketTypeLabel(type: string): string {
  if (type === "student") return "学生票";
  if (type === "child") return "儿童票";
  return "普通票";
}

function formatYuan(cents: number): string {
  return `¥${(cents / 100).toFixed(2)}`;
}

export function TicketConfirmClient({ token }: { token: string }) {
  const [data, setData] = useState<TicketView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/tickets/confirm/${encodeURIComponent(token)}`);
    if (response.status === 404) {
      setError("链接无效或订单不存在");
      return;
    }
    if (response.status === 410) {
      setError("确认已超时，座位已释放，请让助理重新锁座");
      return;
    }
    if (!response.ok) {
      setError("加载失败，请稍后重试");
      return;
    }
    setData((await response.json()) as TicketView);
    setError(null);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: "confirm" | "cancel") {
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
      if (!response.ok) {
        setMessage("操作失败，请稍后重试");
        return;
      }
      const body = (await response.json()) as {
        status?: string;
        pickup_code?: string;
        old_status?: string;
        new_status?: string;
      };
      if (body.status === "issued") {
        setMessage(body.pickup_code ? `已出票，取票码 ${body.pickup_code}` : "已出票");
      } else if (body.status === "refunded" || body.old_status === "refunded") {
        setMessage(body.pickup_code ? `改签成功，新取票码 ${body.pickup_code}` : "已退票，座位已释放");
      } else if (body.new_status === "issued") {
        setMessage(body.pickup_code ? `改签成功，新取票码 ${body.pickup_code}` : "改签成功");
      } else {
        setMessage("已取消");
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
        <h1 className="text-xl font-semibold">出票确认</h1>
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

  const isRefund = data.confirm_kind === "refund" || data.pending_action === "refund";
  const isExchange = data.confirm_kind === "exchange" || data.pending_action === "exchange";
  const canAct = data.status === "pending_confirm" || isRefund || isExchange;
  const title = isRefund ? "退票确认" : isExchange ? "改签确认" : "出票确认";

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-amber-800">演示用：可用虚拟币支付，不是真钱</p>
      <dl className="mt-6 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">影院</dt>
          <dd>{data.cinema_name}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">影片</dt>
          <dd>{data.film_title}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">场次</dt>
          <dd>{new Date(data.starts_at).toLocaleString()}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">影厅</dt>
          <dd>{data.hall_name}</dd>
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
                  <span>{formatYuan(item.unit_price_cents)}</span>
                </div>
              ))}
            </dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">合计</dt>
          <dd>{formatYuan(data.total_cents)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">联系人</dt>
          <dd>
            {data.contact_name}（{data.contact_phone}）
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">状态</dt>
          <dd>{statusToZh(data.status)}</dd>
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
            {isRefund || isExchange ? "不订了" : "不订了"}
          </button>
        </div>
      ) : null}
    </main>
  );
}

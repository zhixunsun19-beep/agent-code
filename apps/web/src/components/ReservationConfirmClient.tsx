"use client";

import { useCallback, useEffect, useState } from "react";

import {
  formatBeijingDateTime,
  formatContact,
  reservationLoadError,
  reservationStatusZh,
} from "../lib/confirm-format";

export type ReservationView = {
  reservation_id: string;
  status: string;
  restaurant_name: string;
  reserved_for: string;
  party_size: number;
  contact_name: string;
  contact_phone: string;
  note: string | null;
  pending_action?: string | null;
  confirm_kind?: string | null;
  action_outcome?: "pending" | "cancelled" | "kept";
};

export function ReservationConfirmClient({
  token,
  initialData = null,
  initialError = null,
}: {
  token: string;
  initialData?: ReservationView | null;
  initialError?: string | null;
}) {
  const [data, setData] = useState<ReservationView | null>(initialData);
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/reservations/confirm/${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    if (!response.ok) {
      setError(reservationLoadError(response.status));
      return;
    }
    setData((await response.json()) as ReservationView);
    setError(null);
  }, [token]);

  useEffect(() => {
    if (!initialData && !initialError) void load();
  }, [load, initialData, initialError]);

  const isCancelAction = data?.confirm_kind === "cancel";

  async function act(action: "confirm" | "cancel") {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/reservations/confirm/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (response.status === 410) {
        setError("确认已超时，请让助理重新发起订位");
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { status?: string; error?: string };
      if (response.status === 409 && body.error === "action_already_done") {
        setMessage("这一步已经处理过了，下面是最新状态");
        await load();
        return;
      }
      if (!response.ok) {
        setMessage("操作失败，请稍后重试");
        return;
      }
      if (isCancelAction) {
        setMessage(body.status === "cancelled" ? "已取消订位" : "已保留订位");
      } else {
        setMessage(body.status === "confirmed" ? "已确认预订" : "已取消");
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
        <h1 className="text-xl font-semibold">订位确认</h1>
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

  const canAct = isCancelAction ? data.pending_action === "cancel" : data.status === "pending_confirm";
  const statusLabel =
    data.action_outcome === "kept" ? "已订好（取消申请已撤回）" : reservationStatusZh(data.status);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
      <h1 className="text-xl font-semibold">{isCancelAction ? "取消订位确认" : "订位确认"}</h1>
      <dl className="mt-6 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">餐厅</dt>
          <dd>{data.restaurant_name || "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">时间</dt>
          <dd>{formatBeijingDateTime(data.reserved_for) || "—"}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">人数</dt>
          <dd>{data.party_size} 人</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">联系人</dt>
          <dd>{formatContact(data.contact_name, data.contact_phone)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">状态</dt>
          <dd>{statusLabel}</dd>
        </div>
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
            {isCancelAction ? "确认取消订位" : "确认预订"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("cancel")}
            className="flex-1 rounded border border-neutral-300 px-3 py-2 disabled:opacity-50"
          >
            {isCancelAction ? "不取消了" : "不订了"}
          </button>
        </div>
      ) : null}
    </main>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";

type ReservationView = {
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
};

export function ReservationConfirmClient({ token }: { token: string }) {
  const [data, setData] = useState<ReservationView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const response = await fetch(`/api/reservations/confirm/${encodeURIComponent(token)}`);
    if (response.status === 404) {
      setError("链接无效或订位不存在");
      return;
    }
    if (response.status === 410) {
      setError("确认已超时，请让助理重新发起订位");
      return;
    }
    if (!response.ok) {
      setError("加载失败，请稍后重试");
      return;
    }
    setData((await response.json()) as ReservationView);
    setError(null);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: "confirm" | "cancel") {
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
      if (!response.ok) {
        setMessage("操作失败，请稍后重试");
        return;
      }
      const body = (await response.json()) as { status: string; pending_action?: string | null };
      if (data?.pending_action === "cancel") {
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

  const isCancelAction = data.pending_action === "cancel";
  const canAct = data.status === "pending_confirm" || isCancelAction;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-10">
      <h1 className="text-xl font-semibold">{isCancelAction ? "取消订位确认" : "订位确认"}</h1>
      <dl className="mt-6 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">餐厅</dt>
          <dd>{data.restaurant_name}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">时间</dt>
          <dd>{new Date(data.reserved_for).toLocaleString()}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">人数</dt>
          <dd>{data.party_size}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">联系人</dt>
          <dd>
            {data.contact_name}（{data.contact_phone}）
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-neutral-500">状态</dt>
          <dd>{data.status}</dd>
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
            {isCancelAction ? "先不取消" : "不订了"}
          </button>
        </div>
      ) : null}
    </main>
  );
}

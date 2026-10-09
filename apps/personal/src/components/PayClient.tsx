"use client";

import { useEffect, useState } from "react";

type Preview = {
  merchant_name: string;
  item_label: string;
  amount_cents: number;
  currency: string;
  balance_cents: number;
  balance_after_cents: number;
  already_paid: boolean;
};

function yuan(cents: number): string {
  const value = cents / 100;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function PayClient({ draftId }: { draftId: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function load() {
    const response = await fetch(`/api/personal/payments/${draftId}`);
    if (!response.ok) {
      setError("找不到这笔付款");
      return;
    }
    const body = (await response.json()) as Preview;
    setPreview(body);
    setDone(body.already_paid);
  }

  useEffect(() => {
    void load();
  }, [draftId]);

  async function confirm() {
    setError(null);
    const response = await fetch(`/api/personal/payments/${draftId}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const body = (await response.json()) as { error?: string; balance_cents?: number };
    if (!response.ok) {
      setError(body.error === "insufficient_balance" ? "余额不够，没有扣款" : "付款失败");
      return;
    }
    setDone(true);
    await load();
  }

  if (!preview) {
    return <p className="text-sm text-neutral-500">{error ?? "加载付款确认…"}</p>;
  }

  return (
    <div className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5">
      <a className="text-sm text-neutral-500 underline" href="/wallet">
        回钱包
      </a>
      <h1 className="text-2xl font-semibold">付款确认</h1>
      <p className="text-sm text-neutral-600">虚拟币，不是真钱。金额以服务端账单为准。</p>
      <ul className="space-y-1 text-sm">
        <li>付给：{preview.merchant_name}</li>
        <li>事项：{preview.item_label}</li>
        <li>
          金额：{yuan(preview.amount_cents)} 元{preview.currency}
        </li>
        <li>
          扣完剩余：{yuan(preview.balance_after_cents)} 元{preview.currency}
        </li>
      </ul>
      {done ? (
        <p className="text-emerald-700">已扣过这一笔，不会再扣第二次。</p>
      ) : (
        <button type="button" className="rounded bg-neutral-900 px-4 py-2 text-white" onClick={() => void confirm()}>
          确认支付虚拟币
        </button>
      )}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}

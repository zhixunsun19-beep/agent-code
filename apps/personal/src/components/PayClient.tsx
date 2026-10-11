"use client";

import { useEffect, useState } from "react";

import { formatYuan, unitTimesLine, yuanLabel } from "../lib/statusZh";

type Preview = {
  merchant_name: string;
  item_label: string;
  amount_cents: number;
  currency: string;
  balance_cents: number;
  balance_after_cents: number;
  already_paid: boolean;
  unit_price_cents?: number | null;
  party_size?: number | null;
  film_title?: string | null;
};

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
      const typed = body as { error?: string; message?: string };
      if (typed.error === "price_changed" || typed.message?.includes("价格变了")) {
        setError("价格变了，请重新打开付款页");
        await load();
      } else if (typed.error === "insufficient_balance") {
        setError("余额不够，没有扣款");
      } else if (typed.error === "assistant_token_missing") {
        setError(typed.message ?? "请先运行 pnpm personal:init");
      } else {
        setError(typed.message ?? "付款失败");
      }
      return;
    }
    setDone(true);
    await load();
  }

  if (!preview) {
    return <p className="text-sm text-neutral-500">{error ?? "加载付款确认…"}</p>;
  }

  const unit = preview.unit_price_cents;
  const seats = preview.party_size;
  const breakdown =
    unit != null && seats != null && seats > 0
      ? `${unitTimesLine(unit, seats, preview.amount_cents)}（虚拟币）`
      : `${yuanLabel(preview.amount_cents)}（虚拟币）`;

  return (
    <div className="space-y-4 rounded-xl border border-neutral-200 bg-white p-5">
      <a className="text-sm text-neutral-500 underline" href="/wallet">
        回钱包
      </a>
      <h1 className="text-2xl font-semibold">付款确认</h1>
      <p className="text-sm text-neutral-600">用虚拟币支付，不是真钱。金额以服务端账单为准。</p>
      <ul className="space-y-1 text-sm">
        <li>付给：{preview.merchant_name || "示例影城（演示用）"}</li>
        <li>事项：{preview.item_label}</li>
        {preview.film_title ? <li>影片：{preview.film_title}</li> : null}
        <li>金额：{breakdown}</li>
        <li>
          扣完剩余：{yuanLabel(preview.balance_after_cents)}（虚拟币）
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

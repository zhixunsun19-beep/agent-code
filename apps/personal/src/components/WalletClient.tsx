"use client";

import { useEffect, useState } from "react";

import { formatBeijingChinese, formatYuan } from "../lib/statusZh";

type Entry = {
  id: string;
  at: string;
  merchant_name: string | null;
  item_label: string;
  amount_cents: number;
  status: string;
  kind?: string;
};

type Wallet = {
  balance_cents: number;
  currency: string;
  entries: Entry[];
};

function merchantLabel(entry: Entry): string {
  if (entry.merchant_name && entry.merchant_name !== "—" && entry.merchant_name !== "-") {
    if (entry.merchant_name === "影院") return "示例影城（演示用）";
    return entry.merchant_name;
  }
  if (entry.kind === "seed" || /首次启用|虚拟币/.test(entry.item_label)) {
    return "虚拟钱包";
  }
  return "示例影城（演示用）";
}

export function WalletClient() {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/personal/wallet")
      .then((r) => r.json())
      .then((body: Wallet) => setWallet(body))
      .catch(() => setError("读不到钱包"));
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <header>
        <a className="text-sm text-neutral-500 underline" href="/">
          回首页
        </a>
        <h1 className="mt-2 text-2xl font-semibold">虚拟钱包</h1>
        <p className="text-sm text-neutral-600">这是虚拟币，不是真钱，不能提现。时间按北京时间显示。</p>
      </header>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {wallet ? (
        <>
          <p className="text-3xl font-semibold">
            {formatYuan(wallet.balance_cents)}{" "}
            <span className="text-base font-normal">元（虚拟币）</span>
          </p>
          <table className="w-full text-left text-sm">
            <thead className="text-neutral-500">
              <tr>
                <th className="py-1">时间</th>
                <th>商家</th>
                <th>事项</th>
                <th>金额</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {wallet.entries.map((entry) => (
                <tr key={entry.id} className="border-t border-neutral-200">
                  <td className="py-2">{formatBeijingChinese(entry.at)}</td>
                  <td>{merchantLabel(entry)}</td>
                  <td>{entry.item_label}</td>
                  <td>
                    {entry.amount_cents < 0 ? "-" : entry.amount_cents > 0 ? "+" : ""}
                    {formatYuan(Math.abs(entry.amount_cents))} 元（虚拟币）
                  </td>
                  <td>{entry.status === "posted" ? "已入账" : entry.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p className="text-sm text-neutral-500">加载中…</p>
      )}
    </div>
  );
}

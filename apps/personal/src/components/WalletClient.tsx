"use client";

import { useEffect, useState } from "react";

type Entry = {
  id: string;
  at: string;
  merchant_name: string | null;
  item_label: string;
  amount_cents: number;
  status: string;
};

type Wallet = {
  balance_cents: number;
  currency: string;
  entries: Entry[];
};

function yuan(cents: number): string {
  const value = cents / 100;
  const text = Number.isInteger(value) ? String(value) : value.toFixed(2);
  return text;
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
        <p className="text-sm text-neutral-600">这是虚拟币，不是真钱，不能提现。</p>
      </header>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {wallet ? (
        <>
          <p className="text-3xl font-semibold">
            {yuan(wallet.balance_cents)} <span className="text-base font-normal">元{wallet.currency}</span>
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
                  <td className="py-2">{new Date(entry.at).toLocaleString()}</td>
                  <td>{entry.merchant_name ?? "—"}</td>
                  <td>{entry.item_label}</td>
                  <td>
                    {entry.amount_cents > 0 ? "+" : ""}
                    {yuan(entry.amount_cents)}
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

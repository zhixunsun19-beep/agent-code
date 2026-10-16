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

/** 扣款、退回、冲回、首次发放分开写，不再一律「已入账」 */
export function walletEntryStatus(entry: Pick<Entry, "kind" | "status" | "amount_cents">): string {
  if (entry.status !== "posted") return "处理中";
  switch (entry.kind) {
    case "debit":
      return "已扣款";
    case "refund":
      return "已退回";
    case "reversal":
      return "已冲回";
    case "seed":
      return "已发放";
    default:
      return entry.amount_cents < 0 ? "已扣款" : "已入账";
  }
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
          <div className="overflow-x-auto -mx-1 px-1">
            <table className="w-full min-w-[28rem] text-left text-xs sm:text-sm">
              <thead className="text-neutral-500">
                <tr>
                  <th className="py-1 whitespace-nowrap">时间</th>
                  <th className="whitespace-nowrap">商家</th>
                  <th className="whitespace-nowrap">事项</th>
                  <th className="whitespace-nowrap">金额</th>
                  <th className="whitespace-nowrap">状态</th>
                </tr>
              </thead>
              <tbody>
                {wallet.entries.map((entry) => (
                  <tr key={entry.id} className="border-t border-neutral-200">
                    <td className="py-2 whitespace-nowrap">{formatBeijingChinese(entry.at)}</td>
                    <td className="whitespace-nowrap pr-2">{merchantLabel(entry)}</td>
                    <td className="pr-2">{entry.item_label}</td>
                    <td className="whitespace-nowrap tabular-nums">
                      {entry.amount_cents < 0 ? "-" : entry.amount_cents > 0 ? "+" : ""}
                      ¥{formatYuan(Math.abs(entry.amount_cents))}
                    </td>
                    <td className="whitespace-nowrap">{walletEntryStatus(entry)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="text-sm text-neutral-500">加载中…</p>
      )}
    </div>
  );
}

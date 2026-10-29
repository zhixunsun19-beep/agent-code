"use client";

import { useState } from "react";

import { ExternalBoard } from "../components/ExternalBoard";
import { MallBoard } from "../components/MallBoard";
import { ShopOwnerBoard } from "../components/ShopOwnerBoard";
import { StoreBoard } from "../components/StoreBoard";
import { TablesBoard } from "../components/TablesBoard";

type Gate = "home" | "ops" | "shop";
type Tab = "tables" | "store" | "external" | "mall";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "tables", label: "桌位与二维码" },
  { id: "store", label: "店铺" },
  { id: "external", label: "对外接口" },
  { id: "mall", label: "商场" },
];

export default function Home() {
  const [gate, setGate] = useState<Gate>("home");
  const [tab, setTab] = useState<Tab>("mall");

  if (gate === "home") {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-50">
        <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-8 px-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Agent Code 后台</h1>
            <p className="mt-2 text-sm text-zinc-400">店主与商场运营分开入口。店主不能上架。</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setGate("shop")}
              className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-left hover:border-emerald-700"
              data-testid="enter-shop"
            >
              <div className="text-lg font-medium">店主入口</div>
              <p className="mt-1 text-sm text-zinc-400">用本店口令改自家资料，提交后等运营审核。</p>
            </button>
            <button
              type="button"
              onClick={() => setGate("ops")}
              className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-left hover:border-zinc-500"
              data-testid="enter-ops"
            >
              <div className="text-lg font-medium">商场运营</div>
              <p className="mt-1 text-sm text-zinc-400">运营口令：审店、导入、改商场档案。与店主口令分开。</p>
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (gate === "shop") {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-50">
        <nav className="flex flex-wrap gap-2 border-b border-zinc-800 px-6 py-3">
          <button type="button" onClick={() => setGate("home")} className="rounded px-3 py-1.5 text-sm text-zinc-400">
            返回选择入口
          </button>
        </nav>
        <ShopOwnerBoard />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-50">
      <nav className="flex flex-wrap gap-2 border-b border-zinc-800 px-6 py-3">
        <button type="button" onClick={() => setGate("home")} className="rounded px-3 py-1.5 text-sm text-zinc-400">
          返回选择入口
        </button>
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`rounded px-3 py-1.5 text-sm ${
              tab === item.id ? "bg-zinc-100 text-zinc-900" : "text-zinc-300 hover:text-zinc-50"
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {tab === "tables" ? <TablesBoard /> : null}
      {tab === "store" ? <StoreBoard /> : null}
      {tab === "external" ? <ExternalBoard /> : null}
      {tab === "mall" ? <MallBoard /> : null}
    </div>
  );
}

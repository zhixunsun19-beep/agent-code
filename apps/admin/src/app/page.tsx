"use client";

import { useState } from "react";

import { MenuBoard } from "../components/MenuBoard";
import { OrdersBoard } from "../components/OrdersBoard";

type Tab = "orders" | "menu";

export default function Home() {
  const [tab, setTab] = useState<Tab>("orders");

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-50">
      <nav className="flex gap-2 border-b border-zinc-800 px-6 py-3">
        <button
          type="button"
          onClick={() => setTab("orders")}
          className={`rounded px-3 py-1.5 text-sm ${
            tab === "orders" ? "bg-zinc-100 text-zinc-900" : "text-zinc-300 hover:text-zinc-50"
          }`}
        >
          订单
        </button>
        <button
          type="button"
          onClick={() => setTab("menu")}
          className={`rounded px-3 py-1.5 text-sm ${
            tab === "menu" ? "bg-zinc-100 text-zinc-900" : "text-zinc-300 hover:text-zinc-50"
          }`}
        >
          菜单
        </button>
      </nav>
      {tab === "orders" ? <OrdersBoard /> : <MenuBoard />}
    </div>
  );
}

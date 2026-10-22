"use client";

import { useState } from "react";

import { CinemaBoard } from "../components/CinemaBoard";
import { ExternalBoard } from "../components/ExternalBoard";
import { MallBoard } from "../components/MallBoard";
import { ReservationsBoard } from "../components/ReservationsBoard";
import { StoreBoard } from "../components/StoreBoard";
import { TablesBoard } from "../components/TablesBoard";

type Tab = "tables" | "store" | "external" | "reservations" | "cinema" | "mall";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "tables", label: "桌位与二维码" },
  { id: "store", label: "店铺" },
  { id: "external", label: "对外接口" },
  { id: "reservations", label: "订位" },
  { id: "cinema", label: "影院" },
  { id: "mall", label: "商场" },
];

export default function Home() {
  const [tab, setTab] = useState<Tab>("mall");

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-50">
      <nav className="flex flex-wrap gap-2 border-b border-zinc-800 px-6 py-3">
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
      {tab === "reservations" ? <ReservationsBoard /> : null}
      {tab === "cinema" ? <CinemaBoard /> : null}
      {tab === "mall" ? <MallBoard /> : null}
    </div>
  );
}

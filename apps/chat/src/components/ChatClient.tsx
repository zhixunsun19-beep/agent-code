/**
 * 改编自 vercel/chatbot 聊天界面，已修改：去掉附件、登录、投票；消息只走同源转发。
 */
"use client";

import { FormEvent, useEffect, useState } from "react";

import { VISITOR_STORAGE_KEY } from "../lib/visitor";

type Turn = { role: "user" | "assistant"; content: string };

export function ChatClient() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/visitor");
        if (!response.ok) return;
        const body = (await response.json()) as { visitor_id?: string };
        if (body.visitor_id && !cancelled) {
          localStorage.setItem(VISITOR_STORAGE_KEY, body.visitor_id);
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setTurns((prev) => [...prev, { role: "user", content: text }]);
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: text }),
    });
    const body = (await response.json().catch(() => ({}))) as { reply?: string; error?: string };
    const reply =
      typeof body.reply === "string" && body.reply
        ? body.reply
        : "聊天服务还没接上，请稍后再试。";
    setTurns((prev) => [...prev, { role: "assistant", content: reply }]);
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">跟商场聊聊</h1>
        <p className="text-sm text-zinc-500">不用登录。只查店，不替你下单。</p>
        {ready ? null : <p className="text-xs text-zinc-400">正在准备匿名编号…</p>}
      </header>
      <section className="flex flex-1 flex-col gap-3">
        {turns.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-sm text-zinc-500">
            还没有消息。问一家店、比三家、或者问问怎么走。
          </p>
        ) : (
          turns.map((turn, index) => (
            <div
              key={`${turn.role}-${index}`}
              className={
                turn.role === "user"
                  ? "self-end rounded-2xl bg-zinc-900 px-3 py-2 text-sm text-white"
                  : "self-start rounded-2xl bg-white px-3 py-2 text-sm shadow-sm"
              }
            >
              {turn.content}
            </div>
          ))
        )}
      </section>
      <form onSubmit={onSubmit} className="flex gap-2">
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={200}
          placeholder="想逛哪家店？"
          className="flex-1 rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-xl bg-zinc-900 px-4 py-2 text-sm text-white">
          发送
        </button>
      </form>
    </main>
  );
}

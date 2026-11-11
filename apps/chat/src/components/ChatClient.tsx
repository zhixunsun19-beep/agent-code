/**
 * 改编自 vercel/chatbot 聊天界面，已修改：去掉附件、登录、投票；消息只走同源转发。
 */
"use client";

import { FormEvent, useEffect, useState } from "react";

import { isAllowedExternalUrl } from "../lib/external-url";
import { groupShopCards, type ShopCardMerchant } from "../lib/shop-card";
import {
  CONTINUE_HINT,
  EMPTY_GREETING,
  EMPTY_SUGGESTIONS,
  GUIDE_TAGLINE,
  shouldShowEmptySuggestions,
} from "../lib/guide-welcome";
import { ShopCard } from "./ShopCard";

type Merchant = ShopCardMerchant;

type Turn = { role: "user" | "assistant"; content: string; merchants?: Merchant[] };

function newSessionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function ChatClient({ initialAgentId }: { initialAgentId?: string | null }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionId] = useState(newSessionId);
  const [mallName, setMallName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const recapRes = await fetch("/api/recap");
        const recapBody = (await recapRes.json().catch(() => ({}))) as { recap?: string | null };
        if (!cancelled && typeof recapBody.recap === "string" && recapBody.recap) {
          setTurns([{ role: "assistant", content: recapBody.recap }]);
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/mall-active");
        const body = (await res.json().catch(() => ({}))) as {
          mall?: { name?: string; description?: string };
        };
        if (!cancelled && body.mall?.name) {
          setMallName(body.mall.name);
        }
      } catch {
        // 档案读不到时顶栏用中性文案，不写死某家商场
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function sendText(raw: string) {
    const text = raw.trim();
    if (!text) return;
    setDraft("");
    setTurns((prev) => [...prev, { role: "user", content: text }]);
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: text,
        session_id: sessionId,
        ...(initialAgentId ? { agent_id: initialAgentId } : {}),
      }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      reply?: string;
      error?: string;
      merchants?: Merchant[];
    };
    const reply =
      typeof body.reply === "string" && body.reply
        ? body.reply
        : "商场暂时答不上来，请稍后再试。";
    const merchants = Array.isArray(body.merchants)
      ? body.merchants.map((m) => {
          const entries = Array.isArray(m.mobile_entries) ? m.mobile_entries : [];
          const logo = typeof m.logo_url === "string" && isAllowedExternalUrl(m.logo_url) ? m.logo_url : null;
          const card: Merchant = {
            id: m.id,
            name: m.name,
            type: m.type,
            tags: Array.isArray(m.tags) ? m.tags.filter((tag): tag is string => typeof tag === "string") : [],
            mobile_entries: entries.map((entry) => ({
              platform: String(entry.platform ?? ""),
              label: String(entry.label ?? ""),
              search_hint: String(entry.search_hint ?? ""),
              verified: entry.verified === true,
              url: isAllowedExternalUrl(entry.url) ? entry.url : null,
            })),
            external_url: isAllowedExternalUrl(m.external_url) ? m.external_url : null,
            floor: typeof m.floor === "number" ? m.floor : null,
            floor_label: typeof m.floor_label === "string" ? m.floor_label : null,
            shop_category: typeof m.shop_category === "string" ? m.shop_category : null,
            logo_url: logo,
          };
          return card;
        })
      : [];
    setTurns((prev) => [...prev, { role: "assistant", content: reply, merchants }]);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await sendText(draft);
  }

  return (
    <main className="flex h-[100dvh] max-h-[100dvh] flex-col overflow-hidden bg-[#f7f5f2] text-zinc-900">
      <header className="shrink-0 border-b border-zinc-200/80 px-4 py-3">
        <div className="mx-auto w-full max-w-[680px]">
          <h1 data-mall-title="true" className="text-[1.25rem] font-semibold leading-tight tracking-tight">
            {mallName ?? "跟商场聊聊"}
          </h1>
          <p className="mt-1 text-[0.875rem] leading-snug text-zinc-500">
            {GUIDE_TAGLINE}
            {initialAgentId ? "已经带上你扫码的那家店。" : ""}
          </p>
          {ready ? null : <p className="mt-1 text-[0.875rem] text-zinc-400">正在打开…</p>}
        </div>
      </header>
      <section className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3 px-4 py-4">
          {shouldShowEmptySuggestions({ ready, hasTurns: turns.length > 0 }) ? (
            <div className="flex flex-col gap-4 pt-8">
              <p className="text-base text-zinc-700">{EMPTY_GREETING}</p>
              <div className="flex flex-wrap gap-2">
                {EMPTY_SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="inline-flex min-h-11 items-center rounded-full border border-zinc-300 bg-white px-4 text-base text-zinc-800"
                    onClick={() => void sendText(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : turns.length === 0 ? (
            <div className="flex flex-col gap-3 pt-8">
              <p className="text-base text-zinc-500">正在打开…</p>
            </div>
          ) : (
            turns.map((turn, index) => (
              <div key={`${turn.role}-${index}`} className="flex flex-col gap-2">
                <div
                  className={
                    turn.role === "user"
                      ? "self-end rounded-2xl bg-zinc-900 px-3 py-2 text-base text-white"
                      : "self-start rounded-2xl bg-white px-3 py-2 text-base shadow-sm"
                  }
                >
                  {turn.content}
                </div>
                {turn.merchants && turn.merchants.length > 0
                  ? groupShopCards(turn.merchants).map((group) => (
                      <section key={group.category} className="flex w-full flex-col gap-3">
                        <h2 className="text-sm font-medium text-zinc-500">{group.category}</h2>
                        {group.merchants.map((merchant) => (
                          <ShopCard key={merchant.id} merchant={merchant} />
                        ))}
                      </section>
                    ))
                  : null}
              </div>
            ))
          )}
        </div>
      </section>
      <footer className="shrink-0 border-t border-zinc-200/80 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <form onSubmit={onSubmit} className="mx-auto flex w-full max-w-[680px] gap-2">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={200}
            placeholder={turns.length > 0 ? CONTINUE_HINT : "想逛哪家店？"}
            className="min-h-11 flex-1 rounded-xl border border-zinc-300 bg-white px-3 text-base"
          />
          <button
            type="submit"
            className="inline-flex min-h-11 min-w-[44px] items-center justify-center rounded-xl bg-zinc-900 px-4 text-base text-white"
          >
            发送
          </button>
        </form>
      </footer>
    </main>
  );
}

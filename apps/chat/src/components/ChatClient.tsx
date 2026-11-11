/**
 * 改编自 vercel/chatbot 聊天界面，已修改：去掉附件、登录、投票；消息只走同源转发。
 */
"use client";

import { FormEvent, useEffect, useState } from "react";

import { isAllowedExternalUrl } from "../lib/external-url";
import { groupShopCards, type ShopCardMerchant } from "../lib/shop-card";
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
  const [mallDescription, setMallDescription] = useState<string | null>(null);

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
          setMallDescription(typeof body.mall.description === "string" ? body.mall.description : null);
        }
      } catch {
        // 档案读不到时顶栏用中性文案，不写死某家商场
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

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-4 px-4 py-8">
      <header>
        <h1 data-mall-title="true" className="text-xl font-semibold tracking-tight">
          {mallName ?? "跟商场聊聊"}
        </h1>
        <p className="text-sm text-zinc-500">
          {mallDescription || "不用登录。只查店，不替你下单。"}
          {initialAgentId ? "已经带上你扫码的那家店。" : null}
        </p>
        {ready ? null : <p className="text-xs text-zinc-400">正在准备匿名编号…</p>}
      </header>
      <section className="flex flex-1 flex-col gap-3">
        {turns.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-sm text-zinc-500">
            {mallName
              ? `现在逛的是「${mallName}」。还没有消息。问一家店、比三家、或者问问怎么走。`
              : "还没有消息。问一家店、比三家、或者问问怎么走。"}
          </p>
        ) : (
          turns.map((turn, index) => (
            <div key={`${turn.role}-${index}`} className="flex flex-col gap-2">
              <div
                className={
                  turn.role === "user"
                    ? "self-end rounded-2xl bg-zinc-900 px-3 py-2 text-sm text-white"
                    : "self-start rounded-2xl bg-white px-3 py-2 text-sm shadow-sm"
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

/**
 * 改编自 vercel/chatbot 聊天界面，已修改：去掉附件、登录、投票；消息只走同源转发。
 */
"use client";

import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from "react";

import { isAllowedExternalUrl } from "../lib/external-url";
import {
  ASKING_STATUS,
  canAcceptSend,
  FAILED_STATUS,
  draftAfterUnlock,
  GUIDE_WAIT_TIMEOUT_MS,
  isStaleGuideResponse,
  nextCooldownUntil,
  RETRY_LABEL,
  shouldBlockEnter,
  type SendStatus,
} from "../lib/guide-send";
import {
  BACK_TO_BOTTOM,
  loadGuideHistory,
  loadGuideSessionId,
  loadUnfinishedQuestion,
  migrateLegacyGuideStorage,
  saveGuideHistory,
  saveUnfinishedQuestion,
  isNearBottom,
  UNFINISHED_PROMPT,
  type GuideStorageScope,
} from "../lib/guide-session";
import { groupShopCards, isTrustedLogoUrl, parseFollowups, type ShopCardMerchant } from "../lib/shop-card";
import {
  CONTINUE_HINT,
  EMPTY_GREETING,
  EMPTY_SUGGESTIONS,
  GUIDE_TAGLINE,
  shouldShowEmptySuggestions,
} from "../lib/guide-welcome";
import { ShopCard } from "./ShopCard";

type Merchant = ShopCardMerchant;

type Turn = { role: "user" | "assistant"; content: string; merchants?: Merchant[]; followups?: string[] };

function newSessionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function ChatClient({ initialAgentId }: { initialAgentId?: string | null }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mallName, setMallName] = useState<string | null>(null);
  const [sendStatus, setSendStatus] = useState<SendStatus>("ready");
  const [retryText, setRetryText] = useState<string | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [unfinishedPrompt, setUnfinishedPrompt] = useState(false);
  const [showBackToBottom, setShowBackToBottom] = useState(false);
  const composingRef = useRef(false);
  const sendLockRef = useRef(false);
  const midRef = useRef<HTMLElement | null>(null);
  const stickToBottomRef = useRef(true);
  const historyReadyRef = useRef(false);
  const scopeRef = useRef<GuideStorageScope | null>(null);
  const requestIdRef = useRef(0);
  const activeRequestIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let history: ReturnType<typeof loadGuideHistory> = [];
      try {
        const [visitorRes, mallRes] = await Promise.all([fetch("/api/visitor"), fetch("/api/mall-active")]);
        const visitorBody = (await visitorRes.json().catch(() => ({}))) as { visitor_id?: string };
        const mallBody = (await mallRes.json().catch(() => ({}))) as {
          mall?: { id?: string; name?: string };
        };
        if (!cancelled && mallBody.mall?.name) setMallName(mallBody.mall.name);
        const mallId = typeof mallBody.mall?.id === "string" ? mallBody.mall.id : "";
        const visitorId = typeof visitorBody.visitor_id === "string" ? visitorBody.visitor_id : "";
        if (mallId && visitorId) {
          const scope = { mallId, visitorId };
          scopeRef.current = scope;
          migrateLegacyGuideStorage(sessionStorage, scope);
          const storedSession = loadGuideSessionId(sessionStorage, newSessionId, scope);
          if (!cancelled) setSessionId(storedSession);
          history = loadGuideHistory(sessionStorage, scope);
          if (!cancelled && history.length > 0) setTurns(history);
          const unfinished = loadUnfinishedQuestion(sessionStorage, scope);
          if (!cancelled && unfinished) {
            setRetryText(unfinished);
            setSendStatus("failed");
            setUnfinishedPrompt(true);
          }
        } else if (!cancelled) {
          setSessionId(newSessionId());
        }
      } catch {
        if (!cancelled && !sessionId) setSessionId(newSessionId());
      }
      historyReadyRef.current = true;
      try {
        if (history.length > 0) return;
        const recapRes = await fetch("/api/recap");
        const recapBody = (await recapRes.json().catch(() => ({}))) as { recap?: string | null };
        if (!cancelled && typeof recapBody.recap === "string" && recapBody.recap) {
          setTurns((prev) => (prev.length > 0 ? prev : [{ role: "assistant", content: recapBody.recap as string }]));
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // sessionId 只用于异常回退，不作为重跑条件
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!historyReadyRef.current) return;
    const scope = scopeRef.current;
    if (!scope) return;
    saveGuideHistory(sessionStorage, turns, scope);
  }, [turns]);

  useEffect(() => {
    const box = midRef.current;
    if (!box || !stickToBottomRef.current) return;
    box.scrollTop = box.scrollHeight;
  }, [turns, sendStatus]);

  const sending = !canAcceptSend({ status: sendStatus, cooldownUntil });

  async function sendText(raw: string, options?: { retry?: boolean }) {
    const text = raw.trim();
    if (!text || !sessionId) return;
    if (sendLockRef.current) return;
    if (!canAcceptSend({ status: sendStatus, cooldownUntil })) return;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    activeRequestIdRef.current = requestId;
    sendLockRef.current = true;
    setSendStatus("sending");
    setRetryText(text);
    setUnfinishedPrompt(false);
    const scope = scopeRef.current;
    if (scope) saveUnfinishedQuestion(sessionStorage, text, scope);
    setDraft("");
    if (!options?.retry) {
      setTurns((prev) => [...prev, { role: "user", content: text }]);
    }
    const timer = window.setTimeout(() => {
      if (isStaleGuideResponse({ requestId, activeRequestId: activeRequestIdRef.current })) return;
      activeRequestIdRef.current = 0;
      sendLockRef.current = false;
      setSendStatus("failed");
      setDraft((current) => draftAfterUnlock(current, text));
    }, GUIDE_WAIT_TIMEOUT_MS);
    const stillCurrent = () =>
      !isStaleGuideResponse({ requestId, activeRequestId: activeRequestIdRef.current });
    try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: text,
        session_id: sessionId,
        ...(initialAgentId ? { agent_id: initialAgentId } : {}),
      }),
    });
    if (!stillCurrent()) return;
    if (!response.ok) {
      sendLockRef.current = false;
      activeRequestIdRef.current = 0;
      setCooldownUntil(nextCooldownUntil(response.status));
      setSendStatus("failed");
      return;
    }
    const body = (await response.json().catch(() => ({}))) as {
      reply?: string;
      error?: string;
      merchants?: Merchant[];
      followups?: unknown;
    };
    if (!stillCurrent()) return;
    if (typeof body.reply !== "string" || !body.reply) {
      sendLockRef.current = false;
      activeRequestIdRef.current = 0;
      setSendStatus("failed");
      return;
    }
    const reply = body.reply;
    const merchants = Array.isArray(body.merchants)
      ? body.merchants.map((m) => {
          const entries = Array.isArray(m.mobile_entries) ? m.mobile_entries : [];
          const logo = isTrustedLogoUrl(typeof m.logo_url === "string" ? m.logo_url : null) ? m.logo_url : null;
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
    const followups = parseFollowups(body.followups);
    setTurns((prev) => [...prev, { role: "assistant", content: reply, merchants, followups }]);
    setSendStatus("ready");
    setRetryText(null);
    setUnfinishedPrompt(false);
    if (scope) saveUnfinishedQuestion(sessionStorage, null, scope);
    sendLockRef.current = false;
    activeRequestIdRef.current = 0;
    } catch {
      if (!stillCurrent()) return;
      sendLockRef.current = false;
      activeRequestIdRef.current = 0;
      setSendStatus("failed");
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (composingRef.current) return;
    await sendText(draft);
  }

  function onDraftKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (shouldBlockEnter({ key: event.key, isComposing: event.nativeEvent.isComposing || composingRef.current })) {
      event.preventDefault();
    }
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
      <section
        ref={midRef}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const near = isNearBottom(event.currentTarget);
          stickToBottomRef.current = near;
          setShowBackToBottom(!near);
        }}
      >
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3 px-4 py-4">
          {shouldShowEmptySuggestions({ ready, hasTurns: turns.length > 0 }) ? (
            <div className="flex flex-col gap-4 pt-8">
              <p className="text-base text-zinc-700">{EMPTY_GREETING}</p>
              <div className="flex flex-wrap gap-2">
                {EMPTY_SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="inline-flex min-h-11 items-center rounded-full border border-zinc-300 bg-white px-4 text-base text-zinc-800 disabled:opacity-50"
                    disabled={sending}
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
                          <ShopCard
                            key={merchant.id}
                            merchant={merchant}
                            askDisabled={sending}
                            onAsk={(name) => {
                              void sendText(name);
                            }}
                          />
                        ))}
                      </section>
                    ))
                  : null}
                {turn.followups && turn.followups.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {turn.followups.map((followup) => (
                      <button
                        key={followup}
                        type="button"
                        className="inline-flex min-h-11 items-center rounded-full border border-zinc-300 bg-white px-4 text-base text-zinc-800 disabled:opacity-50"
                        disabled={sending}
                        onClick={() => void sendText(followup)}
                      >
                        {followup}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </section>
      <footer className="shrink-0 border-t border-zinc-200/80 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-2">
          {sendStatus === "sending" ? (
            <p className="text-[0.875rem] text-zinc-500" role="status">
              {ASKING_STATUS}
            </p>
          ) : null}
          {sendStatus === "failed" ? (
            <div className="flex flex-wrap items-center gap-2 text-[0.875rem] text-zinc-600">
              <span>{unfinishedPrompt ? UNFINISHED_PROMPT : FAILED_STATUS}</span>
              <button
                type="button"
                className="inline-flex min-h-11 items-center rounded-xl border border-zinc-300 bg-white px-3 text-base text-zinc-800"
                onClick={() => {
                  if (retryText) void sendText(retryText, { retry: true });
                }}
              >
                {RETRY_LABEL}
              </button>
            </div>
          ) : null}
          {showBackToBottom ? (
            <button
              type="button"
              className="inline-flex min-h-11 self-center rounded-full border border-zinc-300 bg-white px-4 text-base text-zinc-800"
              onClick={() => {
                midRef.current?.scrollTo({ top: midRef.current.scrollHeight });
                stickToBottomRef.current = true;
                setShowBackToBottom(false);
              }}
            >
              {BACK_TO_BOTTOM}
            </button>
          ) : null}
          <form onSubmit={onSubmit} className="flex gap-2">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onDraftKeyDown}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              maxLength={200}
              placeholder={turns.length > 0 ? CONTINUE_HINT : "想逛哪家店？"}
              className="min-h-11 flex-1 rounded-xl border border-zinc-300 bg-white px-3 text-base"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="inline-flex min-h-11 min-w-[44px] items-center justify-center rounded-xl bg-zinc-900 px-4 text-base text-white disabled:opacity-50"
            >
              发送
            </button>
          </form>
        </div>
      </footer>
    </main>
  );
}

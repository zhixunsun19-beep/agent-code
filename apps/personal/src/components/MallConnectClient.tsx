"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";

import { AgentAvatar, type AgentAvatarState } from "./AgentAvatar";
import {
  MINIAPP_BUTTON_LABEL,
  NO_MINIAPP_HINT,
  OFFICIAL_CHANNEL_HINT,
  parseMallAskResponse,
  shopAskedHint,
  type CompareBlockView,
  type MallMerchantView,
  type ShopQaView,
} from "../lib/mall-ask-response";
import { useAgentStatuses } from "../lib/useAgentStatuses";

type MallMerchantCard = MallMerchantView;

type MallSkill = {
  id?: string;
  name?: string;
  description?: string;
  readonly?: boolean;
};

type MallCardSummary = {
  name: string;
  description: string;
  skills: MallSkill[];
  message_send_url: string | null;
};

type Turn = {
  role: "user" | "assistant";
  content: string;
  merchants?: MallMerchantCard[];
  followups?: string[];
  shopHint?: string | null;
  shopQa?: ShopQaView[];
  compareBlocks?: CompareBlockView[];
  differenceSummary?: string | null;
};

const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const HISTORY_KEY = "personal_mall_connect_v1";
/** C28a：会话标识；「新开对话」换一个新的，商场就把之前聊的忘掉 */
const SESSION_KEY = "personal_mall_connect_session_v1";

/** 顶栏主标题用商场名本身，去掉 Card 里常见的尾部「 Agent」。 */
function displayMallName(name: string | null | undefined, fallback = "华新商场"): string {
  if (!name) return fallback;
  const trimmed = name.replace(/\s*Agent$/u, "").trim();
  return trimmed || fallback;
}

function newSessionId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function loadSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const fresh = newSessionId();
    sessionStorage.setItem(SESSION_KEY, fresh);
    return fresh;
  } catch {
    return newSessionId();
  }
}

function loadHistory(): Turn[] {
  try {
    const raw = sessionStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Turn[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function PlusIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden="true"
    >
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  );
}

export function MallConnectClient() {
  const [history, setHistory] = useState<Turn[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mallAvatar, setMallAvatar] = useState<AgentAvatarState>("idle");
  const [hint, setHint] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mallCard, setMallCard] = useState<MallCardSummary | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardLoading, setCardLoading] = useState(true);
  const [showAskUrl, setShowAskUrl] = useState(false);

  useEffect(() => {
    setHistory(loadHistory());
    setSessionId(loadSessionId());
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadCard() {
      setCardLoading(true);
      setCardError(null);
      const urls = ["/.well-known/agent-card.json", "/api/personal/mall-card"];
      for (const url of urls) {
        try {
          const response = await fetch(url);
          if (!response.ok) continue;
          const body = (await response.json()) as {
            name?: string;
            description?: string;
            skills?: MallSkill[];
            message_send_url?: string;
          };
          if (!body.name) continue;
          if (cancelled) return;
          setMallCard({
            name: body.name,
            description: body.description ?? "",
            skills: Array.isArray(body.skills) ? body.skills : [],
            message_send_url: body.message_send_url ?? null,
          });
          setCardLoading(false);
          return;
        } catch {
          // try next
        }
      }
      if (!cancelled) {
        setMallCard(null);
        setCardError("商场名片读不到。没有改走内部捷径，请稍后再打开本页。");
        setCardLoading(false);
      }
    }
    void loadCard();
    return () => {
      cancelled = true;
    };
  }, []);

  function startNewConversation() {
    const fresh = newSessionId();
    try {
      sessionStorage.setItem(SESSION_KEY, fresh);
      sessionStorage.removeItem(HISTORY_KEY);
    } catch {
      // ignore
    }
    setSessionId(fresh);
    setHistory([]);
    setError(null);
    setHint(null);
  }

  useEffect(() => {
    try {
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {
      // ignore
    }
  }, [history]);

  const merchantIds = useMemo(() => {
    const ids: string[] = [];
    for (const turn of history) {
      for (const m of turn.merchants ?? []) {
        ids.push(m.id);
      }
    }
    return [...new Set(ids)];
  }, [history]);

  const polled = useAgentStatuses(merchantIds);

  async function sendQuestion(question: string) {
    const q = question.trim();
    if (!q || busy || cardError) return;
    setBusy(true);
    setError(null);
    setHint(null);
    setMallAvatar("thinking");
    setHistory((prev) => [...prev, { role: "user", content: q }]);
    setMessage("");
    try {
      const response = await fetch("/api/personal/mall-ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: q,
          // session_id 与 message:send 的 contextId 同一套 8–64 位规则；BFF 再按访问者隔离
          ...(sessionId ? { session_id: sessionId } : {}),
        }),
      });
      if (response.status === 503) {
        const body = (await response.json()) as { hint?: string };
        setError(body.hint ?? "尚未配置个人凭证，请先运行 pnpm personal:init");
        setMallAvatar("idle");
        return;
      }
      if (!response.ok) {
        setError("商场暂时没答上来，请稍后再试");
        setMallAvatar("idle");
        return;
      }
      const parsed = parseMallAskResponse(await response.json());
      setMallAvatar("speaking");
      window.setTimeout(() => setMallAvatar("idle"), 2500);
      setHistory((prev) => [
        ...prev,
        {
          role: "assistant",
          content: parsed.reply,
          merchants: parsed.merchants,
          followups: parsed.followups,
          shopHint: shopAskedHint(
            parsed.asked_shops.length > 0 ? parsed.asked_shops : parsed.asked_shop,
          ),
          shopQa: parsed.shop_qa,
          compareBlocks: parsed.compare_blocks,
          differenceSummary: parsed.difference_summary,
        },
      ]);
    } catch {
      setError("网络异常");
      setMallAvatar("idle");
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await sendQuestion(message);
  }

  const title = mallCard
    ? displayMallName(mallCard.name)
    : cardLoading
      ? "正在发现商场…"
      : "跟商场聊聊";
  const subtitle =
    mallCard?.description ||
    "连接优先演示：你只问商场，商场搜店并带回店卡与外链。办理请到商家自己的小程序入口。";

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center border-b border-neutral-200 bg-white px-3 sm:h-16 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <AgentAvatar
            category="商场"
            state={mallAvatar}
            size={48}
            label={displayMallName(mallCard?.name)}
          />
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold tracking-tight text-neutral-900 sm:text-lg">
              {title}
            </h1>
            <p className="truncate text-xs text-neutral-500 sm:text-sm">{subtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={startNewConversation}
          className="ml-2 inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-sm font-medium text-neutral-800 shadow-sm transition-colors hover:bg-neutral-100"
          title="清空这一轮聊天，商场不再记得刚才说过的店"
        >
          <PlusIcon />
          <span className="hidden sm:inline">新开对话</span>
          <span className="sm:hidden">新开</span>
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3">
        {mallCard ? (
          <section className="rounded-2xl border border-neutral-200/80 bg-gradient-to-b from-white to-neutral-50/80 p-4 text-sm shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.06)]">
            <p className="text-[11px] font-medium uppercase tracking-wide text-neutral-400">
              接上的是这家商场
            </p>
            <p className="mt-1.5 text-[15px] font-semibold leading-snug text-neutral-900">
              {displayMallName(mallCard.name)}
            </p>
            <p className="mt-1 text-sm leading-relaxed text-neutral-600">{mallCard.description}</p>
            <div className="mt-4 border-t border-neutral-100 pt-3">
              <p className="text-xs font-medium text-neutral-500">它会什么（只读）</p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {mallCard.skills
                  .filter((s) => s.readonly !== false)
                  .map((s) => (
                    <li
                      key={s.id ?? s.name}
                      className="rounded-full border border-neutral-200/90 bg-white px-2.5 py-0.5 text-xs text-neutral-700 shadow-sm"
                      title={s.description}
                    >
                      {s.name ?? s.id}
                    </li>
                  ))}
              </ul>
            </div>
            {mallCard.message_send_url ? (
              <div className="mt-3 border-t border-neutral-100 pt-3">
                <button
                  type="button"
                  className="text-xs text-neutral-500 underline-offset-2 hover:text-neutral-700 hover:underline"
                  onClick={() => setShowAskUrl((v) => !v)}
                >
                  {showAskUrl ? "收起提问入口" : "提问入口地址"}
                </button>
                {showAskUrl ? (
                  <code className="mt-2 block break-all rounded-lg border border-neutral-100 bg-neutral-50/90 p-2.5 font-mono text-[11px] leading-relaxed text-neutral-600">
                    {mallCard.message_send_url}
                  </code>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
        {cardError ? <p className="text-sm text-rose-600">{cardError}</p> : null}

        <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4 shadow-sm">
          {history.length === 0 ? (
            <p className="text-sm text-neutral-500">
              试着问：「今晚想买条裙子，安静一点的店」或「有没有首饰店」
            </p>
          ) : null}
          {history.map((turn, index) => (
            <div
              key={`${turn.role}-${index}`}
              className={
                turn.role === "user"
                  ? "ml-8 rounded-lg bg-neutral-900 px-3 py-2 text-sm text-white"
                  : "mr-4 space-y-3 rounded-lg bg-neutral-100 px-3 py-2 text-sm text-neutral-900"
              }
            >
              {turn.role === "assistant" ? (
                <div className="mb-1 flex items-center gap-2 text-xs text-neutral-500">
                  <AgentAvatar category="商场" state="idle" size={20} label="商场" />
                  {displayMallName(mallCard?.name)}
                </div>
              ) : null}
              {turn.shopHint ? (
                <p className="text-xs text-sky-800">{turn.shopHint}</p>
              ) : null}
              {turn.shopQa && turn.shopQa.length > 0 ? (
                <ol className="list-decimal space-y-1 pl-5">
                  {turn.shopQa.map((item) => (
                    <li key={item.question}>
                      <span className="font-medium">{item.question}：</span>
                      {item.answer}
                    </li>
                  ))}
                </ol>
              ) : turn.compareBlocks && turn.compareBlocks.length > 0 ? (
                <p className="text-sm text-neutral-700">{turn.differenceSummary}</p>
              ) : (
                <p className="whitespace-pre-wrap">{turn.content}</p>
              )}
              {turn.compareBlocks && turn.compareBlocks.length > 0 ? (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {turn.compareBlocks.map((block) => (
                    <li key={block.id} className="rounded-lg border border-neutral-200 bg-white p-3">
                      <div className="font-medium">{block.name}</div>
                      <dl className="mt-2 space-y-1 text-xs">
                        {block.answers.map((item) => (
                          <div key={`${block.id}-${item.question}`}>
                            <dt className="text-neutral-500">{item.question}</dt>
                            <dd>{item.answer}</dd>
                          </div>
                        ))}
                      </dl>
                      <div className="mt-2">
                        {block.external_url ? (
                          <a
                            href={block.external_url}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded bg-sky-600 px-2 py-1 text-xs text-white"
                          >
                            {MINIAPP_BUTTON_LABEL}
                          </a>
                        ) : (
                          <p className="text-xs text-neutral-500">{OFFICIAL_CHANNEL_HINT}</p>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
              {turn.merchants &&
              turn.merchants.length > 0 &&
              !(turn.compareBlocks && turn.compareBlocks.length > 0) ? (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {turn.merchants.map((m) => {
                    const state = polled[m.id] ?? m.avatar_state ?? "idle";
                    return (
                      <li
                        key={`${index}-${m.id}`}
                        className="rounded-lg border border-neutral-200 bg-white p-3"
                      >
                        <div className="flex items-start gap-2">
                          <AgentAvatar
                            category={
                              m.type === "cinema"
                                ? "影院"
                                : m.type === "restaurant"
                                  ? "餐厅"
                                  : "其他"
                            }
                            state={state}
                            size={36}
                            label={m.name}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium">{m.name}</div>
                            <div className="text-xs text-neutral-500">
                              {m.type === "generic" ? "通用店家" : m.type}
                              {m.floor != null ? ` · ${m.floor} 楼` : ""}
                            </div>
                            <p className="mt-1 text-xs text-neutral-600">{m.reason}</p>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {m.external_url ? (
                                <a
                                  href={m.external_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="rounded bg-sky-600 px-2 py-1 text-xs text-white"
                                >
                                  {MINIAPP_BUTTON_LABEL}
                                </a>
                              ) : (
                                <p className="text-xs text-neutral-500">
                                  {turn.shopQa && turn.shopQa.length > 0
                                    ? OFFICIAL_CHANNEL_HINT
                                    : NO_MINIAPP_HINT}
                                </p>
                              )}
                              <a
                                href={`/merchant/${m.id}`}
                                className="rounded border border-neutral-300 px-2 py-1 text-xs"
                              >
                                薄名片
                              </a>
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {turn.followups && turn.followups.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {turn.followups.map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={busy} // pragma: allowlist secret
                      onClick={() => void sendQuestion(f)}
                      className="rounded-full border border-neutral-300 bg-white px-2 py-0.5 text-xs text-neutral-700 hover:bg-neutral-50 disabled:opacity-50" // pragma: allowlist secret
                    >
                      {f}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </div>

      <div className="sticky bottom-0 z-10 shrink-0 border-t border-neutral-200 bg-white pb-[env(safe-area-inset-bottom)]">
        <form onSubmit={onSubmit} className="flex gap-2 py-3">
          <input
            className="flex-1 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="问商场一句…"
            maxLength={200}
            disabled={busy} // pragma: allowlist secret
          />
          <button
            type="submit"
            disabled={busy || !message.trim()} // pragma: allowlist secret
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50" // pragma: allowlist secret
          >
            {busy ? "思考中…" : "发送"}
          </button>
        </form>
        {error ? <p className="pb-2 text-sm text-rose-600">{error}</p> : null}
        {hint ? <p className="pb-2 text-sm text-amber-700">{hint}</p> : null}
      </div>
    </div>
  );
}

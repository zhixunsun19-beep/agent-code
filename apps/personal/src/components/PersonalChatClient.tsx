"use client";

import { FormEvent, Fragment, useEffect, useState } from "react";

import { SimpleMarkdown } from "./SimpleMarkdown";

type PlanOptionCard = {
  id: string;
  summary_lines: string[];
  total_cents: number;
  within_budget: boolean;
  restaurant_name?: string;
  film_title?: string;
};

type Profile = {
  display_name: string | null;
  phone: string | null;
  onboarded: boolean;
};

type Bubble = { role: "user" | "assistant"; content: string };

const HISTORY_KEY = "personal_chat_history_v1";
/** 示例影城（种子 id a1000000-…-000000000001）；演示环境只有这一家影院 */
const SEED_CINEMA_ID = "a1000000-0000-4000-8000-000000000001";
/** 对话编号存在本机；刷新后用它去服务端取回聊天记录和方案卡片 */
const CONVERSATION_KEY = "personal_chat_conversation_v1";

type StoredConversation = {
  conversation_id: string;
  messages: Array<{
    role: "user" | "assistant";
    content: string;
    options?: PlanOptionCard[];
  }>;
  requirements: Record<string, unknown> | null;
};

function readConversationId(): string | null {
  try {
    return localStorage.getItem(CONVERSATION_KEY);
  } catch {
    return null;
  }
}

function writeConversationId(id: string | null) {
  try {
    if (id) localStorage.setItem(CONVERSATION_KEY, id);
    else localStorage.removeItem(CONVERSATION_KEY);
  } catch {
    // ignore
  }
}

function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function loadHistory(): Bubble[] {
  try {
    const raw = sessionStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Bubble[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function PersonalChatClient() {
  const [agentName, setAgentName] = useState("至洵的 Agent");
  const [nameDraft, setNameDraft] = useState("至洵的 Agent");
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [message, setMessage] = useState("");
  const [options, setOptions] = useState<PlanOptionCard[]>([]);
  /** 方案卡片挂在哪条助手消息下面：只在出新方案的那条下面出现一次，后面的回复不重复贴 */
  const [cardsAt, setCardsAt] = useState<number | null>(null);
  const [requirements, setRequirements] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [history, setHistory] = useState<Bubble[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onboardStep, setOnboardStep] = useState(0);
  const [displayName, setDisplayName] = useState("");
  const [phone, setPhone] = useState("");
  const [dietary, setDietary] = useState("");
  const [taste, setTaste] = useState("");
  const [companionLabel, setCompanionLabel] = useState("");
  const [companionDietary, setCompanionDietary] = useState("");
  const [budget, setBudget] = useState("");

  useEffect(() => {
    setHistory(loadHistory());
    const savedConversation = readConversationId();
    if (savedConversation) {
      void fetch(
        `/api/personal/conversations/${encodeURIComponent(savedConversation)}`,
      )
        .then(async (r) => {
          if (r.status === 404) {
            // 服务端已经没有这段对话（被清理过）：本页缓存的旧聊天也一起清掉，免得留着过期的话
            writeConversationId(null);
            setHistory([]);
            try {
              sessionStorage.removeItem(HISTORY_KEY);
            } catch {
              // ignore
            }
            return null;
          }
          return r.ok ? ((await r.json()) as StoredConversation) : null;
        })
        .then((body) => {
          if (!body) return;
          setConversationId(body.conversation_id);
          if (body.messages.length > 0) {
            setHistory(
              body.messages.map(({ role, content }) => ({ role, content })),
            );
            let lastIdx = -1;
            body.messages.forEach((m, i) => {
              if (
                m.role === "assistant" &&
                Array.isArray(m.options) &&
                m.options.length > 0
              )
                lastIdx = i;
            });
            const lastWithCards = lastIdx >= 0 ? body.messages[lastIdx] : null;
            if (lastWithCards?.options) {
              setOptions(lastWithCards.options);
              setCardsAt(lastIdx);
            }
          }
          if (body.requirements) setRequirements(body.requirements);
        })
        .catch(() => {
          // 取不回就用本页缓存的记录
        });
    }
    void fetch("/api/personal/identity")
      .then((r) => r.json())
      .then(
        (body: {
          name?: string;
          token_ready?: boolean;
          hint?: string | null;
        }) => {
          if (body.name) {
            setAgentName(body.name);
            setNameDraft(body.name);
          }
          if (!body.token_ready) {
            setStatusHint(body.hint ?? "请先运行 pnpm personal:init");
          }
        },
      )
      .catch(() => setStatusHint("无法连接个人 Agent 服务"));
    void fetch("/api/personal/profile")
      .then((r) => r.json())
      .then(
        (
          body: Profile & {
            dietary?: string | null;
            taste?: string | null;
            default_budget_yuan?: number | null;
            companions?: Array<{ label: string; dietary: string | null }>;
          },
        ) => {
          setProfile(body);
          setDisplayName(body.display_name ?? "");
          setPhone(body.phone ?? "");
          setDietary(body.dietary ?? "");
          setTaste(body.taste ?? "");
          setBudget(
            body.default_budget_yuan ? String(body.default_budget_yuan) : "",
          );
          const first = body.companions?.[0];
          if (first) {
            setCompanionLabel(first.label);
            setCompanionDietary(first.dietary ?? "");
          }
        },
      )
      .catch(() => setError("读不到资料"));
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {
      // ignore
    }
  }, [history]);

  async function saveIdentity(event: FormEvent) {
    event.preventDefault();
    const name = nameDraft.trim();
    if (!name) return;
    setError(null);
    const response = await fetch("/api/personal/identity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      setError("改名失败");
      return;
    }
    const body = (await response.json()) as { name: string };
    setAgentName(body.name);
  }

  async function persistOnboarding(onboarded: boolean) {
    const budgetNumber = budget.trim() ? Number(budget) : null;
    const response = await fetch("/api/personal/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        display_name: displayName.trim() || null,
        phone: phone.trim() || null,
        dietary: dietary.trim() || null,
        taste: taste.trim() || null,
        default_budget_yuan:
          budgetNumber && budgetNumber > 0 ? budgetNumber : null,
        onboarded,
        companions: companionLabel.trim()
          ? [
              {
                label: companionLabel.trim(),
                dietary: companionDietary.trim() || null,
              },
            ]
          : [],
      }),
    });
    if (!response.ok) {
      setError("保存失败");
      return;
    }
    const saved = (await response.json()) as Profile;
    setProfile(saved);
  }

  function skipOnboard() {
    if (onboardStep >= 4) {
      void persistOnboarding(true);
      return;
    }
    setOnboardStep((n) => n + 1);
  }

  function nextOnboard(event: FormEvent) {
    event.preventDefault();
    if (onboardStep >= 4) {
      void persistOnboarding(true);
      return;
    }
    setOnboardStep((n) => n + 1);
  }

  function newChat() {
    setHistory([]);
    setOptions([]);
    setCardsAt(null);
    setRequirements(null);
    setTraceId(null);
    setConversationId(null);
    writeConversationId(null);
    setError(null);
    setMessage("");
    try {
      sessionStorage.removeItem(HISTORY_KEY);
    } catch {
      // ignore
    }
  }

  async function sendText(text: string, priorHistory: Bubble[]) {
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    const nextHistory = [
      ...priorHistory,
      { role: "user" as const, content: text },
    ];
    setHistory(nextHistory);
    setMessage("");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const response = await fetch("/api/personal/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          message: text,
          history: priorHistory,
          ...(profile?.display_name
            ? {
                contact_name: profile.display_name,
                contact_phone: profile.phone ?? "",
              }
            : {}),
          ...(conversationId ? { conversation_id: conversationId } : {}),
          ...(traceId ? { trace_id: traceId } : {}),
          ...(requirements ? { requirements } : {}),
        }),
      });
      const body = (await response.json()) as {
        reply?: string;
        message?: string;
        error?: string;
        options?: PlanOptionCard[];
        requirements?: Record<string, unknown> | null;
        trace_id?: string;
        conversation_id?: string;
        options_replaced?: boolean;
      };
      if (!response.ok) {
        const fail = body.message ?? body.error ?? "没查到，点这里重试";
        setError(fail.includes("重试") ? fail : "没查到，点这里重试");
        setHistory([
          ...nextHistory,
          { role: "assistant", content: "没查到，点这里重试" },
        ]);
        return;
      }
      const answer = body.reply ?? "";
      setHistory([...nextHistory, { role: "assistant", content: answer }]);
      if (
        body.options_replaced === true &&
        Array.isArray(body.options) &&
        body.options.length > 0
      ) {
        setOptions(body.options);
        setCardsAt(nextHistory.length);
      }
      if (body.requirements) setRequirements(body.requirements);
      if (body.trace_id) setTraceId(body.trace_id);
      if (body.conversation_id) {
        setConversationId(body.conversation_id);
        writeConversationId(body.conversation_id);
      }
    } catch (err) {
      const aborted = err instanceof Error && err.name === "AbortError";
      const msg = aborted ? "没查到，点这里重试" : "网络失败，点这里重试";
      setError(msg);
      setHistory([...nextHistory, { role: "assistant", content: msg }]);
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text) return;
    await sendText(text, history);
  }

  async function retryLast() {
    const lastUser = [...history].reverse().find((b) => b.role === "user");
    if (!lastUser || busy) return;
    // 去掉失败后的助手提示，再发同一句
    let cut = history.length;
    while (cut > 0 && history[cut - 1]?.role === "assistant") cut -= 1;
    if (cut > 0 && history[cut - 1]?.role === "user") cut -= 1;
    await sendText(lastUser.content, history.slice(0, cut));
  }

  async function choose(option: PlanOptionCard, index: number) {
    if (!profile?.display_name) {
      setError("请先在资料里填写你的称呼（手机可空）");
      return;
    }
    if (!requirements) {
      setError("请先说出约会或吃饭的需求");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/personal/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          option,
          requirements,
          options,
          selected_index: index,
          contact_name: profile.display_name,
          contact_phone: profile.phone ?? "",
          ...(traceId ? { trace_id: traceId } : {}),
        }),
      });
      const body = (await response.json()) as {
        id?: string;
        plan_url?: string;
        message?: string;
      };
      if (!response.ok || !body.id) {
        setError(body.message ?? "生成方案页失败");
        return;
      }
      window.location.assign(`/plan/${body.id}`);
    } catch {
      setError("网络失败");
    } finally {
      setBusy(false);
    }
  }

  if (!profile) {
    return <p className="text-sm text-neutral-500">加载中…</p>;
  }

  const showWizard = !profile.onboarded;

  const cardsSection = (
    <section className="grid gap-3">
      {options.map((option, index) => (
        <article
          key={option.id}
          className="rounded-xl border border-neutral-200 bg-white p-4 text-sm"
        >
          <p className="font-medium">
            方案 {index + 1}
            {option.restaurant_name ? ` · ${option.restaurant_name}` : ""}
            {option.film_title ? ` · ${option.film_title}` : ""}
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {option.summary_lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-2 text-neutral-600">
            合计约 ¥{formatYuan(option.total_cents)}（虚拟币预估）
            {option.within_budget ? "，在预算内" : ""}
          </p>
          <button
            type="button"
            className="mt-3 rounded bg-neutral-900 px-3 py-2 text-white"
            onClick={() => void choose(option, index)}
          >
            选这套
          </button>
        </article>
      ))}
    </section>
  );

  return (
    <div className="flex flex-col gap-4">
      <header className="space-y-2">
        <p className="text-xs text-neutral-500">个人 Agent · 在商家系统之外</p>
        <p className="flex flex-wrap gap-3 text-sm">
          <a className="underline" href="/profile">
            我的资料
          </a>
          <a className="underline" href="/wallet">
            虚拟钱包
          </a>
          <a className="underline" href={`/cinema/${SEED_CINEMA_ID}`}>
            去影院
          </a>
          <button type="button" className="underline" onClick={newChat}>
            新开对话
          </button>
        </p>
        <h1 className="text-2xl font-semibold">{agentName}</h1>
        <p className="text-sm text-neutral-600">
          说出吃饭或约会的需求。我只走商场、餐厅、影院的公开接口。订位和出票仍要在店家自己的确认页再点一次。
        </p>
        <form
          className="flex flex-wrap items-center gap-2 text-sm"
          onSubmit={(e) => void saveIdentity(e)}
        >
          <label className="text-neutral-600">
            我的 Agent 叫什么
            <input
              className="ml-2 rounded border border-neutral-300 px-2 py-1"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              maxLength={40}
            />
          </label>
          <button
            type="submit"
            className="rounded border border-neutral-400 px-2 py-1"
          >
            改名
          </button>
        </form>
        {profile.display_name ? (
          <p className="text-sm text-neutral-600">
            你的称呼：{profile.display_name}
            {profile.phone ? ` · 手机 ${profile.phone}` : " · 手机未填（可选）"}
            {" · "}
            <a className="underline" href="/profile">
              改资料
            </a>
          </p>
        ) : !showWizard ? (
          <p className="text-sm text-amber-700">
            还没填你的称呼。请先去{" "}
            <a className="underline" href="/profile">
              我的资料
            </a>{" "}
            填写（手机可空）。
          </p>
        ) : null}
        {statusHint ? (
          <p className="text-sm text-amber-700">{statusHint}</p>
        ) : null}
      </header>

      {showWizard ? (
        <form
          className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4"
          onSubmit={nextOnboard}
        >
          <p className="text-xs text-neutral-500">
            第一次打开：第 {onboardStep + 1} / 5 个问题，都可以跳过
          </p>
          {onboardStep === 0 ? (
            <label className="block text-sm">
              你的称呼？
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
          ) : null}
          {onboardStep === 1 ? (
            <label className="block text-sm">
              手机号（可以空着）
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
          ) : null}
          {onboardStep === 2 ? (
            <div className="space-y-2 text-sm">
              <label className="block">
                忌口
                <input
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                  value={dietary}
                  onChange={(e) => setDietary(e.target.value)}
                  placeholder="例如不吃香菜"
                />
              </label>
              <label className="block">
                口味
                <input
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                  value={taste}
                  onChange={(e) => setTaste(e.target.value)}
                />
              </label>
            </div>
          ) : null}
          {onboardStep === 3 ? (
            <div className="space-y-2 text-sm">
              <p>常去的人，只记称呼和忌口（之后可在资料里加多个）</p>
              <input
                className="w-full rounded border border-neutral-300 px-2 py-1"
                placeholder="例如女朋友"
                value={companionLabel}
                onChange={(e) => setCompanionLabel(e.target.value)}
              />
              <input
                className="w-full rounded border border-neutral-300 px-2 py-1"
                placeholder="例如不吃辣"
                value={companionDietary}
                onChange={(e) => setCompanionDietary(e.target.value)}
              />
            </div>
          ) : null}
          {onboardStep === 4 ? (
            <label className="block text-sm">
              默认预算（元）
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                inputMode="numeric"
              />
            </label>
          ) : null}
          <div className="flex gap-2">
            <button
              type="submit"
              className="rounded bg-neutral-900 px-3 py-2 text-sm text-white"
            >
              {onboardStep >= 4 ? "保存" : "下一题"}
            </button>
            <button
              type="button"
              className="rounded border border-neutral-400 px-3 py-2 text-sm"
              onClick={skipOnboard}
            >
              跳过
            </button>
          </div>
        </form>
      ) : null}

      {history.length > 0 ? (
        <section className="flex flex-col gap-3">
          {history.map((bubble, index) => (
            <Fragment key={`${bubble.role}-${index}`}>
              <div
                className={
                  bubble.role === "user"
                    ? "ml-8 rounded-xl bg-neutral-900 px-4 py-3 text-sm text-white"
                    : "mr-4 rounded-xl border border-neutral-200 bg-white px-4 py-3"
                }
              >
                {bubble.role === "assistant" ? (
                  bubble.content.includes("点这里重试") ? (
                    <p className="text-sm">
                      没查到，
                      <button
                        type="button"
                        className="underline"
                        onClick={() => void retryLast()}
                        aria-busy={busy}
                      >
                        点这里重试
                      </button>
                    </p>
                  ) : (
                    <SimpleMarkdown text={bubble.content} />
                  )
                ) : (
                  <p className="whitespace-pre-wrap text-sm">
                    {bubble.content}
                  </p>
                )}
              </div>
              {index === cardsAt && options.length > 0 ? cardsSection : null}
            </Fragment>
          ))}
        </section>
      ) : null}

      {options.length > 0 && (cardsAt == null || cardsAt >= history.length)
        ? cardsSection
        : null}

      {error ? (
        <p className="text-sm text-red-600">
          {error.includes("点这里重试") ? "没查到，" : error}
          {error.includes("重试") ? (
            <button
              type="button"
              className="ml-1 underline"
              onClick={() => void retryLast()}
              aria-busy={busy}
            >
              点这里重试
            </button>
          ) : null}
        </p>
      ) : null}

      <form className="flex gap-2" onSubmit={(e) => void send(e)}>
        <input
          className="flex-1 rounded border border-neutral-300 px-3 py-2"
          placeholder="例如：今晚和女朋友吃饭看电影，预算 400"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <button
          type="submit"
          className="rounded bg-neutral-900 px-4 py-2 text-white"
        >
          {busy ? "查商家中…" : "发送"}
        </button>
      </form>
    </div>
  );
}

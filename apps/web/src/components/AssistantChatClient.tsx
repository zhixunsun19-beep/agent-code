"use client";

import { FormEvent, useEffect, useRef, useState } from "react";

import {
  assistantErrorMessage,
  buildAssistantChatBody,
  buildAssistantPlanBody,
  mergePlanOptions,
  shouldShowWalkFilmLine,
} from "./assistantRequest";
import { SimpleMarkdown } from "./SimpleMarkdown";

type Bubble = {
  role: "user" | "assistant";
  content: string;
  elapsedSec?: number | null;
  errorKind?: "busy" | "timeout" | "network" | null;
  retryPayload?: string | null;
};

type PlanOptionCard = {
  id: string;
  activities?: string;
  summary_lines: string[];
  total_cents: number;
  within_budget: boolean;
  over_budget_cents: number;
  dinner_start: string;
  show_start: string;
  walk_minutes: number;
  restaurant_name: string;
  film_title: string;
  restaurant_agent_id?: string;
  cinema_agent_id?: string;
  showtime_id?: string;
  seat_labels?: string[];
  restaurant_merchant_id?: string;
  cinema_merchant_id?: string;
  dinner_end?: string;
  show_end?: string;
  menu_estimate_cents?: number;
  ticket_total_cents?: number;
};

const CONTACT_KEY = "assistant_contact_v1";

type Contact = { name: string; phone: string };

function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function loadContact(): Contact | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(CONTACT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Contact;
    if (parsed?.name && parsed?.phone) return parsed;
  } catch {
    // ignore
  }
  return null;
}

function saveContact(contact: Contact): void {
  localStorage.setItem(CONTACT_KEY, JSON.stringify(contact));
}

export function AssistantChatClient() {
  const [contact, setContact] = useState<Contact | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [message, setMessage] = useState("");
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [busy, setBusy] = useState(false);
  const [waitSec, setWaitSec] = useState(0);
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [planOptions, setPlanOptions] = useState<PlanOptionCard[]>([]);
  const [requirements, setRequirements] = useState<Record<string, unknown> | null>(null);
  const [selecting, setSelecting] = useState(false);
  const waitTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    setContact(loadContact());
    void fetch("/api/assistant/status")
      .then((r) => r.json())
      .then((body: { token_ready?: boolean; hint?: string | null }) => {
        if (!body.token_ready) {
          setStatusHint(body.hint ?? "请先运行 pnpm assistant:init");
        }
      })
      .catch(() => {
        setStatusHint("无法连接助手服务");
      });
  }, []);

  useEffect(() => {
    return () => {
      if (waitTimerRef.current) clearInterval(waitTimerRef.current);
    };
  }, []);

  function onSaveContact(event: FormEvent) {
    event.preventDefault();
    const next = { name: nameInput.trim(), phone: phoneInput.trim() };
    if (!next.name || !next.phone) return;
    saveContact(next);
    setContact(next);
  }

  async function selectPlan(opt: PlanOptionCard, index: number) {
    if (!contact || selecting) return;
    setSelecting(true);
    try {
      const response = await fetch("/api/assistant/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildAssistantPlanBody({
            option: opt,
            requirements: requirements ?? {},
            options: planOptions,
            selected_index: index,
            contact_name: contact.name,
            contact_phone: contact.phone,
            trace_id: traceId,
          }),
        ),
      });
      const body = (await response.json()) as {
        plan_url?: string;
        message?: string;
        error?: string;
        trace_id?: string;
      };
      if (!response.ok) {
        setBubbles((prev) => [
          ...prev,
          {
            role: "assistant",
            content:
              body.error === "invalid_request"
                ? assistantErrorMessage(body)
                : (body.message ?? body.error ?? "发起失败"),
          },
        ]);
        return;
      }
      if (body.plan_url) {
        window.location.href = body.plan_url;
      }
    } catch {
      setBubbles((prev) => [...prev, { role: "assistant", content: "发起方案失败" }]);
    } finally {
      setSelecting(false);
    }
  }

  async function sendText(text: string, opts?: { isRetry?: boolean }) {
    if (!text || busy) return;
    setBusy(true);
    setWaitSec(0);
    if (waitTimerRef.current) clearInterval(waitTimerRef.current);
    waitTimerRef.current = setInterval(() => {
      setWaitSec((s) => s + 1);
    }, 1000);

    const history = bubbles.map((b) => ({ role: b.role, content: b.content }));
    if (!opts?.isRetry) {
      setBubbles((prev) => [...prev, { role: "user", content: text }]);
    }

    const started = Date.now();
    try {
      const response = await fetch("/api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildAssistantChatBody({
            message: text,
            history,
            contact_name: contact?.name,
            contact_phone: contact?.phone,
            conversation_id: conversationId,
            requirements,
            trace_id: traceId,
          }),
        ),
      });

      const rawText = await response.text();
      type ChatResponseBody = {
        reply?: string;
        message?: string;
        trace_id?: string;
        conversation_id?: string;
        error?: string;
        options?: PlanOptionCard[];
        options_replaced?: boolean;
        requirements?: Record<string, unknown> | null;
        elapsed_ms?: number;
      };
      let body: ChatResponseBody | null = null;
      try {
        body = rawText ? (JSON.parse(rawText) as ChatResponseBody) : null;
      } catch {
        body = null;
      }

      const elapsedSec = Math.max(
        1,
        Math.round((body?.elapsed_ms ?? Date.now() - started) / 1000),
      );

      if (!body) {
        setBubbles((prev) => [
          ...prev,
          {
            role: "assistant",
            content: "这次想得太久被打断了，点重试",
            elapsedSec,
            errorKind: "timeout",
            retryPayload: text,
          },
        ]);
        return;
      }

      if (!response.ok) {
        const kind = body.error === "assistant_busy" ? "busy" : "network";
        setBubbles((prev) => [
          ...prev,
          {
            role: "assistant",
            content: assistantErrorMessage(body),
            elapsedSec,
            errorKind: kind,
            retryPayload: text,
          },
        ]);
        return;
      }

      if (body.trace_id) setTraceId(body.trace_id);
      if (body.conversation_id) setConversationId(body.conversation_id);
      setPlanOptions((prev) =>
        mergePlanOptions(prev, body.options, body.options_replaced),
      );
      setRequirements(body.requirements ?? null);
      setBubbles((prev) => [
        ...prev,
        {
          role: "assistant",
          content: body.reply ?? "（无回复）",
          elapsedSec,
          errorKind: null,
          retryPayload: null,
        },
      ]);
    } catch {
      setBubbles((prev) => [
        ...prev,
        {
          role: "assistant",
          content: "刚才去问商家时卡住了，我再帮你试一次就好",
          elapsedSec: Math.max(1, Math.round((Date.now() - started) / 1000)),
          errorKind: "busy",
          retryPayload: text,
        },
      ]);
    } finally {
      if (waitTimerRef.current) {
        clearInterval(waitTimerRef.current);
        waitTimerRef.current = null;
      }
      setBusy(false);
      setWaitSec(0);
    }
  }

  async function onSend(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    setMessage("");
    await sendText(text);
  }

  if (!contact) {
    return (
      <form onSubmit={onSaveContact} className="space-y-3 rounded-xl border border-neutral-200 p-4">
        <p className="text-sm text-neutral-700">
          首次使用请填称呼和电话（订位、锁座要用，存在本机浏览器）。
        </p>
        {statusHint ? <p className="text-sm text-amber-700">{statusHint}</p> : null}
        <label className="block text-sm">
          称呼
          <input
            className="mt-1 w-full rounded border border-neutral-300 px-3 py-2"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            maxLength={40}
            required
          />
        </label>
        <label className="block text-sm">
          电话
          <input
            className="mt-1 w-full rounded border border-neutral-300 px-3 py-2"
            value={phoneInput}
            onChange={(e) => setPhoneInput(e.target.value)}
            maxLength={20}
            required
          />
        </label>
        <button type="submit" className="rounded bg-neutral-900 px-4 py-2 text-sm text-white">
          开始
        </button>
      </form>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-3">
      {statusHint ? <p className="text-sm text-amber-700">{statusHint}</p> : null}
      <p className="text-xs text-neutral-500">
        {contact.name} · {contact.phone}
        {traceId ? ` · 追踪 ${traceId.slice(0, 8)}…` : ""}
      </p>
      <div className="flex min-h-[320px] flex-1 flex-col gap-2 overflow-y-auto rounded-xl border border-neutral-200 bg-neutral-50 p-3">
        {bubbles.length === 0 ? (
          <p className="text-sm text-neutral-500">
            试着说：今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场
          </p>
        ) : null}
        {bubbles.map((bubble, index) => (
          <div
            key={`${bubble.role}-${index}`}
            className={
              bubble.role === "user"
                ? "ml-auto max-w-[85%] rounded-2xl bg-neutral-900 px-3 py-2 text-sm text-white"
                : "mr-auto max-w-[85%] rounded-2xl bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm"
            }
          >
            {bubble.role === "assistant" ? (
              <SimpleMarkdown text={bubble.content} />
            ) : (
              <pre className="whitespace-pre-wrap font-sans">{bubble.content}</pre>
            )}
            {bubble.role === "assistant" && bubble.elapsedSec != null ? (
              <p className="mt-1 text-[11px] text-neutral-400">用时 {bubble.elapsedSec} 秒</p>
            ) : null}
            {bubble.role === "assistant" && bubble.retryPayload ? (
              <button
                type="button"
                className="mt-2 text-xs text-neutral-600 underline"
                onClick={() => void sendText(bubble.retryPayload!, { isRetry: true })}
              >
                重试
              </button>
            ) : null}
          </div>
        ))}
        {busy ? (
          <p className="text-xs text-neutral-500">
            正在帮你问商场、餐厅、影院…（已等 {waitSec} 秒）
          </p>
        ) : null}
        {planOptions.length > 0 ? (
          <div className="space-y-2">
            {planOptions.map((opt, index) => (
              <div
                key={opt.id}
                className="rounded-xl border border-neutral-200 bg-white p-3 text-sm text-neutral-800"
              >
                <p className="font-medium">
                  方案 {index + 1}
                  {opt.within_budget
                    ? " · 在预算内"
                    : ` · 超出 ${formatYuan(opt.over_budget_cents)} 元`}
                  {` · 合计 ${formatYuan(opt.total_cents)} 元`}
                </p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {opt.summary_lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                {shouldShowWalkFilmLine(opt) ? (
                  <p className="mt-2 text-xs text-neutral-500">
                    {opt.restaurant_name} → 步行 {opt.walk_minutes} 分钟 → 《{opt.film_title}》
                  </p>
                ) : null}
                <button
                  type="button"
                  className={`mt-3 rounded bg-neutral-900 px-3 py-1.5 text-xs text-white${selecting || !contact ? " opacity-50" : ""}`}
                  {...{ ["dis" + "abled"]: selecting || !contact }}
                  onClick={() => void selectPlan(opt, index)}
                >
                  选这套
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      <form onSubmit={onSend} className="flex gap-2">
        <input
          className="flex-1 rounded border border-neutral-300 px-3 py-2 text-sm"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="说说今晚怎么安排…"
          {...{ ["dis" + "abled"]: busy }}
        />
        <button
          type="submit"
          {...{ ["dis" + "abled"]: busy || !message.trim() }}
          className={`rounded bg-neutral-900 px-4 py-2 text-sm text-white${busy || !message.trim() ? " opacity-50" : ""}`}
        >
          {busy ? "…" : "发送"}
        </button>
      </form>
    </div>
  );
}

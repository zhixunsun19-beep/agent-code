"use client";

import { FormEvent, useEffect, useState } from "react";

type Bubble = { role: "user" | "assistant"; content: string };

type PlanOptionCard = {
  id: string;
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
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [planOptions, setPlanOptions] = useState<PlanOptionCard[]>([]);
  const [requirements, setRequirements] = useState<Record<string, unknown> | null>(null);
  const [selecting, setSelecting] = useState(false);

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
        body: JSON.stringify({
          option: opt,
          requirements: requirements ?? {},
          options: planOptions,
          selected_index: index,
          contact_name: contact.name,
          contact_phone: contact.phone,
          trace_id: traceId,
        }),
      });
      const body = (await response.json()) as { plan_url?: string; message?: string; error?: string };
      if (!response.ok) {
        setBubbles((prev) => [
          ...prev,
          { role: "assistant", content: body.message ?? body.error ?? "发起失败" },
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

    async function onSend(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setMessage("");
    const history = bubbles.map((b) => ({ role: b.role, content: b.content }));
    setBubbles((prev) => [...prev, { role: "user", content: text }]);

    try {
      const response = await fetch("/api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history,
          contact_name: contact?.name,
          contact_phone: contact?.phone,
        }),
      });
      const body = (await response.json()) as {
        reply?: string;
        message?: string;
        trace_id?: string;
        error?: string;
        options?: PlanOptionCard[];
        requirements?: Record<string, unknown> | null;
      };
      if (!response.ok) {
        setBubbles((prev) => [
          ...prev,
          {
            role: "assistant",
            content: body.message ?? body.error ?? "请求失败，请稍后再试",
          },
        ]);
        return;
      }
      if (body.trace_id) setTraceId(body.trace_id);
      setPlanOptions(Array.isArray(body.options) ? body.options : []);
      setRequirements(body.requirements ?? null);
      setBubbles((prev) => [
        ...prev,
        { role: "assistant", content: body.reply ?? "（无回复）" },
      ]);
    } catch {
      setBubbles((prev) => [
        ...prev,
        { role: "assistant", content: "网络异常，请稍后再试" },
      ]);
    } finally {
      setBusy(false);
    }
  }

  if (!contact) {
    return (
      <form onSubmit={onSaveContact} className="space-y-3 rounded-xl border border-neutral-200 p-4">
        <p className="text-sm text-neutral-700">首次使用请填称呼和电话（订位、锁座要用，存在本机浏览器）。</p>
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
        <button
          type="submit"
          className="rounded bg-neutral-900 px-4 py-2 text-sm text-white"
        >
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
            <pre className="whitespace-pre-wrap font-sans">{bubble.content}</pre>
          </div>
        ))}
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
                <p className="mt-2 text-xs text-neutral-500">
                  {opt.restaurant_name} → 步行 {opt.walk_minutes} 分钟 → 《{opt.film_title}》
                </p>
                <button
                  type="button"
                  className="mt-3 rounded bg-neutral-900 px-3 py-1.5 text-xs text-white disabled:opacity-50"
                  disabled={selecting || !contact}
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
          disabled={busy}
        />
        <button
          type="submit"
          disabled={busy || !message.trim()}
          className="rounded bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-50"
        >
          {busy ? "…" : "发送"}
        </button>
      </form>
    </div>
  );
}

"use client";

import { FormEvent, useEffect, useState } from "react";

type PlanOptionCard = {
  id: string;
  summary_lines: string[];
  total_cents: number;
  within_budget: boolean;
  restaurant_name?: string;
  film_title?: string;
};

type Contact = { name: string; phone: string };

const CONTACT_KEY = "personal_contact_v1";

function loadContact(): Contact | null {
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

function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

export function PersonalChatClient() {
  const [agentName, setAgentName] = useState("至洵的 Agent");
  const [nameDraft, setNameDraft] = useState("至洵的 Agent");
  const [statusHint, setStatusHint] = useState<string | null>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [message, setMessage] = useState("");
  const [reply, setReply] = useState("");
  const [options, setOptions] = useState<PlanOptionCard[]>([]);
  const [requirements, setRequirements] = useState<Record<string, unknown> | null>(null);
  const [traceId, setTraceId] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const saved = loadContact();
    setContact(saved);
    if (saved) {
      setContactName(saved.name);
      setContactPhone(saved.phone);
    }
    void fetch("/api/personal/identity")
      .then((r) => r.json())
      .then((body: { name?: string; token_ready?: boolean; hint?: string | null }) => {
        if (body.name) {
          setAgentName(body.name);
          setNameDraft(body.name);
        }
        if (!body.token_ready) {
          setStatusHint(body.hint ?? "请先运行 pnpm personal:init");
        }
      })
      .catch(() => setStatusHint("无法连接个人 Agent 服务"));
  }, []);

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

  function saveContact(event: FormEvent) {
    event.preventDefault();
    const next = { name: contactName.trim(), phone: contactPhone.trim() };
    if (!next.name || next.phone.length < 5) return;
    localStorage.setItem(CONTACT_KEY, JSON.stringify(next));
    setContact(next);
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    const nextHistory = [...history, { role: "user" as const, content: text }];
    try {
      const response = await fetch("/api/personal/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history,
          ...(contact ? { contact_name: contact.name, contact_phone: contact.phone } : {}),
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
        setError(body.message ?? body.error ?? "发送失败");
        return;
      }
      const answer = body.reply ?? "";
      setReply(answer);
      setHistory([...nextHistory, { role: "assistant", content: answer }]);
      if (body.options_replaced !== false && Array.isArray(body.options)) {
        setOptions(body.options);
      }
      if (body.requirements) setRequirements(body.requirements);
      if (body.trace_id) setTraceId(body.trace_id);
      if (body.conversation_id) setConversationId(body.conversation_id);
      setMessage("");
    } catch {
      setError("网络失败");
    } finally {
      setBusy(false);
    }
  }

  async function choose(option: PlanOptionCard, index: number) {
    if (!contact || !requirements) {
      setError("请先填写称呼和手机，并说出约会或吃饭的需求");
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
          contact_name: contact.name,
          contact_phone: contact.phone,
          ...(traceId ? { trace_id: traceId } : {}),
        }),
      });
      const body = (await response.json()) as { id?: string; plan_url?: string; message?: string };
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

  return (
    <div className="flex flex-col gap-4">
      <header className="space-y-2">
        <p className="text-xs text-neutral-500">个人 Agent · 在商家系统之外</p>
        <p className="flex gap-3 text-sm">
          <a className="underline" href="/profile">
            我的资料
          </a>
          <a className="underline" href="/wallet">
            虚拟钱包
          </a>
        </p>
        <h1 className="text-2xl font-semibold">{agentName}</h1>
        <p className="text-sm text-neutral-600">
          说出吃饭或约会的需求。我只走商场、餐厅、影院的公开接口。订位和出票仍要在店家自己的确认页再点一次。
        </p>
        <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => void saveIdentity(e)}>
          <label className="text-neutral-600">
            名字
            <input
              className="ml-2 rounded border border-neutral-300 px-2 py-1"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              maxLength={40}
            />
          </label>
          <button type="submit" className="rounded border border-neutral-400 px-2 py-1">
            改名
          </button>
        </form>
        {statusHint ? <p className="text-sm text-amber-700">{statusHint}</p> : null}
      </header>

      {contact ? (
        <p className="text-sm text-neutral-600">
          以 {contact.name} 的身份联系店家（{contact.phone}）
        </p>
      ) : (
        <form className="flex flex-wrap gap-2 text-sm" onSubmit={saveContact}>
          <input
            className="rounded border border-neutral-300 px-2 py-1"
            placeholder="称呼"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
          />
          <input
            className="rounded border border-neutral-300 px-2 py-1"
            placeholder="手机"
            value={contactPhone}
            onChange={(e) => setContactPhone(e.target.value)}
          />
          <button type="submit" className="rounded bg-neutral-900 px-3 py-1 text-white">
            保存
          </button>
        </form>
      )}

      {reply ? (
        <section className="whitespace-pre-wrap rounded-xl border border-neutral-200 bg-white p-4 text-sm">
          {reply}
        </section>
      ) : null}

      {options.length > 0 ? (
        <section className="grid gap-3">
          {options.map((option, index) => (
            <article key={option.id} className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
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
                合计约 {formatYuan(option.total_cents)} 元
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
      ) : null}

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <form className="flex gap-2" onSubmit={(e) => void send(e)}>
        <input
          className="flex-1 rounded border border-neutral-300 px-3 py-2"
          placeholder="例如：今晚和女朋友吃饭看电影，预算 400"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <button type="submit" className="rounded bg-neutral-900 px-4 py-2 text-white">
          {busy ? "查商家中…" : "发送"}
        </button>
      </form>
    </div>
  );
}

"use client";

import { FormEvent, useEffect, useState } from "react";

type Bubble = { role: "user" | "assistant"; content: string };

const CONTACT_KEY = "assistant_contact_v1";

type Contact = { name: string; phone: string };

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

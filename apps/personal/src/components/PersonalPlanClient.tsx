"use client";

import { useCallback, useEffect, useState } from "react";

type TimelineEntry = {
  at: string;
  agent_name: string | null;
  agent_type: string | null;
  skill: string;
  summary: string;
  duration_ms: number | null;
};

type PlanView = {
  id: string;
  status: string;
  arranged?: boolean;
  message?: string | null;
  note?: string | null;
  reservation_confirm_url?: string | null;
  ticket_confirm_url?: string | null;
  reservation_status?: string | null;
  ticket_status?: string | null;
  ticket_order_id?: string | null;
  payment_status?: string | null;
  pickup_code?: string | null;
  selected_option?: { summary_lines?: string[] } | null;
};

const CONTACT_KEY = "personal_contact_v1";

function loadContact(): { name: string; phone: string } | null {
  try {
    const raw = localStorage.getItem(CONTACT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { name?: string; phone?: string };
    if (parsed.name && parsed.phone) return { name: parsed.name, phone: parsed.phone };
  } catch {
    // ignore
  }
  return null;
}

export function PersonalPlanClient({ planId }: { planId: string }) {
  const [data, setData] = useState<PlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);

  const load = useCallback(async () => {
    const response = await fetch(`/api/personal/plans/${encodeURIComponent(planId)}`);
    if (response.status === 404) {
      setError("方案不存在");
      return;
    }
    if (!response.ok) {
      setError("加载失败");
      return;
    }
    setData((await response.json()) as PlanView);
    setError(null);
    const tl = await fetch(`/api/personal/plans/${encodeURIComponent(planId)}/timeline`);
    if (tl.ok) {
      const body = (await tl.json()) as { entries?: TimelineEntry[] };
      setTimeline(Array.isArray(body.entries) ? body.entries : []);
    }
  }, [planId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [load]);

  async function payTicket(orderId: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/personal/ticket-payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket_order_id: orderId }),
      });
      const body = (await response.json()) as { id?: string; error?: string };
      if (!response.ok || !body.id) {
        setError("还不能付款");
        return;
      }
      window.location.assign(`/pay/${body.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function bookPlan() {
    const contact = loadContact();
    if (!contact) {
      setError("缺少称呼电话，请回首页填写");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/personal/plans/${encodeURIComponent(planId)}/book`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_name: contact.name,
          contact_phone: contact.phone,
        }),
      });
      if (!response.ok) {
        setError("发起订位失败");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) {
    return (
      <main className="mx-auto max-w-xl px-4 py-10">
        <h1 className="text-xl font-semibold">方案</h1>
        <p className="mt-4 text-neutral-600">{error}</p>
        <a className="mt-4 inline-block text-sm underline" href="/">
          回首页
        </a>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="mx-auto max-w-xl px-4 py-10">
        <p className="text-neutral-500">加载中…</p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-10">
      <header>
        <a className="text-sm text-neutral-500 underline" href="/">
          回 {`至洵的 Agent`}
        </a>
        <h1 className="mt-2 text-2xl font-semibold">方案</h1>
        {data.arranged || data.status === "arranged" ? (
          <p className="mt-2 text-lg text-emerald-700">约会安排好了</p>
        ) : data.status === "draft" ? (
          <p className="mt-2 text-sm text-neutral-600">
            方案已选好。点「发起订位」后，再分别去店家确认页点一次确认。
          </p>
        ) : (
          <p className="mt-2 text-sm text-neutral-600">请分别在餐厅、影院确认页点确认。本页大约每 5 秒刷新。</p>
        )}
      </header>

      {data.selected_option?.summary_lines ? (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {data.selected_option.summary_lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}

      {data.status === "draft" ? (
        <button
          type="button"
          className="w-fit rounded bg-neutral-900 px-4 py-2 text-white"
          onClick={() => void bookPlan()}
        >
          {busy ? "发起中…" : "发起订位"}
        </button>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
          <p className="font-medium">订位：{data.reservation_status ?? "尚未发起"}</p>
          {data.reservation_confirm_url ? (
            <a className="mt-3 inline-block rounded bg-neutral-900 px-3 py-2 text-white" href={data.reservation_confirm_url}>
              去确认
            </a>
          ) : null}
        </div>
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
          <p className="font-medium">
            电影票：{data.payment_status === "paid_virtual" ? "已付（虚拟币）" : (data.ticket_status ?? "尚未发起")}
          </p>
          {data.ticket_status === "issued" && data.payment_status !== "paid_virtual" && data.ticket_order_id ? (
            <button
              type="button"
              className="mt-3 rounded bg-neutral-900 px-3 py-2 text-white"
              onClick={() => void payTicket(data.ticket_order_id!)}
            >
              付电影票（虚拟币）
            </button>
          ) : null}
          {data.ticket_confirm_url ? (
            <a className="mt-3 inline-block rounded bg-neutral-900 px-3 py-2 text-white" href={data.ticket_confirm_url}>
              去确认
            </a>
          ) : null}
        </div>
      </section>

      {data.pickup_code ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">取票码：{data.pickup_code}</p>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      <aside className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
        <button type="button" className="font-medium underline" onClick={() => setTimelineOpen((v) => !v)}>
          {timelineOpen ? "收起幕后" : "展开幕后"}
        </button>
        {timelineOpen ? (
          <ol className="mt-3 space-y-2">
            {timeline.map((entry, index) => (
              <li key={`${entry.at}-${index}`}>
                <p>
                  {entry.agent_name ?? "商家"} · {entry.summary}
                </p>
              </li>
            ))}
          </ol>
        ) : null}
      </aside>
    </main>
  );
}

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
  pickup_code?: string | null;
  selected_option?: {
    summary_lines?: string[];
    restaurant_name?: string;
    film_title?: string;
    dinner_start?: string;
    show_start?: string;
    show_end?: string;
    walk_minutes?: number;
  } | null;
};

const CONTACT_KEY = "assistant_contact_v1";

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

export function AssistantPlanClient({ planId }: { planId: string }) {
  const [data, setData] = useState<PlanView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);

  const load = useCallback(async () => {
    const response = await fetch(`/api/assistant/plans/${encodeURIComponent(planId)}`);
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
    const tl = await fetch(`/api/assistant/plans/${encodeURIComponent(planId)}/timeline`);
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

  async function bookPlan() {
    const contact = loadContact();
    if (!contact) {
      setError("缺少称呼电话，请回助理页填写");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/assistant/plans/${encodeURIComponent(planId)}/book`, {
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

  async function rearrange() {
    const contact = loadContact();
    if (!contact) {
      setError("缺少称呼电话，请回助理页填写");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/assistant/plans/${encodeURIComponent(planId)}/rearrange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contact_name: contact.name,
          contact_phone: contact.phone,
        }),
      });
      if (!response.ok) {
        setError("重新安排失败");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function cancelAll() {
    setBusy(true);
    try {
      const response = await fetch(
        `/api/assistant/plans/${encodeURIComponent(planId)}/cancel-all`,
        { method: "POST" },
      );
      if (!response.ok) {
        setError("取消失败");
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
        <h1 className="text-xl font-semibold">约会方案</h1>
        <p className="mt-4 text-neutral-600">{error}</p>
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

  const opt = data.selected_option;

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-10">
      <header>
        <h1 className="text-2xl font-semibold">约会方案</h1>
        {data.arranged || data.status === "arranged" ? (
          <p className="mt-2 text-lg text-emerald-700">约会安排好了</p>
        ) : data.status === "draft" ? (
          <p className="mt-2 text-sm text-neutral-600">
            方案已选好。点下面「发起订位」后，再分别去店家确认页点一次确认。
          </p>
        ) : (
          <p className="mt-2 text-sm text-neutral-600">
            请分别在餐厅、影院确认页点确认；本页约每 5 秒刷新状态。
          </p>
        )}
      </header>

      {opt?.summary_lines ? (
        <section className="space-y-1 text-sm">
          <h2 className="font-medium">时间线</h2>
          <ul className="list-disc space-y-1 pl-5">
            {opt.summary_lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.status === "draft" ? (
        <section className="rounded-xl border border-neutral-200 p-4 text-sm">
          <button
            type="button"
            className={`rounded bg-neutral-900 px-4 py-2 text-white${busy ? " opacity-50" : ""}`}
            {...{ ["dis" + "abled"]: busy }}
            onClick={() => void bookPlan()}
          >
            发起订位
          </button>
          <p className="mt-2 text-xs text-neutral-500">
            只会向商家发起待确认的订位/锁座；还要你在确认页再点一次才算订好。
          </p>
        </section>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-neutral-200 p-4 text-sm">
          <p className="font-medium">订位：{data.reservation_status ?? (data.status === "draft" ? "尚未发起" : "未知")}</p>
          {data.reservation_confirm_url ? (
            <a
              className="mt-3 inline-block rounded bg-neutral-900 px-3 py-2 text-white"
              href={data.reservation_confirm_url}
              target="_blank"
              rel="noreferrer"
            >
              去确认
            </a>
          ) : null}
        </div>
        <div className="rounded-xl border border-neutral-200 p-4 text-sm">
          <p className="font-medium">电影票：{data.ticket_status ?? (data.status === "draft" ? "尚未发起" : "未知")}</p>
          {data.ticket_confirm_url ? (
            <a
              className="mt-3 inline-block rounded bg-neutral-900 px-3 py-2 text-white"
              href={data.ticket_confirm_url}
              target="_blank"
              rel="noreferrer"
            >
              去确认
            </a>
          ) : null}
        </div>
      </section>

      {data.pickup_code ? (
        <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
          <p>取票码：{data.pickup_code}</p>
        </section>
      ) : null}

      {data.status === "partial_failed" ? (
        <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
          <p>{data.note ?? data.message ?? "有一项未完成"}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded bg-neutral-900 px-3 py-2 text-white"
              onClick={() => void rearrange()}
            >
              重新安排这一项
            </button>
            <button
              type="button"
              className="rounded border border-neutral-400 px-3 py-2"
              onClick={() => void cancelAll()}
            >
              全部取消
            </button>
          </div>
        </section>
      ) : null}

      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {busy ? <p className="text-xs text-neutral-500">处理中…</p> : null}

      <aside className="rounded-xl border border-neutral-200 p-4 text-sm">
        <button
          type="button"
          className="font-medium underline"
          onClick={() => setTimelineOpen((v) => !v)}
        >
          {timelineOpen ? "收起幕后" : "展开幕后"}
        </button>
        {timelineOpen ? (
          <ol className="mt-3 space-y-2">
            {timeline.length === 0 ? (
              <li className="text-neutral-500">暂无记录</li>
            ) : (
              timeline.map((entry, index) => (
                <li key={`${entry.at}-${entry.skill}-${index}`} className="border-l-2 border-neutral-300 pl-3">
                  <p className="text-xs text-neutral-500">{new Date(entry.at).toLocaleString()}</p>
                  <p>
                    {entry.agent_name ?? "未知 Agent"}
                    {entry.agent_type ? `（${entry.agent_type}）` : ""} · {entry.skill}
                  </p>
                  <p className="text-neutral-700">{entry.summary}
                    {entry.duration_ms != null ? ` · ${entry.duration_ms}ms` : ""}
                  </p>
                </li>
              ))
            )}
          </ol>
        ) : null}
      </aside>
    </main>
  );
}

"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";

import { AgentAvatar } from "./AgentAvatar";
import { useAgentStatuses } from "../lib/useAgentStatuses";

import {
  formatBeijingChinese,
  formatChineseDay,
  formatYuan,
  planHeadline,
  statusToZh,
} from "../lib/statusZh";

type TimelineEntry = {
  at: string;
  agent_name: string | null;
  agent_type: string | null;
  skill: string;
  summary: string;
  duration_ms: number | null;
};

type SelectedOption = {
  summary_lines?: string[];
  dinner_start?: string | null;
  show_start?: string | null;
  seat_labels?: string[];
  restaurant_agent_id?: string | null;
  cinema_agent_id?: string | null;
  restaurant_name?: string | null;
  restaurant_address?: string | null;
  restaurant_floor?: number | null;
  cinema_name?: string | null;
  cinema_address?: string | null;
  cinema_floor?: number | null;
  film_title?: string | null;
  party_size?: number;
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
  refund_cents?: number | null;
  pickup_code?: string | null;
  selected_option?: SelectedOption | null;
  requirements?: { date?: string } | null;
};

type Profile = { display_name: string | null; phone: string | null };

export function PersonalPlanClient({
  planId,
  devTools = false,
}: {
  planId: string;
  /** 只在开发模式（PERSONAL_DEV_TOOLS=1 或 ?dev=1）下显示「给开发者看」 */
  devTools?: boolean;
}) {
  const [data, setData] = useState<PlanView | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [phoneDraft, setPhoneDraft] = useState("");
  const [needPhone, setNeedPhone] = useState(false);
  const [refundUrl, setRefundUrl] = useState<string | null>(null);
  const [askSavePhone, setAskSavePhone] = useState<string | null>(null);
  const [phoneAsk, setPhoneAsk] = useState<string | null>(null);
  const [cancelUrl, setCancelUrl] = useState<string | null>(null);
  // 方案里的店铺 agent id：头像状态一次请求拿全（页面不可见时 hook 自动停）
  const avatarAgentIds = [
    data?.selected_option?.restaurant_agent_id,
    data?.selected_option?.cinema_agent_id,
  ].filter((id): id is string => typeof id === "string" && id.length > 0);
  const avatarStates = useAgentStatuses(avatarAgentIds);

  const load = useCallback(async () => {
    const response = await fetch(
      `/api/personal/plans/${encodeURIComponent(planId)}`,
    );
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
    if (!devTools) return;
    const tl = await fetch(
      `/api/personal/plans/${encodeURIComponent(planId)}/timeline`,
    );
    if (tl.ok) {
      const body = (await tl.json()) as { entries?: TimelineEntry[] };
      setTimeline(Array.isArray(body.entries) ? body.entries : []);
    }
  }, [planId, devTools]);

  useEffect(() => {
    void load();
    void fetch("/api/personal/profile")
      .then((r) => r.json())
      .then((body: Profile) => {
        setProfile(body);
        setPhoneDraft(body.phone ?? "");
      })
      .catch(() => undefined);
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

  async function bookPlan(event?: FormEvent) {
    event?.preventDefault();
    const name = profile?.display_name?.trim();
    if (!name) {
      setError("请先在资料里填写你的称呼");
      return;
    }
    const phone = (phoneDraft || profile?.phone || "").trim();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/personal/plans/${encodeURIComponent(planId)}/book`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contact_name: name,
            contact_phone: phone,
          }),
        },
      );
      const body = (await response.json()) as {
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        if (body.error === "phone_required") {
          // 店家要求手机号：就在这里补填，再点一次
          setNeedPhone(true);
          setPhoneAsk(
            body.message ?? "店家需要留手机号才能确认，请在下面填一下",
          );
        } else if (body.error === "contact_required") {
          setError(body.message ?? "需要称呼才能订位");
        } else {
          setError(body.message ?? "发起订位失败");
        }
        return;
      }
      setNeedPhone(false);
      setPhoneAsk(null);
      if (phone && phone !== (profile?.phone ?? "").trim()) {
        setAskSavePhone(phone);
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function savePhoneToProfile(yes: boolean) {
    if (!yes || !askSavePhone) {
      setAskSavePhone(null);
      return;
    }
    await fetch("/api/personal/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        display_name: profile?.display_name ?? null,
        phone: askSavePhone,
        onboarded: true,
      }),
    });
    setProfile((p) => (p ? { ...p, phone: askSavePhone } : p));
    setAskSavePhone(null);
  }

  async function requestRefund() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/personal/plans/${encodeURIComponent(planId)}/refund`,
        {
          method: "POST",
        },
      );
      const body = (await response.json()) as {
        ticket_refund_url?: string | null;
        message?: string;
        already_refunded?: boolean;
      };
      if (!response.ok) {
        setError(body.message ?? "发起退票失败");
        return;
      }
      if (body.ticket_refund_url) {
        setRefundUrl(body.ticket_refund_url);
      } else if (body.already_refunded) {
        setError("已经退过了");
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function cancelReservation() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/personal/plans/${encodeURIComponent(planId)}/cancel-all`,
        {
          method: "POST",
        },
      );
      const body = (await response.json()) as {
        reservation_cancel_url?: string;
        message?: string;
      };
      if (!response.ok) {
        setError(body.message ?? "发起取消失败");
        return;
      }
      if (body.reservation_cancel_url)
        setCancelUrl(body.reservation_cancel_url);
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

  const opt = data.selected_option;
  const dateIso = opt?.dinner_start || opt?.show_start || null;
  const dateLabel = dateIso
    ? formatChineseDay(dateIso)
    : data.requirements?.date
      ? formatChineseDay(`${data.requirements.date}T12:00:00+08:00`)
      : null;
  const seats = opt?.seat_labels?.length ? opt.seat_labels.join("、") : null;
  const places: { text: string; category: "餐厅" | "影院"; name: string; agentId: string | null }[] = [];
  if (opt?.restaurant_name) {
    const floor =
      opt.restaurant_floor != null ? `${opt.restaurant_floor} 楼` : null;
    places.push({
      text: [opt.restaurant_name, opt.restaurant_address, floor]
        .filter(Boolean)
        .join(" · "),
      category: "餐厅",
      name: opt.restaurant_name,
      agentId: opt.restaurant_agent_id ?? null,
    });
  }
  if (opt?.cinema_name) {
    const floor = opt.cinema_floor != null ? `${opt.cinema_floor} 楼` : null;
    places.push({
      text: [opt.cinema_name, opt.cinema_address, floor].filter(Boolean).join(" · "),
      category: "影院",
      name: opt.cinema_name,
      agentId: opt.cinema_agent_id ?? null,
    });
  }

  const reservationPending = data.reservation_status === "pending_confirm";
  const ticketPending = data.ticket_status === "pending_confirm";
  const ticketIssued = data.ticket_status === "issued";
  const ticketRefunded = data.ticket_status === "refunded";
  const paidVirtual = data.payment_status === "paid_virtual";
  const showPay = ticketIssued && !paidVirtual && Boolean(data.ticket_order_id);
  const showRefund =
    ticketIssued && !ticketRefunded && Boolean(data.ticket_order_id);
  const refundCents = data.refund_cents ?? 0;
  const ticketLabel = ticketRefunded
    ? refundCents > 0
      ? `已退款 ¥${formatYuan(refundCents)}（已退回钱包）`
      : "已退票（没付过款，不涉及退钱）"
    : paidVirtual
      ? "已付（虚拟币）"
      : statusToZh(data.ticket_status);
  const tableStillBooked =
    ticketRefunded && data.reservation_status === "confirmed";
  const headline = planHeadline(data);
  const dinnerLabel = opt?.dinner_start
    ? formatBeijingChinese(opt.dinner_start)
    : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-10">
      <header>
        <a className="text-sm text-neutral-500 underline" href="/">
          回首页
        </a>
        <h1 className="mt-2 text-2xl font-semibold">方案</h1>
        <p
          className={
            headline.tone === "done"
              ? "mt-2 text-lg text-emerald-700"
              : "mt-2 text-sm text-neutral-600"
          }
        >
          {headline.text}
        </p>
      </header>

      <dl className="grid gap-2 text-sm">
        {dateLabel ? (
          <div className="flex gap-2">
            <dt className="text-neutral-500">日期</dt>
            <dd>{dateLabel}</dd>
          </div>
        ) : null}
        {seats ? (
          <div className="flex gap-2">
            <dt className="text-neutral-500">座位</dt>
            <dd>{seats}</dd>
          </div>
        ) : null}
        {places.length > 0 ? (
          <div className="flex gap-2">
            <dt className="shrink-0 text-neutral-500">地址</dt>
            <dd className="space-y-1">
              {places.map((place) => (
                <p key={place.text} className="flex items-center gap-2">
                  <AgentAvatar
                    category={place.category}
                    state={(place.agentId && avatarStates[place.agentId]) || "idle"}
                    size={28}
                    label={place.name}
                  />
                  <span>{place.text}</span>
                </p>
              ))}
            </dd>
          </div>
        ) : null}
      </dl>

      {opt?.summary_lines ? (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {opt.summary_lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}

      {data.status === "draft" ? (
        <div className="space-y-3">
          <form
            className="space-y-2 text-sm"
            onSubmit={(e) => void bookPlan(e)}
          >
            <p className="text-neutral-600">
              以资料里的称呼「{profile?.display_name ?? "（请先去资料填写）"}
              」订位。手机可选，店家需要时可在此填写。
            </p>
            {phoneAsk ? (
              <p className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-800">
                {phoneAsk}
              </p>
            ) : null}
            <label className="block">
              {needPhone
                ? "手机（店家要求，仅本次订位）"
                : "手机（可选，仅本次订位）"}
              <input
                className="mt-1 w-full rounded border border-neutral-300 px-2 py-1"
                value={phoneDraft}
                onChange={(e) => setPhoneDraft(e.target.value)}
                placeholder="可不填"
              />
            </label>
            <button
              type="submit"
              className="rounded bg-neutral-900 px-4 py-2 text-white"
            >
              {busy ? "发起中…" : "发起订位"}
            </button>
          </form>
        </div>
      ) : null}

      {askSavePhone ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
          <p>要把手机号 {askSavePhone} 存进资料吗？</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded bg-neutral-900 px-3 py-1 text-white"
              onClick={() => void savePhoneToProfile(true)}
            >
              要
            </button>
            <button
              type="button"
              className="rounded border border-neutral-400 px-3 py-1"
              onClick={() => void savePhoneToProfile(false)}
            >
              不用
            </button>
          </div>
        </div>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
          <p className="font-medium">
            订位：{statusToZh(data.reservation_status)}
          </p>
          {reservationPending && data.reservation_confirm_url ? (
            <a
              className="mt-3 inline-block rounded bg-neutral-900 px-3 py-2 text-white"
              href={data.reservation_confirm_url}
            >
              去确认
            </a>
          ) : null}
        </div>
        <div className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4 text-sm">
          <p className="font-medium">电影票：{ticketLabel}</p>
          {ticketPending && data.ticket_confirm_url ? (
            <a
              className="inline-block rounded bg-neutral-900 px-3 py-2 text-white"
              href={data.ticket_confirm_url}
            >
              去确认
            </a>
          ) : null}
          {showPay ? (
            <button
              type="button"
              className="block rounded bg-neutral-900 px-3 py-2 text-white"
              onClick={() => void payTicket(data.ticket_order_id!)}
            >
              付电影票（虚拟币）
            </button>
          ) : null}
          {showRefund ? (
            <button
              type="button"
              className="block rounded border border-neutral-400 px-3 py-2"
              onClick={() => void requestRefund()}
            >
              退票
            </button>
          ) : null}
          {refundUrl ? (
            <a className="block text-emerald-700 underline" href={refundUrl}>
              打开影院退票确认页
            </a>
          ) : null}
        </div>
      </section>

      {tableStillBooked ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
          <p>
            提醒：电影票已经退了，但
            {opt?.restaurant_name ? `「${opt.restaurant_name}」` : "餐厅"}
            的订位还保留着
            {dinnerLabel ? `（${dinnerLabel}）` : ""}
            。还去吃饭就不用管；不去了可以申请取消订位，再到餐厅确认页点一次。
          </p>
          {cancelUrl ? (
            <a
              className="mt-2 inline-block text-emerald-700 underline"
              href={cancelUrl}
            >
              打开餐厅取消确认页
            </a>
          ) : (
            <button
              type="button"
              disabled={busy}
              className="mt-2 rounded border border-neutral-400 px-3 py-1 disabled:opacity-50"
              onClick={() => void cancelReservation()}
            >
              不去吃了，申请取消订位
            </button>
          )}
        </div>
      ) : null}

      {data.pickup_code ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm">
          取票码：{data.pickup_code}
        </p>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {devTools ? (
        <aside className="rounded-xl border border-neutral-200 bg-white p-4 text-sm">
          <button
            type="button"
            className="font-medium underline"
            onClick={() => setTimelineOpen((v) => !v)}
          >
            {timelineOpen ? "收起给开发者看" : "给开发者看"}
          </button>
          {timelineOpen ? (
            timeline.length === 0 ? (
              <p className="mt-3 text-neutral-500">还没有记录。</p>
            ) : (
              <ol className="mt-3 space-y-2">
                {timeline.map((entry, index) => (
                  <li key={`${entry.at}-${index}`}>
                    <p className="text-neutral-500">
                      {formatBeijingChinese(entry.at)}
                    </p>
                    <p>
                      {entry.agent_name ?? "商家"} · {entry.summary}
                    </p>
                  </li>
                ))}
              </ol>
            )
          ) : null}
        </aside>
      ) : null}
      <p className="text-xs text-neutral-400">虚拟币不是真钱。</p>
    </main>
  );
}

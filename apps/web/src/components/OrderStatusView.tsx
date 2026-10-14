"use client";

import { useEffect, useRef, useState } from "react";

import { readStoredSessionId } from "../lib/session";

/** C24c：状态页每 5 秒刷新一次 */
export const ORDER_STATUS_POLL_MS = 5000;

export const ORDER_STAGES = [
  { key: "pending_staff", label: "待店员确认" },
  { key: "accepted", label: "已接单" },
  { key: "preparing", label: "制作中" },
  { key: "served", label: "已上菜" },
  { key: "cancelled", label: "已取消" },
] as const;

export type OrderStage = (typeof ORDER_STAGES)[number]["key"];

export type OrderStatusPayload = {
  id: string;
  status: string;
  stage: OrderStage;
  stage_label: string;
  party_size: number;
  items: Array<{
    item_id: string;
    name: string;
    quantity: number;
    unit_price_cents: number;
    subtotal_cents: number;
    note?: string;
    line_key?: string;
    variant_name?: string;
    spice_label?: string;
    addons?: Array<{ name: string }>;
    /** 已交厨房的单才有：这一道的后厨状态（待做 / 在做 / 已出餐） */
    kitchen_label?: string;
  }>;
  /** 已交厨房的单才有：「2 道菜已上 1 道」/「菜已上齐」 */
  progress_text?: string;
  total_cents: number;
  /** C24d 起才有的金额拆分（可能没有） */
  items_subtotal_cents?: number;
  tax_cents?: number;
  service_fee_cents?: number;
  accepted_at: string | null;
  cancelled_by: "customer" | "staff" | null;
  staff_cancel_reason: string | null;
};

const NOT_VISIBLE = "看不到这单（可能不是这桌的订单）";

function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

export function isFinalStage(stage: OrderStage): boolean {
  return stage === "served" || stage === "cancelled";
}

export function OrderStatusView({
  codeId,
  orderId,
  pollMs = ORDER_STATUS_POLL_MS,
}: {
  codeId: string;
  orderId: string;
  pollMs?: number;
}) {
  const [order, setOrder] = useState<OrderStatusPayload | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "hidden" | "error">("loading");
  const stopped = useRef(false);

  useEffect(() => {
    stopped.current = false;
    const sessionId = readStoredSessionId(codeId);

    if (!sessionId) {
      setState("hidden");
      return;
    }

    let timer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    function stop() {
      stopped.current = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }

    async function load() {
      if (cancelled || stopped.current) return;
      try {
        const response = await fetch(
          `/api/sessions/${encodeURIComponent(sessionId!)}/orders/${encodeURIComponent(orderId)}`,
          { cache: "no-store" },
        );
        if (cancelled) return;
        if (response.status === 404 || response.status === 400 || response.status === 410) {
          setState("hidden");
          stop();
          return;
        }
        if (!response.ok) {
          setState((prev) => (prev === "ok" ? prev : "error"));
          return;
        }
        const body = (await response.json()) as { order?: OrderStatusPayload };
        if (!body.order) {
          setState("hidden");
          stop();
          return;
        }
        setOrder(body.order);
        setState("ok");
        if (isFinalStage(body.order.stage)) stop();
      } catch {
        if (!cancelled) setState((prev) => (prev === "ok" ? prev : "error"));
      }
    }

    function start() {
      if (timer || stopped.current) return;
      timer = setInterval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        void load();
      }, pollMs);
    }

    function onVisibility() {
      // 页面隐藏时暂停；回来时先拉一次
      if (document.visibilityState === "visible") void load();
    }

    void load().then(start);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [codeId, orderId, pollMs]);

  if (state === "hidden") {
    return (
      <main className="mx-auto max-w-lg px-4 py-10 text-center text-neutral-700">
        <p>{NOT_VISIBLE}</p>
        <a href={`/a/${encodeURIComponent(codeId)}`} className="mt-4 inline-block text-sm text-sky-700 underline">
          返回点餐页
        </a>
      </main>
    );
  }

  if (state !== "ok" || !order) {
    return (
      <main className="mx-auto max-w-lg px-4 py-10 text-center text-neutral-500">
        <p>{state === "error" ? "暂时连不上，稍后会自动重试" : "正在加载订单…"}</p>
      </main>
    );
  }

  const cancelledOrder = order.stage === "cancelled";
  const visibleStages = ORDER_STAGES.filter((stage) =>
    cancelledOrder ? stage.key === "pending_staff" || stage.key === "cancelled" : stage.key !== "cancelled",
  );
  const currentIndex = visibleStages.findIndex((stage) => stage.key === order.stage);

  return (
    <main className="mx-auto max-w-lg px-4 py-6 text-neutral-800">
      <h1 className="text-lg font-semibold">订单状态</h1>
      <p className="mt-1 text-xs text-neutral-500">订单号末 6 位：{order.id.slice(-6)}</p>

      <ol className="mt-4 flex gap-1" aria-label="订单进度">
        {visibleStages.map((stage, index) => {
          const reached = index <= currentIndex;
          const current = index === currentIndex;
          return (
            <li
              key={stage.key}
              aria-current={current ? "step" : undefined}
              className={`flex-1 rounded px-1 py-2 text-center text-xs ${
                current
                  ? cancelledOrder
                    ? "bg-rose-600 text-white"
                    : "bg-emerald-600 text-white"
                  : reached
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-neutral-100 text-neutral-400"
              }`}
            >
              {stage.label}
            </li>
          );
        })}
      </ol>

      <p className="mt-4 text-base font-medium" data-testid="stage-label">
        {order.stage_label}
      </p>
      {cancelledOrder && order.cancelled_by === "staff" && order.staff_cancel_reason ? (
        <p className="mt-1 text-sm text-rose-700">原因：{order.staff_cancel_reason}</p>
      ) : null}

      {order.progress_text && !cancelledOrder ? (
        <p className="mt-1 text-sm text-neutral-600" data-testid="progress-text">
          {order.progress_text}
        </p>
      ) : null}

      <ul className="mt-4 divide-y divide-neutral-200 text-sm">
        {order.items.map((item) => (
          <li key={item.line_key ?? item.item_id} className="flex justify-between py-2">
            <span>
              {item.name} × {item.quantity}
              {item.kitchen_label && !cancelledOrder ? (
                <span className="ml-2 rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-600">
                  {item.kitchen_label}
                </span>
              ) : null}
              {item.note ? <span className="block text-xs text-neutral-500">备注：{item.note}</span> : null}
            </span>
            <span>{formatYuan(item.subtotal_cents)} 元</span>
          </li>
        ))}
      </ul>
      {typeof order.tax_cents === "number" && order.tax_cents > 0 ? (
        <p className="mt-2 text-sm text-neutral-600">税：{formatYuan(order.tax_cents)} 元</p>
      ) : null}
      {typeof order.service_fee_cents === "number" && order.service_fee_cents > 0 ? (
        <p className="mt-1 text-sm text-neutral-600">服务费：{formatYuan(order.service_fee_cents)} 元</p>
      ) : null}
      <p className="mt-2 font-medium">合计：{formatYuan(order.total_cents)} 元</p>

      <a href={`/a/${encodeURIComponent(codeId)}`} className="mt-6 inline-block text-sm text-sky-700 underline">
        返回点餐页
      </a>
    </main>
  );
}

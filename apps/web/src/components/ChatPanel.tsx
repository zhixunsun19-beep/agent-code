"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析，用别名测试会直接解析失败
import { clearSessionId, getOrCreateSessionId } from "../lib/session";

/** 和后端的 MODEL_UNAVAILABLE_REPLY 保持一致（前端不跨包引后端代码） */
const MODEL_UNAVAILABLE_REPLY = "助手暂时开小差了，请稍后再试";
const CODE_DISABLED_REPLY = "这个二维码已停用，请联系服务员";
const CONFIRM_FAILED_REPLY = "下单没成功，请稍后再试";
const SUBMIT_FAILED_REPLY = "提交没成功，请稍后再试";
const ITEM_UNAVAILABLE_REPLY = "有的菜现在点不了，请再跟助手说一遍";
const ITEM_CHANGED_REPLY = "菜品有变动，请让助手帮你更新一下订单再确认";
/** C24d：店里改了服务费 / 税率，服务器已按新费率重算草稿 —— 拉新金额给顾客看，可以直接再点确认 */
const RATES_CHANGED_REPLY = "店里刚调整了服务费或税率，金额已按最新价格更新，请核对后再点「确认下单」";
const ORDER_CANCELLED_REPLY = "这份草稿已经取消了，需要的话请让助手重新下单";
const RESTAURANT_CLOSED_REPLY = "餐厅现在休息中，暂时不能下单";
const ORDER_ALREADY_CONFIRMED_REPLY = "请先点『提交给厨房』或取消当前确认单，再另开新单";
/** 「提交给厨房」按钮下的说明 */
export const SUBMIT_CAPTION = "点了厨房才开始做；提交前还能改，提交后就不能改了";
const ALREADY_SUBMITTED_REPLY = "这份订单已经提交给厨房了";
/** C23d：复述对不上（草稿刚被改过） */
const RECAP_STALE_REPLY = "订单刚有变动，请重新核对后再确认";
/** C23d：取消时这单已经进厨房了 */
const CANCEL_LOCKED_REPLY = "这单已经送进厨房了，取消不了，请找服务员";
const CANCEL_FAILED_REPLY = "取消没成功，请稍后再试";
/** C23d：AI 改了窗内已确认单 → 这单退回草稿，要顾客重新确认 */
const RECONFIRM_TITLE = "订单已修改，请重新核对并点「确认下单」";
/** C23d：AI 只是发起取消，真正的取消要顾客点按钮 */
const CANCEL_PROMPT = "要取消这单吗？取消后厨房不会做";
/** C23d：已提交订单的进度轮询间隔（毫秒）——顾客盯着看「哪道菜好了」 */
export const KITCHEN_PROGRESS_POLL_MS = 3000;

/** C23b：确认时被「今日售罄 / 份数不够」拦下 —— 菜名和替代菜都来自服务端返回体 */
function soldOutReply(payload: Record<string, unknown>): string {  const names = (Array.isArray(payload.items) ? payload.items : [])
    .map((item) => (item && typeof item === "object" ? (item as { name?: unknown }).name : undefined))
    .filter((name): name is string => typeof name === "string" && name !== "");

  const alternatives = (Array.isArray(payload.alternatives) ? payload.alternatives : [])
    .map((item) => (item && typeof item === "object" ? (item as { name?: unknown }).name : undefined))
    .filter((name): name is string => typeof name === "string" && name !== "");

  const who = names.length > 0 ? names.join("、") : "有菜";
  const tip =
    alternatives.length > 0
      ? `可以跟助手说换成 ${alternatives.slice(0, 3).join("、")}`
      : "可以跟助手说换别的";

  return `有菜刚卖完了：${who}。${tip}`;
}

type ChatBubble = {
  key: number;
  role: "user" | "assistant";
  content: string;
};

export type DraftOrderCard = {
  id: string;
  status: "draft" | "confirmed" | "cancelled" | "submitted" | "preparing" | "ready" | "served";
  remaining_seconds?: number;
  progress_label?: string;
  /** C23c：一共几道菜 / 已出餐几道 / 按道进度文案（如「2 道菜已上 1 道」「菜已上齐」） */
  item_count?: number;
  served_count?: number;
  progress_text?: string;
  party_size: number;
  items: Array<{
    item_id: string;
    name: string;
    quantity: number;
    unit_price_cents: number;
    subtotal_cents: number;
    note?: string;
    /** C23a：同一道菜可以有多行，用 line_key 当 React key（没有就退回 item_id） */
    line_key?: string;
    variant_id?: string;
    variant_name?: string;
    spice_level?: number;
    spice_label?: string;
    addons?: Array<{ id: string; name: string; price_cents: number }>;
    /** C23c：这一道的后厨状态中文（待做 / 在做 / 已出餐），只有已交厨房的单才有 */
    kitchen_label?: string;
  }>;
  total_cents: number;
  bill_text: string;
  /** C23d：草稿才有 —— 下单前的服务器复述，和它的指纹（确认时要回传 X-Recap-Version） */
  recap_text?: string;
  recap_version?: string;
  submitted_at?: string;
  /** C24c：顾客看到的阶段（待店员确认 / 已接单 / 制作中 / 已上菜 / 已取消），服务器算 */
  stage?: string;
  stage_label?: string;
  /** 店员取消时的原因（服务器给） */
  staff_cancel_reason?: string | null;
  /** C24d：只有服务费或税 > 0 时服务器才给（数字全来自服务器） */
  items_subtotal_cents?: number;
  service_fee_cents?: number;
  tax_cents?: number;
};

/** C24d：小计 / 服务费 / 税（为 0 的项不显示） */
function PriceBreakdown({ order }: { order: DraftOrderCard }) {
  const fee = order.service_fee_cents ?? 0;
  const tax = order.tax_cents ?? 0;
  if (fee <= 0 && tax <= 0) return null;
  return (
    <div className="mt-1 text-xs text-neutral-600">
      <p>菜品小计：{formatYuan(order.items_subtotal_cents ?? 0)} 元</p>
      {fee > 0 ? <p>服务费：{formatYuan(fee)} 元</p> : null}
      {tax > 0 ? <p>税：{formatYuan(tax)} 元</p> : null}
    </div>
  );
}

/** C24c：订单状态页地址 */
export function orderStatusHref(codeId: string, orderId: string): string {
  return `/a/${encodeURIComponent(codeId)}/orders/${encodeURIComponent(orderId)}`;
}

/** C23a：把一行的规格 / 辣度 / 加料拼成「标准份 · 微辣 · 加豆腐」；没有选项就返回 null */
function itemOptionLabel(item: {
  variant_name?: string;
  spice_label?: string;
  addons?: Array<{ name: string }>;
}): string | null {
  const parts: string[] = [];

  if (item.variant_name) {
    parts.push(item.variant_name);
  }

  if (item.spice_label) {
    parts.push(item.spice_label);
  }

  for (const addon of item.addons ?? []) {
    parts.push(addon.name);
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

/** 和后端 recommend.ts 的 formatYuan 一致：整元不带小数，有角分保留两位 */
function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return response.json() as Promise<Record<string, unknown>>;
}

function asOrderCard(value: unknown): DraftOrderCard | null {
  if (value && typeof value === "object" && value !== null && "id" in value) {
    return value as DraftOrderCard;
  }

  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asSubmittedList(value: unknown): DraftOrderCard[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((entry) => asOrderCard(entry))
    .filter((entry): entry is DraftOrderCard => entry !== null);
}

/** C24 复审：被取消的单（刷新后也在），文案来自服务器：「已取消」/「店里取消了这单」+ 原因 */
function CancelledOrdersList({ orders }: { orders: DraftOrderCard[] }) {
  if (orders.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2" data-testid="cancelled-orders">
      <p className="text-xs text-neutral-500">已取消的订单</p>
      {orders.map((order) => (
        <div
          key={order.id}
          className="max-w-[85%] rounded-2xl border border-rose-200 bg-rose-50 px-3 py-3 text-sm text-neutral-700"
        >
          <p className="font-medium text-rose-700">
            {`${order.stage_label ?? "已取消"}（订单号末 6 位：${order.id.slice(-6)}）`}
          </p>
          {order.staff_cancel_reason ? <p className="text-xs text-rose-700">原因：{order.staff_cancel_reason}</p> : null}
          <ul className="mt-2 space-y-1 line-through">
            {order.items.map((item) => (
              <li key={`${order.id}-${item.line_key ?? item.item_id}`}>
                {item.name} × {item.quantity}
              </li>
            ))}
          </ul>
          <p className="mt-2">合计：{formatYuan(order.total_cents)} 元</p>
        </div>
      ))}
    </div>
  );
}

function SubmittedOrdersList({ orders, codeId }: { orders: DraftOrderCard[]; codeId: string }) {
  if (orders.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-neutral-500">已提交订单</p>
      {orders.map((order) => {
        const progress =
          order.stage_label ??
          order.progress_label ??
          (order.status === "preparing"
            ? "制作中"
            : order.status === "ready"
              ? "可取餐"
              : order.status === "served"
                ? "已完成"
                : "已提交");

        return (
          <div
            key={order.id}
            className="max-w-[85%] rounded-2xl border border-neutral-200 bg-neutral-50 px-3 py-3 text-sm text-neutral-800"
          >
            <p>
              {`${progress}${order.progress_text ? ` · ${order.progress_text}` : ""}（订单号末 6 位：${order.id.slice(-6)}）`}
            </p>
            <ul className="mt-2 space-y-1">
              {order.items.map((item) => {
                const optionLabel = itemOptionLabel(item);

                return (
                  <li key={`${order.id}-${item.line_key ?? item.item_id}`}>
                    {item.name} × {item.quantity}
                    {item.kitchen_label ? (
                      <span className="ml-2 rounded bg-neutral-200 px-1.5 py-0.5 text-xs text-neutral-600">
                        {item.kitchen_label}
                      </span>
                    ) : null}
                    {optionLabel ? (
                      <span className="block text-xs text-neutral-500">{optionLabel}</span>
                    ) : null}
                    {item.note ? (
                      <span className="block text-xs text-neutral-500">备注：{item.note}</span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <PriceBreakdown order={order} />
            <p className="mt-2">合计：{formatYuan(order.total_cents)} 元</p>
            <a href={orderStatusHref(codeId, order.id)} className="mt-1 inline-block text-xs text-sky-700 underline">
              查看订单状态
            </a>
          </div>
        );
      })}
    </div>
  );
}

function DraftOrderCardView({
  codeId,
  draftOrder,
  confirming,
  submitting,
  sending,
  confirmBlocked,
  reconfirmNotice,
  cancelPending,
  cancelling,
  onConfirm,
  onSubmit,
  onCancelConfirm,
  onCancelDismiss,
}: {
  codeId: string;
  draftOrder: DraftOrderCard;
  confirming: boolean;
  submitting: boolean;
  sending: boolean;
  confirmBlocked: boolean;
  /** C23d：这单刚从窗内正式单退回草稿（显示金额变化） */
  reconfirmNotice: { previousTotalCents: number; totalCents: number } | null;
  /** C23d：AI 已发起取消，等顾客点按钮 */
  cancelPending: boolean;
  cancelling: boolean;
  onConfirm: () => void;
  onSubmit: () => void;
  onCancelConfirm: () => void;
  onCancelDismiss: () => void;
}) {
  const busy = confirming || submitting || sending;

  return (
    <div className="max-w-[85%] rounded-2xl border border-neutral-200 bg-white px-3 py-3 text-sm text-neutral-800 shadow-sm">
      {draftOrder.status === "cancelled" ? <p>已取消</p> : null}
      {draftOrder.status === "confirmed" ? <p>已确认（还可改）</p> : null}
      {reconfirmNotice ? (
        <div className="mb-2 rounded-lg border border-amber-300 bg-amber-50 px-2 py-2 text-xs text-amber-800">
          <p className="font-medium">{RECONFIRM_TITLE}</p>
          <p className="mt-0.5">
            原合计 {formatYuan(reconfirmNotice.previousTotalCents)} 元 → 现合计{" "}
            {formatYuan(reconfirmNotice.totalCents)} 元
          </p>
        </div>
      ) : null}
      <table className={`w-full text-left text-sm${draftOrder.status === "cancelled" ? " line-through" : ""}`}>
        <thead>
          <tr>
            <th scope="col">菜名</th>
            <th scope="col">份数</th>
            <th scope="col">单价</th>
            <th scope="col">小计</th>
          </tr>
        </thead>
        <tbody>
          {draftOrder.items.map((item) => {
            const optionLabel = itemOptionLabel(item);

            return (
              <tr key={item.line_key ?? item.item_id}>
                <td>
                  {item.name}
                  {optionLabel ? (
                    <span className="block text-xs text-neutral-500">{optionLabel}</span>
                  ) : null}
                  {item.note ? (
                    <span className="block text-xs text-neutral-500">备注：{item.note}</span>
                  ) : null}
                </td>
                <td>{item.quantity} 份</td>
                <td>{formatYuan(item.unit_price_cents)} 元</td>
                <td>{formatYuan(item.subtotal_cents)} 元</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <PriceBreakdown order={draftOrder} />
      <p>合计：{formatYuan(draftOrder.total_cents)} 元</p>
      {draftOrder.status === "confirmed" &&
      typeof draftOrder.remaining_seconds === "number" &&
      draftOrder.remaining_seconds > 0 ? (
        <p className="mt-1 text-xs text-neutral-500">大约还可改 {draftOrder.remaining_seconds} 秒</p>
      ) : null}
      {draftOrder.status === "confirmed" ? (
        <a
          href={orderStatusHref(codeId, draftOrder.id)}
          className="mt-1 inline-block text-xs text-sky-700 underline"
        >
          查看订单状态
        </a>
      ) : null}

      {/* C23d：确认下单之前必须看到服务器生成的复述（金额只来自服务器） */}
      {draftOrder.status === "draft" && draftOrder.recap_text ? (
        <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-2">
          <p className="text-xs text-neutral-500">请核对</p>
          <p className="mt-1 whitespace-pre-line text-xs text-neutral-700">{draftOrder.recap_text}</p>
        </div>
      ) : null}

      {/* C23d：AI 只是发起取消，等顾客自己点按钮 */}
      {cancelPending ? (
        <div className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-2 py-2 text-xs text-rose-800">
          <p>{CANCEL_PROMPT}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={onCancelConfirm}
              disabled={cancelling}
              className="rounded-lg bg-rose-600 px-3 py-1.5 text-sm text-white disabled:bg-rose-300"
            >
              确认取消
            </button>
            <button
              type="button"
              onClick={onCancelDismiss}
              disabled={cancelling}
              className="rounded-lg border border-rose-300 px-3 py-1.5 text-sm text-rose-700"
            >
              先不取消
            </button>
          </div>
        </div>
      ) : null}

      {draftOrder.status === "draft" ? (
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || confirmBlocked}
          className="mt-3 w-full rounded-xl bg-neutral-900 px-4 py-2 text-sm text-white disabled:bg-neutral-300"
        >
          确认下单
        </button>
      ) : null}
      {draftOrder.status === "confirmed" ? (
        <button
          type="button"
          onClick={onSubmit}
          disabled={busy}
          className="mt-3 w-full rounded-xl bg-neutral-900 px-4 py-2 text-sm text-white disabled:bg-neutral-300"
        >
          提交给厨房
        </button>
      ) : null}
      {draftOrder.status === "confirmed" ? (
        <p className="mt-1 text-xs text-neutral-500" data-testid="submit-caption">
          {SUBMIT_CAPTION}
        </p>
      ) : null}
    </div>
  );
}


export type ChatPanelHandle = {
  sendPreset: (text: string) => void;
  fillAndFocus: (text: string) => void;
  /** 滚动到订单区；有草稿/确认卡或已提交订单返回 true */
  scrollToOrders: () => boolean;
  /** C24a：购物车「去下单」后，把服务器建好的草稿显示成草稿卡（顾客还要点「确认下单」） */
  showDraft: (order: DraftOrderCard) => void;
};

export const ChatPanel = forwardRef<ChatPanelHandle, { codeId: string; greeting: string }>(function ChatPanel({ codeId, greeting }, ref) {
  const [draft, setDraft] = useState("");
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  const [sending, setSending] = useState(false);
  const [draftOrder, setDraftOrder] = useState<DraftOrderCard | null>(null);
  const [submittedOrders, setSubmittedOrders] = useState<DraftOrderCard[]>([]);
  const [cancelledOrders, setCancelledOrders] = useState<DraftOrderCard[]>([]);
  /** 0 = 欢迎语后；否则紧跟该气泡 key */
  const [draftAnchorKey, setDraftAnchorKey] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmBlocked, setConfirmBlocked] = useState(false);
  /** C23d：这单刚从窗内正式单退回草稿（显示原合计 → 现合计） */
  const [reconfirmNotice, setReconfirmNotice] = useState<{
    previousTotalCents: number;
    totalCents: number;
  } | null>(null);
  /** C23d：AI 已发起取消，等顾客点「确认取消」 */
  const [cancelPending, setCancelPending] = useState<{ orderId: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ordersRef = useRef<HTMLDivElement>(null);
  const nextKey = useRef(0);

  function addBubble(role: "user" | "assistant", content: string): number {
    nextKey.current += 1;
    const key = nextKey.current;

    setBubbles((previous) => [...previous, { key, role, content }]);
    return key;
  }

  function sinkToSubmitted(order: DraftOrderCard): void {
    setSubmittedOrders((previous) => {
      if (previous.some((entry) => entry.id === order.id)) {
        return previous;
      }

      return [{ ...order, status: "submitted" as const }, ...previous];
    });
    setDraftOrder(null);
  }

  // 新消息出现时滚到底部。**不用 scrollIntoView** —— 测试用的 jsdom 没实现它。
  useEffect(() => {
    const area = scrollAreaRef.current;

    if (area) {
      area.scrollTop = area.scrollHeight;
    }
  }, [bubbles, sending, draftOrder, submittedOrders, confirming, submitting]);

  const draftSignature = draftOrder
    ? `${draftOrder.id}|${draftOrder.status}|${draftOrder.total_cents}|${JSON.stringify(draftOrder.items)}`
    : "";

  // 草稿内容变了（含改价、改菜、取消）时，解除确认按钮锁定
  useEffect(() => {
    setConfirmBlocked(false);
  }, [draftSignature]);

  // 刷新页面时，如果本地还有会话，把未确认的草稿拉回来
  useEffect(() => {
    const stored = window.localStorage.getItem(`agent-code:session:${codeId}`);

    if (!stored) {
      return;
    }

    void fetch(`/api/sessions/${stored}/draft-order`)
      .then(async (response) => {
        if (!response.ok) {
          return;
        }

        const payload = await jsonBody(response);
        const next = asOrderCard(payload.draft_order);
        const submitted = asSubmittedList(payload.submitted_orders);

        if (next && (next.status === "draft" || next.status === "confirmed" || next.status === "cancelled")) {
          setDraftOrder(next);
          setDraftAnchorKey(0);
        } else {
          setDraftOrder(null);
        }

        setSubmittedOrders(submitted);
        setCancelledOrders(asSubmittedList(payload.cancelled_orders));
      })
      .catch(() => {
        // 拉草稿失败不影响聊天
      });
  }, [codeId]);

  // C23c：已提交订单的后厨进度每 3 秒刷一次（只更新已提交列表，不动聊天里的草稿）。
  // 内容没变就不 setState —— 免得每 3 秒触发一次「滚到底部」。
  useEffect(() => {
    const timer = setInterval(() => {
      const stored = window.localStorage.getItem(`agent-code:session:${codeId}`);

      if (!stored) {
        return;
      }

      void fetch(`/api/sessions/${stored}/draft-order`)
        .then(async (response) => {
          if (!response.ok) {
            return;
          }

          const payload = await jsonBody(response);
          const next = asSubmittedList(payload.submitted_orders);
          const nextCancelled = asSubmittedList(payload.cancelled_orders);
          const serverDraft = asOrderCard(payload.draft_order);

          setSubmittedOrders((previous) =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
          );
          setCancelledOrders((previous) =>
            JSON.stringify(previous) === JSON.stringify(nextCancelled) ? previous : nextCancelled,
          );
          // C24 复审：「已确认」卡片在服务器那边已经变了（店里取消 / 已进厨房 / 已上菜）→ 收起旧卡片，
          // 按钮跟着消失；这单会出现在「已提交订单」或「已取消的订单」里
          setDraftOrder((current) => {
            if (!current || current.status !== "confirmed") return current;
            if (serverDraft && serverDraft.id === current.id && serverDraft.status === "confirmed") return current;
            return serverDraft && serverDraft.status === "draft" ? serverDraft : null;
          });
        })
        .catch(() => {
          // 轮询失败静默，下一轮再试
        });
    }, KITCHEN_PROGRESS_POLL_MS);

    return () => clearInterval(timer);
  }, [codeId]);

  function postMessage(sessionId: string, content: string) {
    return fetch(`/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    });
  }

  /** C23d：重新拉一次草稿/已提交单（复述过期、取消成功后用） */
  async function refreshCustomerOrder(): Promise<void> {
    const stored = window.localStorage.getItem(`agent-code:session:${codeId}`);

    if (!stored) {
      return;
    }

    try {
      const response = await fetch(`/api/sessions/${stored}/draft-order`);

      if (!response.ok) {
        return;
      }

      const payload = await jsonBody(response);
      const next = asOrderCard(payload.draft_order);

      if (next && (next.status === "draft" || next.status === "confirmed" || next.status === "cancelled")) {
        setDraftOrder(next);
      } else {
        setDraftOrder(null);
      }

      if (Array.isArray(payload.submitted_orders)) {
        setSubmittedOrders(asSubmittedList(payload.submitted_orders));
      }
      setCancelledOrders(asSubmittedList(payload.cancelled_orders));
    } catch {
      // 刷新失败不打扰顾客：提示已经给过了
    }
  }

  function readDraftFromPayload(payload: Record<string, unknown>, replyKey: number): void {
    if (Array.isArray(payload.submitted_orders)) {
      setSubmittedOrders(asSubmittedList(payload.submitted_orders));
    }

    // C23d：AI 发起取消 → 卡片上出现「确认取消 / 先不取消」；下一轮没有就收起
    const cancel = asRecord(payload.cancel_pending);
    setCancelPending(
      cancel && typeof cancel.order_id === "string" ? { orderId: cancel.order_id } : null,
    );

    // C23d：这单刚从窗内正式单退回草稿 → 显示「订单已修改，请重新核对」
    const reconfirm = asRecord(payload.reconfirm);
    setReconfirmNotice(
      reconfirm &&
        typeof reconfirm.previous_total_cents === "number" &&
        typeof reconfirm.total_cents === "number"
        ? {
            previousTotalCents: reconfirm.previous_total_cents,
            totalCents: reconfirm.total_cents,
          }
        : null,
    );

    const next = asOrderCard(payload.draft_order);

    if (next) {
      if (next.status === "submitted") {
        sinkToSubmitted(next);
        setDraftAnchorKey(replyKey);
        return;
      }

      setDraftOrder(next);
      setDraftAnchorKey(replyKey);
      return;
    }

    // 没带 draft_order：已取消只显示一轮；草稿/正式单原样保留、锚点不动
    setDraftOrder((current) => {
      if (current?.status === "cancelled") {
        return null;
      }

      return current;
    });
  }

  async function send(content: string) {
    // 1. 立刻把自己的话显示出来、清空输入框、进入"正在输入"
    addBubble("user", content);
    setDraft("");
    setSending(true);

    try {
      let sessionId = await getOrCreateSessionId(codeId);

      if (!sessionId) {
        addBubble("assistant", MODEL_UNAVAILABLE_REPLY);
        return;
      }

      let response = await postMessage(sessionId, content);

      // 本地记的会话在库里没了（比如数据库重置过）→ 清掉重来，**只重试一次**
      if (response.status === 404) {
        clearSessionId(codeId);

        const retried = await getOrCreateSessionId(codeId);

        if (retried) {
          sessionId = retried;
          response = await postMessage(sessionId, content);
        }
      }

      if (response.status === 410) {
        addBubble("assistant", CODE_DISABLED_REPLY);
        return;
      }

      if (!response.ok) {
        addBubble("assistant", MODEL_UNAVAILABLE_REPLY);
        return;
      }

      const payload = await jsonBody(response);

      const replyKey = addBubble(
        "assistant",
        typeof payload.reply === "string" ? payload.reply : MODEL_UNAVAILABLE_REPLY,
      );
      readDraftFromPayload(payload, replyKey);
    } catch {
      // 网络错误、解析失败…… 一律给友好提示，绝不抛出去
      addBubble("assistant", MODEL_UNAVAILABLE_REPLY);
    } finally {
      setSending(false);
    }
  }

  async function confirmOrder() {
    if (!draftOrder || draftOrder.status !== "draft" || confirming || sending || confirmBlocked) {
      return;
    }

    const sessionId = window.localStorage.getItem(`agent-code:session:${codeId}`);

    if (!sessionId) {
      addBubble("assistant", CONFIRM_FAILED_REPLY);
      return;
    }

    setConfirming(true);

    try {
      const response = await fetch(`/api/sessions/${sessionId}/orders/${draftOrder.id}/confirm`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // C23d：把顾客看到的复述指纹带上；服务器对不上就 409 recap_stale
          ...(draftOrder.recap_version ? { "X-Recap-Version": draftOrder.recap_version } : {}),
        },
        // 故意只发空对象：价格、菜品、status 都不由前端说了算
        body: JSON.stringify({}),
      });

      if (response.status === 410) {
        setConfirmBlocked(true);
        addBubble("assistant", CODE_DISABLED_REPLY);
        return;
      }

      if (response.status === 409) {
        const payload = await jsonBody(response).catch(() => ({}) as Record<string, unknown>);

        // C23d：复述对不上 → 提示并拉最新草稿（新指纹随卡片更新，顾客重新核对后再点）
        if (payload.error === "recap_stale") {
          addBubble("assistant", RECAP_STALE_REPLY);
          await refreshCustomerOrder();
          return;
        }

        if (payload.error === "already_confirmed") {
          setDraftOrder(null);
          addBubble("assistant", "这份订单已经确认过了");
          return;
        }

        if (payload.error === "order_cancelled") {
          setDraftOrder(null);
          addBubble("assistant", ORDER_CANCELLED_REPLY);
          return;
        }

        // C23b：有菜今天卖完了 / 份数不够 —— 说清是哪道菜、能换成什么，让顾客通过聊天改单
        if (payload.error === "sold_out") {
          setConfirmBlocked(true);
          addBubble("assistant", soldOutReply(payload));
          return;
        }

        // C24d：只是费率变了（没有具体菜品变价）→ 服务器已重算草稿：拉新草稿，按钮不锁
        if (
          payload.error === "price_changed" &&
          (!Array.isArray(payload.item_ids) || payload.item_ids.length === 0)
        ) {
          setConfirmBlocked(false);
          await refreshCustomerOrder();
          addBubble("assistant", RATES_CHANGED_REPLY);
          return;
        }

        setConfirmBlocked(true);

        if (payload.error === "price_changed" || payload.error === "item_unavailable") {
          addBubble("assistant", ITEM_CHANGED_REPLY);
          return;
        }

        if (payload.error === "restaurant_closed") {
          addBubble("assistant", RESTAURANT_CLOSED_REPLY);
          return;
        }

        if (payload.error === "confirm_pending" || payload.error === "order_already_confirmed") {
          addBubble("assistant", ORDER_ALREADY_CONFIRMED_REPLY);
          return;
        }

        addBubble("assistant", ITEM_UNAVAILABLE_REPLY);
        return;
      }

      if (!response.ok) {
        addBubble("assistant", CONFIRM_FAILED_REPLY);
        return;
      }

      const payload = await jsonBody(response);
      const order = payload.order as DraftOrderCard | undefined;
      const bill = order && typeof order.bill_text === "string" ? order.bill_text : "";
      const orderId = order && typeof order.id === "string" ? order.id : draftOrder.id;
      const success = `已确认（还可改）`;

      // 确认成功后留下可改/可提交卡
      setReconfirmNotice(null);

      if (order && typeof order === "object" && "id" in order) {
        setDraftOrder({ ...order, status: "confirmed" });
      } else {
        setDraftOrder({ ...draftOrder, status: "confirmed" });
      }

      addBubble("assistant", bill ? `${success}\n${bill}` : success);
    } catch {
      addBubble("assistant", CONFIRM_FAILED_REPLY);
    } finally {
      setConfirming(false);
    }
  }


  async function submitToKitchen() {
    if (!draftOrder || draftOrder.status !== "confirmed" || confirming || submitting || sending) {
      return;
    }

    const sessionId = window.localStorage.getItem(`agent-code:session:${codeId}`);

    if (!sessionId) {
      addBubble("assistant", SUBMIT_FAILED_REPLY);
      return;
    }

    setSubmitting(true);

    try {
      const response = await fetch(`/api/sessions/${sessionId}/orders/${draftOrder.id}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });

      if (response.status === 410) {
        addBubble("assistant", CODE_DISABLED_REPLY);
        return;
      }

      if (response.status === 409) {
        const payload = await jsonBody(response).catch(() => ({}) as Record<string, unknown>);

        if (payload.error === "already_submitted") {
          sinkToSubmitted(draftOrder);
          addBubble("assistant", ALREADY_SUBMITTED_REPLY);
          return;
        }

        addBubble("assistant", SUBMIT_FAILED_REPLY);
        return;
      }

      if (!response.ok) {
        addBubble("assistant", SUBMIT_FAILED_REPLY);
        return;
      }

      const payload = await jsonBody(response);
      const order = asOrderCard(payload.order);
      const orderId = order && typeof order.id === "string" ? order.id : draftOrder.id;
      const success = `已提交给厨房（订单号末 6 位：${orderId.slice(-6)}）`;

      sinkToSubmitted(order ?? draftOrder);
      setReconfirmNotice(null);
      addBubble("assistant", success);
    } catch {
      addBubble("assistant", SUBMIT_FAILED_REPLY);
    } finally {
      setSubmitting(false);
    }
  }

  /**
   * C23d：顾客点「确认取消」—— 只有这个按钮会真的取消（AI 只能发起请求）。
   * 请求体是空对象：取消谁由网址里的 orderId 决定，不由前端说。
   */
  async function confirmCancelOrder() {
    if (!cancelPending || cancelling) {
      return;
    }

    const sessionId = window.localStorage.getItem(`agent-code:session:${codeId}`);

    if (!sessionId) {
      addBubble("assistant", CANCEL_FAILED_REPLY);
      return;
    }

    setCancelling(true);

    try {
      const response = await fetch(
        `/api/sessions/${sessionId}/orders/${cancelPending.orderId}/cancel`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      );

      if (response.status === 409) {
        const payload = await jsonBody(response).catch(() => ({}) as Record<string, unknown>);

        setCancelPending(null);

        if (payload.error === "order_locked") {
          addBubble("assistant", CANCEL_LOCKED_REPLY);
          await refreshCustomerOrder();
          return;
        }

        if (payload.error === "order_cancelled") {
          addBubble("assistant", "这单已经取消了");
          return;
        }

        addBubble("assistant", CANCEL_FAILED_REPLY);
        return;
      }

      if (!response.ok) {
        addBubble("assistant", CANCEL_FAILED_REPLY);
        return;
      }

      const payload = await jsonBody(response);
      const order = asOrderCard(payload.order);

      setCancelPending(null);
      setReconfirmNotice(null);
      setDraftOrder({ ...(order ?? draftOrder!), status: "cancelled" });
      addBubble("assistant", "已取消");
    } catch {
      addBubble("assistant", CANCEL_FAILED_REPLY);
    } finally {
      setCancelling(false);
    }
  }

  const trimmed = draft.trim();
  const canSend = trimmed.length > 0 && !sending && !confirming && !submitting;
  const showDraft =
    draftOrder !== null &&
    (draftOrder.status === "draft" ||
      draftOrder.status === "cancelled" ||
      draftOrder.status === "confirmed");

  useImperativeHandle(ref, () => ({
    sendPreset(text: string) {
      const content = text.trim();
      if (!content || sending || confirming || submitting) {
        return;
      }
      void send(content);
    },
    fillAndFocus(text: string) {
      setDraft(text);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        const el = inputRef.current;
        if (el) {
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      });
    },
    scrollToOrders() {
      const hasDraft =
        draftOrder !== null &&
        (draftOrder.status === "draft" || draftOrder.status === "confirmed");
      const hasOrders = hasDraft || submittedOrders.length > 0 || cancelledOrders.length > 0;
      const el = ordersRef.current;
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else if (el && scrollAreaRef.current) {
        scrollAreaRef.current.scrollTop = el.offsetTop;
      }
      return hasOrders;
    },
    showDraft(order: DraftOrderCard) {
      setCancelPending(null);
      setReconfirmNotice(null);
      setDraftOrder({ ...order, status: "draft" });
      setDraftAnchorKey(addBubble("assistant", "已按购物车生成草稿，请核对后点「确认下单」"));
    },
  }));

  const submittedList = (
    <>
      <SubmittedOrdersList orders={submittedOrders} codeId={codeId} />
      <CancelledOrdersList orders={cancelledOrders} />
    </>
  );

  const draftCard =
    showDraft && draftOrder ? (
      <DraftOrderCardView
        codeId={codeId}
        draftOrder={draftOrder}
        confirming={confirming}
        submitting={submitting}
        sending={sending}
        confirmBlocked={confirmBlocked}
        reconfirmNotice={reconfirmNotice}
        cancelPending={cancelPending !== null && cancelPending.orderId === draftOrder.id}
        cancelling={cancelling}
        onConfirm={() => {
          void confirmOrder();
        }}
        onSubmit={() => {
          void submitToKitchen();
        }}
        onCancelConfirm={() => {
          void confirmCancelOrder();
        }}
        onCancelDismiss={() => {
          setCancelPending(null);
        }}
      />
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollAreaRef} className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
        {/* 欢迎语只显示，不发给后端 */}
        <div className="max-w-[85%] rounded-2xl rounded-tl-sm bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm">
          {greeting}
        </div>

        {draftAnchorKey === 0 ? (
          <div ref={ordersRef} data-testid="orders-anchor">
            {submittedList}
            {draftCard}
          </div>
        ) : (
          <div ref={ordersRef} data-testid="orders-anchor">
            {submittedList}
          </div>
        )}

        {bubbles.map((bubble) => (
          <div key={bubble.key} className="space-y-2">
            {bubble.role === "user" ? (
              <div className="ml-auto max-w-[85%] rounded-2xl rounded-tr-sm bg-neutral-900 px-3 py-2 text-sm text-white">
                {bubble.content}
              </div>
            ) : (
              <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm">
                {bubble.content}
              </div>
            )}
            {draftAnchorKey === bubble.key ? draftCard : null}
          </div>
        ))}

        {sending || confirming || submitting ? (
          <p role="status" className="text-sm text-neutral-400">
            {confirming ? "正在下单…" : submitting ? "正在提交…" : "正在输入…"}
          </p>
        ) : null}
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();

          if (!canSend) {
            return;
          }

          void send(trimmed);
        }}
        className="flex items-center gap-2 bg-white px-4 py-3"
      >
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={500}
          placeholder="问问助手，比如：你们几点关门"
          aria-label="聊天输入"
          className="min-w-0 flex-1 rounded-xl border border-neutral-300 px-3 py-2 text-sm text-neutral-900"
        />
        <button
          type="submit"
          disabled={!canSend}
          className="shrink-0 rounded-xl bg-neutral-900 px-4 py-2 text-sm text-white disabled:bg-neutral-300"
        >
          发送
        </button>
      </form>
    </div>
  );
});

const STATUS_ZH: Record<string, string> = {
  pending_confirm: "等你确认",
  confirmed: "已确认",
  issued: "已出票",
  expired: "已过期",
  cancelled: "已取消",
  refunded: "已退款",
  draft: "方案已选好，还没发起",
  arranged: "已安排妥当",
  partial_failed: "部分未成",
  paid_virtual: "已付（虚拟）",
};

export function statusToZh(status: string | null | undefined): string {
  if (!status) return "尚未发起";
  return STATUS_ZH[status] ?? status;
}

export function formatBeijingChinese(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${m}月${day}日 ${hh}:${mm}`;
}

export function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 北京时间「10月11日 周日」 */
export function formatChineseDay(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const d = new Date(ms + 8 * 60 * 60 * 1000);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${WEEKDAYS[d.getUTCDay()]}`;
}

/** 金额统一写法：¥55 */
export function yuanLabel(cents: number): string {
  return `¥${formatYuan(cents)}`;
}

/** 票价统一写法：¥55 × 2 人 = ¥110 */
export function unitTimesLine(
  unitCents: number,
  count: number,
  totalCents?: number,
): string {
  const total = totalCents ?? unitCents * count;
  return `${yuanLabel(unitCents)} × ${count} 人 = ${yuanLabel(total)}`;
}

export type PlanHeadlineInput = {
  status: string;
  reservation_status?: string | null;
  ticket_status?: string | null;
  payment_status?: string | null;
  ticket_order_id?: string | null;
  reservation_id?: string | null;
};

/**
 * 方案页顶部那句话：按真实状态说，不提前说「安排好了」。
 * tone：done 绿色，其余灰色。
 */
export function planHeadline(d: PlanHeadlineInput): {
  text: string;
  tone: "done" | "info";
} {
  const res = d.reservation_status ?? null;
  const ticket = d.ticket_status ?? null;
  const paid = d.payment_status === "paid_virtual";
  if (d.status === "cancelled")
    return { text: "已取消：这套方案不去了。", tone: "info" };
  if (d.status === "draft" || (!res && !ticket)) {
    return {
      text: "待发起：方案已选好，点「发起订位」后再分别去店家确认页确认。",
      tone: "info",
    };
  }
  if (ticket === "refunded" && res === "confirmed") {
    return { text: "电影票已退，餐厅订位还在。", tone: "info" };
  }
  if (ticket === "refunded") return { text: "电影票已退。", tone: "info" };
  if (res === "pending_confirm" || ticket === "pending_confirm") {
    return {
      text: "待确认：请分别在餐厅、影院确认页点确认。本页大约每 5 秒刷新。",
      tone: "info",
    };
  }
  if (ticket === "issued" && !paid) {
    return {
      text: "待付款：影院已出票，点下面「付电影票（虚拟币）」付款。",
      tone: "info",
    };
  }
  const resOk = !res || res === "confirmed";
  const ticketOk = !ticket || (ticket === "issued" && paid);
  if (resOk && ticketOk)
    return { text: "已安排好：订位和电影票都办妥了。", tone: "done" };
  if (
    res === "cancelled" ||
    res === "expired" ||
    ticket === "cancelled" ||
    ticket === "expired"
  ) {
    return { text: "有一项没办成（已取消或过期），详情见下方。", tone: "info" };
  }
  return { text: "处理中，详情见下方。", tone: "info" };
}

// ── C25c 影院票状态中文 ────────────────────────────────────────────────

/**
 * 影票状态的中文说法。
 *
 * 比通用 STATUS_ZH 更细：已出票的票还要看「检票了没」「付了没」，
 * 所以单独一张表（ticketStatusToZh），不混进 STATUS_ZH。
 */
export function ticketStatusToZh(
  status: string,
  extra?: { checked_in_at?: string | null; payment_status?: string | null },
): string {
  const checkedIn = Boolean(extra?.checked_in_at);
  const paid = extra?.payment_status === "paid_virtual";

  switch (status) {
    case "pending_confirm":
      return "待付款";
    case "issued":
      if (checkedIn) return "已检票";
      return paid ? "待使用" : "待付款";
    case "cancelled":
      return "已取消";
    case "expired":
      return "已过期";
    case "refunded":
      return "已退票";
    default:
      return status;
  }
}

/** 影票状态对应的提示色（页面画标签用） */
export function ticketStatusTone(
  status: string,
  extra?: { checked_in_at?: string | null; payment_status?: string | null },
): "ok" | "info" | "warn" | "done" {
  const checkedIn = Boolean(extra?.checked_in_at);
  switch (status) {
    case "issued":
      if (checkedIn) return "done";
      return extra?.payment_status === "paid_virtual" ? "ok" : "warn";
    case "pending_confirm":
      return "warn";
    case "refunded":
    case "cancelled":
    case "expired":
      return "info";
    default:
      return "info";
  }
}

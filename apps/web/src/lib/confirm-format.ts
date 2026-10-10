/** 确认页共用：北京时间中文格式、状态中文、联系人显示 */

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** "2026-10-11T11:00:00Z" → "10月11日 周日 19:00"（北京时间）；无效时返回空串 */
export function formatBeijingDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const bj = new Date(date.getTime() + 8 * 3600_000);
  const hh = String(bj.getUTCHours()).padStart(2, "0");
  const mm = String(bj.getUTCMinutes()).padStart(2, "0");
  return `${bj.getUTCMonth() + 1}月${bj.getUTCDate()}日 ${WEEKDAYS[bj.getUTCDay()]} ${hh}:${mm}`;
}

/** 只有时分："21:03" */
export function formatBeijingTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const bj = new Date(date.getTime() + 8 * 3600_000);
  return `${String(bj.getUTCHours()).padStart(2, "0")}:${String(bj.getUTCMinutes()).padStart(2, "0")}`;
}

export function reservationStatusZh(status: string): string {
  const map: Record<string, string> = {
    pending_confirm: "等你确认",
    confirmed: "已订好",
    cancelled: "已取消",
    expired: "已过期",
    rejected: "店家没接",
    completed: "已到店",
    no_show: "未到店",
  };
  return map[status] ?? "处理中";
}

export function ticketStatusZh(status: string): string {
  const map: Record<string, string> = {
    pending_confirm: "等你确认",
    confirmed: "已确认",
    issued: "已出票",
    expired: "已过期",
    cancelled: "已取消",
    refunded: "已退票",
  };
  return map[status] ?? "处理中";
}

/** 有手机号显示「名字（手机）」，没有就只显示名字，绝不出现空括号 */
export function formatContact(name: string | null | undefined, phone: string | null | undefined): string {
  const n = (name ?? "").trim();
  const p = (phone ?? "").trim();
  if (n && p) return `${n}（${p}）`;
  return n || p || "未填";
}

export function formatYuanCents(cents: number): string {
  const yuan = cents / 100;
  return `¥${Number.isInteger(yuan) ? yuan : yuan.toFixed(2)}`;
}

export function ticketLoadError(status: number): string {
  if (status === 404) return "链接无效或订单不存在";
  if (status === 410) return "确认已超时，座位已释放，请让助理重新锁座";
  return "加载失败，请稍后重试";
}

export function reservationLoadError(status: number): string {
  if (status === 404) return "链接无效或订位不存在";
  if (status === 410) return "确认已超时，请让助理重新发起订位";
  return "加载失败，请稍后重试";
}

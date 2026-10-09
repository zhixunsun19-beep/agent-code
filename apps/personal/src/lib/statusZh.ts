const STATUS_ZH: Record<string, string> = {
  pending_confirm: "等你确认",
  confirmed: "已确认",
  issued: "已出票",
  expired: "已过期",
  cancelled: "已取消",
  refunded: "已退款",
  draft: "草稿",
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
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${y}年${m}月${day}日 ${hh}:${mm}`;
}

export function formatYuan(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

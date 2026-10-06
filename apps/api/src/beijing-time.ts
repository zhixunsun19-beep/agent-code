/** 北京时间（UTC+8）切日工具：数据库存 UTC，查询边界在这里换算。 */

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 把「当前时刻」换算成北京日历日 YYYY-MM-DD */
export function beijingYmd(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + BEIJING_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 校验并规范化 YYYY-MM-DD；非法返回 null */
export function parseYmd(value: string): string | null {
  const match = YMD_PATTERN.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));

  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * 北京日历日 [ymd, ymd+1) 对应的 UTC 半开区间。
 * 例如 2026-10-06 → [2026-10-05T16:00:00.000Z, 2026-10-06T16:00:00.000Z)
 */
export function beijingDayUtcRange(ymd: string): { start: Date; end: Date } {
  const normalized = parseYmd(ymd);
  if (!normalized) {
    throw new Error(`invalid ymd: ${ymd}`);
  }

  const [y, m, d] = normalized.split("-").map(Number) as [number, number, number];
  const start = new Date(Date.UTC(y, m - 1, d) - BEIJING_OFFSET_MS);
  const end = new Date(start.getTime() + DAY_MS);
  return { start, end };
}

/** 含今天往前共 days 个北京自然日的 UTC 半开区间（默认 7） */
export function beijingLastDaysUtcRange(
  days: number,
  now: Date = new Date(),
): { start: Date; end: Date; fromYmd: string; toYmd: string } {
  const toYmd = beijingYmd(now);
  const toRange = beijingDayUtcRange(toYmd);
  const fromStart = new Date(toRange.start.getTime() - (days - 1) * DAY_MS);
  const fromYmd = beijingYmd(fromStart);
  return { start: fromStart, end: toRange.end, fromYmd, toYmd };
}

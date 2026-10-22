/**
 * 判断某时刻（按 UTC+8 解释营业时间）是否在营业时段内。
 * 支持跨午夜（如 10:00–02:00）。
 */

import { beijingYmd, parseYmd } from "./beijing-time";

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export function utcToBeijingHm(date: Date): string {
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  const h = String(shifted.getUTCHours()).padStart(2, "0");
  const m = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

/** 解析 opening_hours；支持 mon-sun / 单日 key */
export function resolveOpeningRange(
  openingHours: Record<string, string> | null | undefined,
  ymd: string,
): { startHm: string; endHm: string } | null {
  if (!openingHours) {
    return null;
  }
  const date = parseYmd(ymd);
  if (!date) {
    return null;
  }
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const keys = [
    ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][dow],
    "mon-sun",
    "daily",
  ];

  for (const key of keys) {
    if (!key) {
      continue;
    }
    const raw = openingHours[key];
    if (!raw) {
      continue;
    }
    const match = /^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/.exec(raw.trim());
    if (match) {
      return { startHm: match[1]!, endHm: match[2]! };
    }
  }
  return null;
}

function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

function addBeijingDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/**
 * 仅按 opening_hours 判断 at 是否在营业时段（忽略 is_open 开关）。
 * 跨午夜：endHm <= startHm 时视为跨到次日。
 */
export function isWithinOpeningHours(
  openingHours: Record<string, string> | null | undefined,
  at: Date,
): boolean {
  const ymd = beijingYmd(at);
  const hm = utcToBeijingHm(at);
  const minutes = hmToMinutes(hm);

  const today = resolveOpeningRange(openingHours, ymd);
  if (today) {
    const start = hmToMinutes(today.startHm);
    const end = hmToMinutes(today.endHm);
    if (end > start) {
      // 同日： [start, end)
      if (minutes >= start && minutes < end) {
        return true;
      }
    } else if (end <= start) {
      // 跨午夜：当天从 start 到 24:00
      if (minutes >= start) {
        return true;
      }
    }
  }

  // 也可能落在「昨天开、今天凌晨关」的跨午夜尾巴
  const yesterday = addBeijingDays(ymd, -1);
  if (!parseYmd(yesterday)) {
    return false;
  }
  const prev = resolveOpeningRange(openingHours, yesterday);
  if (!prev) {
    return false;
  }
  const start = hmToMinutes(prev.startHm);
  const end = hmToMinutes(prev.endHm);
  if (end <= start && minutes < end) {
    return true;
  }
  return false;
}

/**
 * 某时刻是否营业：
 * - 手动 is_open=false → 一律不营业
 * - 否则看 opening_hours（含跨午夜）
 * - 没有 opening_hours → 仅看 is_open
 */
export function isMerchantOpenAt(options: {
  isOpen: boolean;
  openingHours: Record<string, string> | null | undefined;
  at: Date;
}): boolean {
  if (!options.isOpen) {
    return false;
  }
  if (!options.openingHours || Object.keys(options.openingHours).length === 0) {
    return true;
  }
  return isWithinOpeningHours(options.openingHours, options.at);
}

/** 把 ISO 字符串解析成 Date；非法返回 null */
export function parseIsoInstant(value: string): Date | null {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return null;
  }
  return new Date(ms);
}

/** 测试辅助：北京墙钟 → UTC Date（与种子一致） */
export function beijingWallToUtc(ymd: string, hm: string): Date {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const [hh, mm] = hm.split(":").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - BEIJING_OFFSET_MS);
}

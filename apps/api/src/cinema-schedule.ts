/**
 * 影院场次时间算法（C19a）。
 * 全仓库散场时间只通过本文件的函数计算，禁止各处各自加片长。
 *
 * 散场 = 开场 + 映前广告 + 片长
 * 厅占用结束（排片冲突用）= 散场 + 清场
 */

export type CinemaScheduleConfig = {
  /** 映前广告（分钟），默认 15 */
  trailerMinutes: number;
  /** 清场（分钟），默认 15 */
  cleanupMinutes: number;
};

export const DEFAULT_TRAILER_MINUTES = 15;
export const DEFAULT_CLEANUP_MINUTES = 15;

export const DEFAULT_SCHEDULE_CONFIG: CinemaScheduleConfig = {
  trailerMinutes: DEFAULT_TRAILER_MINUTES,
  cleanupMinutes: DEFAULT_CLEANUP_MINUTES,
};

function minutesToMs(minutes: number): number {
  return minutes * 60 * 1000;
}

/**
 * 散场时间 = 开场 + 广告 + 片长。
 * 可跨午夜；不依赖本机时区（纯毫秒加减）。
 */
export function computeShowEndsAt(
  startsAt: Date,
  durationMinutes: number,
  trailerMinutes: number = DEFAULT_TRAILER_MINUTES,
): Date {
  if (durationMinutes <= 0) {
    throw new Error(`invalid durationMinutes: ${durationMinutes}`);
  }
  if (trailerMinutes < 0) {
    throw new Error(`invalid trailerMinutes: ${trailerMinutes}`);
  }
  return new Date(
    startsAt.getTime() + minutesToMs(trailerMinutes) + minutesToMs(durationMinutes),
  );
}

/** 本场占用影厅到何时：散场 + 清场（下一场可从此刻开场，首尾相接允许） */
export function computeHallOccupiedUntil(
  startsAt: Date,
  durationMinutes: number,
  config: CinemaScheduleConfig = DEFAULT_SCHEDULE_CONFIG,
): Date {
  const endsAt = computeShowEndsAt(startsAt, durationMinutes, config.trailerMinutes);
  if (config.cleanupMinutes < 0) {
    throw new Error(`invalid cleanupMinutes: ${config.cleanupMinutes}`);
  }
  return new Date(endsAt.getTime() + minutesToMs(config.cleanupMinutes));
}

/**
 * 两场是否冲突：区间 [开场, 占用结束) 半开，首尾相接（上一场占用结束 === 下一场开场）不冲突。
 */
export function showtimesOverlap(
  a: { startsAt: Date; occupiedUntil: Date },
  b: { startsAt: Date; occupiedUntil: Date },
): boolean {
  return a.startsAt.getTime() < b.occupiedUntil.getTime() && b.startsAt.getTime() < a.occupiedUntil.getTime();
}

export const SHOWTIME_LANGUAGES = ["mandarin", "original"] as const;
export type ShowtimeLanguage = (typeof SHOWTIME_LANGUAGES)[number];

export const SHOWTIME_FORMATS = ["2D", "3D", "IMAX"] as const;
export type ShowtimeFormat = (typeof SHOWTIME_FORMATS)[number];

export function isShowtimeLanguage(value: unknown): value is ShowtimeLanguage {
  return typeof value === "string" && (SHOWTIME_LANGUAGES as readonly string[]).includes(value);
}

export function isShowtimeFormat(value: unknown): value is ShowtimeFormat {
  return typeof value === "string" && (SHOWTIME_FORMATS as readonly string[]).includes(value);
}

export function hallSupportsFormat(
  supportedFormats: string[] | null | undefined,
  format: string,
): boolean {
  const list = supportedFormats ?? [];
  return list.includes(format);
}

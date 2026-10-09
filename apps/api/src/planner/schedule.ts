/**
 * 约会时间线纯计算（C21b）。步行分钟 + 余量由调用方传入；散场用场次自带 ends_at。
 */

export const DEFAULT_WALK_BUFFER_MINUTES = 10;

export type TimelineEatThenWatch = {
  order: "eat_then_watch";
  dinnerStartIso: string;
  dinnerEndIso: string;
  walkMinutes: number;
  leaveAtIso: string;
  arriveCinemaIso: string;
  showStartIso: string;
  showEndIso: string;
  ok: boolean;
  reason?: string;
};

export type TimelineWatchThenEat = {
  order: "watch_then_eat";
  showStartIso: string;
  showEndIso: string;
  walkMinutes: number;
  leaveAtIso: string;
  arriveRestaurantIso: string;
  dinnerStartIso: string;
  dinnerEndIso: string;
  ok: boolean;
  reason?: string;
};

export type DateTimeline = TimelineEatThenWatch | TimelineWatchThenEat;

function addMinutes(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

/** 北京墙钟 HH:mm 是否 >= 目标时刻（同日比较用 ISO 瞬间） */
export function beijingHmFromIso(iso: string): string {
  const ms = Date.parse(iso);
  const shifted = new Date(ms + 8 * 60 * 60 * 1000);
  const h = String(shifted.getUTCHours()).padStart(2, "0");
  const m = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export function hmToMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

export function buildEatThenWatchTimeline(input: {
  dinnerStartIso: string;
  dinnerMinutes: number;
  walkMinutes: number;
  showStartIso: string;
  showEndIso: string;
  bufferMinutes?: number;
}): TimelineEatThenWatch {
  const buffer = input.bufferMinutes ?? DEFAULT_WALK_BUFFER_MINUTES;
  const dinnerEndIso = addMinutes(input.dinnerStartIso, input.dinnerMinutes);
  const leaveAtIso = dinnerEndIso;
  const arriveCinemaIso = addMinutes(leaveAtIso, input.walkMinutes);
  const readyAt = Date.parse(addMinutes(arriveCinemaIso, buffer));
  const showStart = Date.parse(input.showStartIso);
  const ok = showStart >= readyAt;
  return {
    order: "eat_then_watch",
    dinnerStartIso: input.dinnerStartIso,
    dinnerEndIso,
    walkMinutes: input.walkMinutes,
    leaveAtIso,
    arriveCinemaIso,
    showStartIso: input.showStartIso,
    showEndIso: input.showEndIso,
    ok,
    reason: ok
      ? undefined
      : `散场前衔接不上：到影院并留 ${buffer} 分钟余量后已是 ${new Date(readyAt).toISOString()}，开场为 ${input.showStartIso}`,
  };
}

export function buildWatchThenEatTimeline(input: {
  showStartIso: string;
  showEndIso: string;
  walkMinutes: number;
  dinnerStartIso: string;
  dinnerMinutes: number;
  bufferMinutes?: number;
}): TimelineWatchThenEat {
  const buffer = input.bufferMinutes ?? DEFAULT_WALK_BUFFER_MINUTES;
  const leaveAtIso = input.showEndIso;
  const arriveRestaurantIso = addMinutes(leaveAtIso, input.walkMinutes);
  const readyAt = Date.parse(addMinutes(arriveRestaurantIso, buffer));
  const dinnerStart = Date.parse(input.dinnerStartIso);
  const ok = dinnerStart >= readyAt;
  return {
    order: "watch_then_eat",
    showStartIso: input.showStartIso,
    showEndIso: input.showEndIso,
    walkMinutes: input.walkMinutes,
    leaveAtIso,
    arriveRestaurantIso,
    dinnerStartIso: input.dinnerStartIso,
    dinnerEndIso: addMinutes(input.dinnerStartIso, input.dinnerMinutes),
    ok,
    reason: ok
      ? undefined
      : `电影散场后赶不上订位：到餐厅并留 ${buffer} 分钟余量后已是 ${new Date(readyAt).toISOString()}，订位为 ${input.dinnerStartIso}`,
  };
}

/** 从座位图里挑连续空座（最终以 hold_seats 成功为准） */
export function pickContiguousSeats(
  seats: Array<{ label: string; status: string }>,
  count: number,
): string[] | null {
  const byRow = new Map<string, Array<{ col: number; label: string }>>();
  for (const seat of seats) {
    if (seat.status !== "available") continue;
    const match = /^([A-Z]+)(\d+)$/i.exec(seat.label.trim());
    if (!match) continue;
    const row = match[1]!.toUpperCase();
    const col = Number(match[2]);
    const list = byRow.get(row) ?? [];
    list.push({ col, label: seat.label.toUpperCase() });
    byRow.set(row, list);
  }
  for (const list of byRow.values()) {
    list.sort((a, b) => a.col - b.col);
    for (let i = 0; i <= list.length - count; i += 1) {
      const slice = list.slice(i, i + count);
      let contiguous = true;
      for (let k = 1; k < slice.length; k += 1) {
        if (slice[k]!.col !== slice[k - 1]!.col + 1) {
          contiguous = false;
          break;
        }
      }
      if (contiguous) return slice.map((s) => s.label);
    }
  }
  return null;
}

export function formatYuanFromCents(cents: number): string {
  const yuan = cents / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

export function withinShowWindow(
  showStartIso: string,
  earliestHm: string | null | undefined,
  latestHm: string | null | undefined,
): boolean {
  const hm = beijingHmFromIso(showStartIso);
  const minutes = hmToMinutes(hm);
  if (earliestHm && minutes < hmToMinutes(earliestHm)) return false;
  if (latestHm && minutes > hmToMinutes(latestHm)) return false;
  return true;
}

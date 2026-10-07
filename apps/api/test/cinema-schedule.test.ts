import { describe, expect, it } from "vitest";

import {
  computeHallOccupiedUntil,
  computeShowEndsAt,
  hallSupportsFormat,
  showtimesOverlap,
} from "../src/cinema-schedule";

describe("C19a：散场与厅规格", () => {
  it("散场 = 开场 + 广告 + 片长（含跨午夜）", () => {
    // 北京 2026-10-07 23:00 = UTC 15:00
    const startsAt = new Date("2026-10-07T15:00:00.000Z");
    const endsAt = computeShowEndsAt(startsAt, 120, 15);
    // 15 + 120 = 135 分钟 → UTC 17:15 = 北京次日 01:15
    expect(endsAt.toISOString()).toBe("2026-10-07T17:15:00.000Z");

    const occupied = computeHallOccupiedUntil(startsAt, 120, {
      trailerMinutes: 15,
      cleanupMinutes: 15,
    });
    expect(occupied.toISOString()).toBe("2026-10-07T17:30:00.000Z");
  });

  it("广告 0 时散场 = 开场 + 片长", () => {
    const startsAt = new Date("2026-10-07T02:00:00.000Z");
    const endsAt = computeShowEndsAt(startsAt, 90, 0);
    expect(endsAt.toISOString()).toBe("2026-10-07T03:30:00.000Z");
  });

  it("不支持 IMAX 的厅排 IMAX 被拒（校验函数）", () => {
    expect(hallSupportsFormat(["2D", "3D"], "IMAX")).toBe(false);
    expect(hallSupportsFormat(["2D", "3D", "IMAX"], "IMAX")).toBe(true);
    expect(hallSupportsFormat(["2D", "3D"], "2D")).toBe(true);
  });

  it("首尾相接不冲突；重叠冲突", () => {
    const a = {
      startsAt: new Date("2026-10-07T02:00:00.000Z"),
      occupiedUntil: new Date("2026-10-07T04:30:00.000Z"),
    };
    const bTouch = {
      startsAt: new Date("2026-10-07T04:30:00.000Z"),
      occupiedUntil: new Date("2026-10-07T07:00:00.000Z"),
    };
    const bOverlap = {
      startsAt: new Date("2026-10-07T04:29:00.000Z"),
      occupiedUntil: new Date("2026-10-07T07:00:00.000Z"),
    };
    expect(showtimesOverlap(a, bTouch)).toBe(false);
    expect(showtimesOverlap(a, bOverlap)).toBe(true);
  });
});

import { describe, expect, it } from "vitest";

import {
  isStopSale,
  validateCoupleSeats,
  wouldLeaveOrphanSeats,
} from "../src/cinema-seat-rules";

const meta = {
  rowCount: 1,
  seatsPerRow: 6,
  blockedSeats: [] as string[],
  couplePairs: [
    ["A3", "A4"],
    ["A5", "A6"],
  ],
  accessibleSeats: [] as string[],
};

describe("C19d：选座规则", () => {
  it("情侣座拆开 → 拒绝", () => {
    const r = validateCoupleSeats(["A3"], meta.couplePairs);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("couple_seat_must_pair");
    expect(validateCoupleSeats(["A3", "A4"], meta.couplePairs).ok).toBe(true);
  });

  it("孤座正例：中间留一个空 → orphan", () => {
    // 占 A1、A3，锁 A5 → A2 和 A4 可能成孤座；更简单：已占 A1 A3，锁空 → A2 是孤座
    const occupied = new Set(["A1", "A3"]);
    const r = wouldLeaveOrphanSeats(meta, occupied, []);
    expect(r.orphan).toBe(true);
    expect(r.orphans).toContain("A2");
  });

  it("孤座反例：锁座后不产生新夹心空座", () => {
    const occupied = new Set<string>();
    const r = wouldLeaveOrphanSeats(meta, occupied, ["A1", "A2"]);
    expect(r.orphan).toBe(false);
  });

  it("例外：该排本来就全是零散单座时允许", () => {
    // A1 taken, A2 empty, A3 taken, A4 empty, A5 taken, A6 empty → 全是零散
    const occupied = new Set(["A1", "A3", "A5"]);
    const r = wouldLeaveOrphanSeats(meta, occupied, []);
    // 锁座前已全是零散 → 例外，不报 orphan
    expect(r.orphan).toBe(false);
  });

  it("停售窗口", () => {
    const starts = new Date("2026-10-07T03:00:00.000Z");
    const now = new Date("2026-10-07T02:50:00.000Z"); // 开场前 10 分钟
    expect(isStopSale(starts, now, 15)).toBe(true);
    expect(isStopSale(starts, now, 5)).toBe(false);
  });
});

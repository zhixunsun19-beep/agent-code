import { describe, expect, it } from "vitest";

import {
  beijingDayUtcRange,
  beijingLastDaysUtcRange,
  beijingYmd,
  parseYmd,
} from "../src/beijing-time";

describe("beijing-time", () => {
  it("UTC 15:59 仍是北京昨天；16:00 起算北京今天", () => {
    const before = new Date("2026-10-05T15:59:59.999Z");
    const after = new Date("2026-10-05T16:00:00.000Z");

    expect(beijingYmd(before)).toBe("2026-10-05");
    expect(beijingYmd(after)).toBe("2026-10-06");
  });

  it("北京日边界换算到 UTC 16:00", () => {
    const { start, end } = beijingDayUtcRange("2026-10-06");
    expect(start.toISOString()).toBe("2026-10-05T16:00:00.000Z");
    expect(end.toISOString()).toBe("2026-10-06T16:00:00.000Z");
  });

  it("7d 含今天往前共 7 个自然日", () => {
    const now = new Date("2026-10-06T08:00:00.000Z"); // 北京 16:00
    const window = beijingLastDaysUtcRange(7, now);
    expect(window.toYmd).toBe("2026-10-06");
    expect(window.fromYmd).toBe("2026-09-30");
    expect(window.start.toISOString()).toBe("2026-09-29T16:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-10-06T16:00:00.000Z");
  });

  it("非法日期返回 null", () => {
    expect(parseYmd("2026-13-01")).toBeNull();
    expect(parseYmd("2026-02-30")).toBeNull();
    expect(parseYmd("yesterday")).toBeNull();
    expect(parseYmd("2026-10-06")).toBe("2026-10-06");
  });
});

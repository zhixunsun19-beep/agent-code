import { describe, expect, it } from "vitest";

import {
  computeTicketUnitPriceCents,
  DEMO_PRICING_CONFIG,
  resolveSlotKind,
} from "../src/cinema-pricing";

describe("C19c：票种与时段算价", () => {
  const base = 4500;
  // 北京 10:00 = UTC 02:00 → 早场
  const early = new Date("2026-10-07T02:00:00.000Z");
  // 北京 14:00 = UTC 06:00 → 普通
  const normal = new Date("2026-10-07T06:00:00.000Z");
  // 北京 19:00 = UTC 11:00 → 黄金
  const golden = new Date("2026-10-07T11:00:00.000Z");

  it("识别早场 / 黄金场 / 普通时段", () => {
    expect(resolveSlotKind(early, DEMO_PRICING_CONFIG)).toBe("early");
    expect(resolveSlotKind(normal, DEMO_PRICING_CONFIG)).toBe("normal");
    expect(resolveSlotKind(golden, DEMO_PRICING_CONFIG)).toBe("golden");
  });

  it("各组合：时段 × 票种", () => {
    // 早场 adult = 4500-500=4000；student 80%=3200；child fixed=2500
    expect(computeTicketUnitPriceCents(base, "adult", early, DEMO_PRICING_CONFIG)).toBe(4000);
    expect(computeTicketUnitPriceCents(base, "student", early, DEMO_PRICING_CONFIG)).toBe(3200);
    expect(computeTicketUnitPriceCents(base, "child", early, DEMO_PRICING_CONFIG)).toBe(2500);

    // 普通 adult=4500；student=3600；child=2500
    expect(computeTicketUnitPriceCents(base, "adult", normal, DEMO_PRICING_CONFIG)).toBe(4500);
    expect(computeTicketUnitPriceCents(base, "student", normal, DEMO_PRICING_CONFIG)).toBe(3600);
    expect(computeTicketUnitPriceCents(base, "child", normal, DEMO_PRICING_CONFIG)).toBe(2500);

    // 黄金 adult=5500；student=4400；child=2500
    expect(computeTicketUnitPriceCents(base, "adult", golden, DEMO_PRICING_CONFIG)).toBe(5500);
    expect(computeTicketUnitPriceCents(base, "student", golden, DEMO_PRICING_CONFIG)).toBe(4400);
    expect(computeTicketUnitPriceCents(base, "child", golden, DEMO_PRICING_CONFIG)).toBe(2500);
  });

  it("结果不得小于 0", () => {
    const cfg = {
      ...DEMO_PRICING_CONFIG,
      early_bird_adjust_cents: -99999,
      ticket_types: {
        adult: { mode: "base" as const },
        student: { mode: "base" as const },
        child: { mode: "base" as const },
      },
    };
    expect(computeTicketUnitPriceCents(100, "adult", early, cfg)).toBe(0);
  });
});

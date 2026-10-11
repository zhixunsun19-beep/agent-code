import { describe, expect, it } from "vitest";

import { planHeadline, unitTimesLine, yuanLabel } from "../src/lib/statusZh";

describe("方案页顶部状态按真实状态说", () => {
  it("没付款前不说安排好了", () => {
    expect(planHeadline({ status: "draft" }).text).toMatch(/^待发起/);
    expect(
      planHeadline({ status: "pending", reservation_status: "pending_confirm", ticket_status: "pending_confirm" }).text,
    ).toMatch(/^待确认/);
    const unpaid = planHeadline({ status: "arranged", reservation_status: "confirmed", ticket_status: "issued" });
    expect(unpaid.text).toMatch(/^待付款/);
    expect(unpaid.text).not.toContain("安排好");
    const done = planHeadline({
      status: "arranged",
      reservation_status: "confirmed",
      ticket_status: "issued",
      payment_status: "paid_virtual",
    });
    expect(done).toEqual({ text: "已安排好：订位和电影票都办妥了。", tone: "done" });
    expect(planHeadline({ status: "arranged", reservation_status: "confirmed" }).tone).toBe("done");
    expect(
      planHeadline({ status: "partial_failed", reservation_status: "confirmed", ticket_status: "refunded" }).text,
    ).toBe("电影票已退，餐厅订位还在。");
  });
});

describe("金额统一用 ¥", () => {
  it("票价写成 ¥55 × 2 人 = ¥110", () => {
    expect(unitTimesLine(5500, 2)).toBe("¥55 × 2 人 = ¥110");
    expect(yuanLabel(3550)).toBe("¥35.50");
  });
});

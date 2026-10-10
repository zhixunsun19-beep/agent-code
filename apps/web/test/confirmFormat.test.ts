import { describe, expect, it } from "vitest";

import {
  formatBeijingDateTime,
  formatContact,
  reservationStatusZh,
  ticketStatusZh,
} from "../src/lib/confirm-format";

describe("确认页格式", () => {
  it("北京时间中文格式，不出现 Invalid Date / 英文 AM PM", () => {
    expect(formatBeijingDateTime("2026-10-11T04:30:00.000Z")).toBe("10月11日 周日 12:30");
    expect(formatBeijingDateTime(null)).toBe("");
    expect(formatBeijingDateTime("not-a-date")).toBe("");
  });
  it("状态是中文", () => {
    expect(reservationStatusZh("pending_confirm")).toBe("等你确认");
    expect(reservationStatusZh("confirmed")).toBe("已订好");
    expect(ticketStatusZh("refunded")).toBe("已退票");
    expect(reservationStatusZh("weird_status")).not.toMatch(/[a-z_]/);
  });
  it("没有手机号只显示名字，不出现空括号或占位号", () => {
    expect(formatContact("至洵", "")).toBe("至洵");
    expect(formatContact("至洵", null)).toBe("至洵");
    expect(formatContact("至洵", "138****1234")).toBe("至洵（138****1234）");
  });
});

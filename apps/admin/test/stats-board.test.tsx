import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STATS_POLL_MS, StatsBoard } from "../src/components/StatsBoard";
import { ADMIN_TOKEN_KEY } from "../src/lib/orders";

const STATS = {
  range: "today",
  from_ymd: "2026-10-14",
  to_ymd: "2026-10-14",
  session_count: 3,
  interaction_rate: 0.5,
  recommend_usage_rate: null,
  recommend_order_rate: null,
  targets: { interaction_rate: 0.3, recommend_usage_rate: 0.2, recommend_order_rate: 0.1 },
  submitted_order_count: 2,
  revenue_cents: 3200,
  avg_ticket_cents: 1600,
  staff_request_count: 0,
  top_items: [],
  today_revenue_cents: 12350,
  today_order_count: 4,
  pending_staff_count: 2,
  top5_items: [
    { name: "米饭", quantity: 6 },
    { name: "拍黄瓜", quantity: 3 },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, `t-${Math.random().toString(36).slice(2)}`);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("StatsBoard C24e", () => {
  it("4 张卡片显示对的数字，30 秒自动刷新", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve({ ok: true, status: 200, json: async () => ({ stats: STATS }) }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<StatsBoard />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByTestId("card-revenue").textContent).toContain("123.50 元");
    expect(screen.getByTestId("card-revenue").textContent).toContain("只算已接单");
    expect(screen.getByTestId("card-orders").textContent).toContain("4");
    expect(screen.getByTestId("card-pending").textContent).toContain("2");
    expect(screen.getByTestId("card-top5").textContent).toContain("1. 米饭 × 6");
    expect(screen.getByTestId("card-top5").textContent).toContain("2. 拍黄瓜 × 3");

    const calls = fetchMock.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATS_POLL_MS);
    });
    expect(fetchMock.mock.calls.length).toBe(calls + 1);
  });
});

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrdersBoard } from "../src/components/OrdersBoard";
import { ADMIN_TOKEN_KEY, ORDERS_POLL_MS, formatYuan } from "../src/lib/orders";

type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

const SAMPLE_ORDER = {
  id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeee123456",
  status: "submitted" as const,
  submitted_at: "2026-10-05T10:00:00.000Z",
  total_cents: 1900,
  party_size: 2,
  session_id: "session-1",
  restaurant_id: "restaurant-1",
  order_id_tail: "123456",
  table_label: "3",
  items: [
    {
      name: "拍黄瓜",
      quantity: 1,
      unit_price_cents: 1600,
      subtotal_cents: 1600,
    },
    {
      name: "米饭",
      quantity: 1,
      unit_price_cents: 300,
      subtotal_cents: 300,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("formatYuan", () => {
  it("整元无小数，有角分保留两位", () => {
    expect(formatYuan(300)).toBe("3");
    expect(formatYuan(1550)).toBe("15.50");
  });
});

describe("OrdersBoard", () => {
  it("无 token：看见输入框，不发起 orders 请求", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    render(<OrdersBoard />);

    expect(screen.getByLabelText("管理员口令")).toBeDefined();
    expect(screen.getByText("保存并查看")).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("保存 token 后立刻请求 /api/admin/orders，header 含 Bearer", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(200, { orders: [] }));
    vi.stubGlobal("fetch", fetchSpy);

    render(<OrdersBoard />);

    fireEvent.change(screen.getByLabelText("管理员口令"), {
      target: { value: "test-token-c13" },
    });
    fireEvent.click(screen.getByText("保存并查看"));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalled();
    });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/orders");
    expect(init.headers).toEqual({ Authorization: "Bearer test-token-c13" });
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_KEY)).toBe("test-token-c13");
  });

  it("挂载后假定时器快进 5s 再请求；卸载后不再请求", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(200, { orders: [] }));
    vi.stubGlobal("fetch", fetchSpy);

    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "poll-token");
    const { unmount } = render(<OrdersBoard />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ORDERS_POLL_MS);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ORDERS_POLL_MS * 2);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("mock 返回一单：出现末 6 位与合计；空数组显示暂无", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { orders: [SAMPLE_ORDER] }))
      .mockResolvedValueOnce(jsonResponse(200, { orders: [] }));
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "list-token");

    const { unmount } = render(<OrdersBoard />);

    await waitFor(() => {
      expect(screen.getByText("#123456")).toBeDefined();
    });
    expect(screen.getByText(/合计 19 元/)).toBeDefined();
    expect(screen.getByText("拍黄瓜")).toBeDefined();

    unmount();
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "empty-token");
    render(<OrdersBoard />);

    await waitFor(() => {
      expect(screen.getByText("暂无已提交订单")).toBeDefined();
    });
  });

  it("mock 401：提示重新输入", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(401, { error: "unauthorized" }));
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "bad-token");

    render(<OrdersBoard />);

    await waitFor(() => {
      expect(screen.getByText(/口令错误或已失效/)).toBeDefined();
    });
    expect(screen.getByLabelText("管理员口令")).toBeDefined();
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_KEY)).toBeNull();
  });
});

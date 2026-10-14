import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrdersBoard } from "../src/components/OrdersBoard";
import { bpToPercent, percentToBp } from "../src/components/StoreBoard";
import { ADMIN_TOKEN_KEY, ordersListUrl } from "../src/lib/orders";

function jsonResponse(status: number, payload: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

const ORDER = {
  id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeee654321",
  status: "submitted" as const,
  submitted_at: "2026-10-14T03:00:00.000Z",
  total_cents: 1600,
  party_size: 1,
  session_id: "s",
  restaurant_id: "r",
  order_id_tail: "654321",
  table_label: "3",
  accepted_at: null,
  items: [{ name: "拍黄瓜", quantity: 1, unit_price_cents: 1600, subtotal_cents: 1600 }],
};

function boardFetch() {
  return vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (url.includes("/staff-requests")) return jsonResponse(200, { requests: [] });
    if (init?.method === "POST") return jsonResponse(200, { order_id: ORDER.id, cancelled_at: "x" });
    if (url.startsWith("/api/admin/orders?")) return jsonResponse(200, { orders: [ORDER], total: 45, page: 1, pageSize: 20 });
    return jsonResponse(200, { orders: [ORDER] });
  });
}

beforeEach(() => {
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, `t-${Math.random().toString(36).slice(2)}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("ordersListUrl", () => {
  it("默认视图保持旧地址；筛选 / 搜索 / 翻页带参数", () => {
    expect(ordersListUrl("kitchen", "", 1)).toBe("/api/admin/orders");
    expect(ordersListUrl("pending_staff", "", 1)).toBe("/api/admin/orders?status=pending_staff&page=1&pageSize=20");
    expect(ordersListUrl("all", " 3 ", 2)).toBe("/api/admin/orders?status=all&q=3&page=2&pageSize=20");
  });
});

describe("percentToBp", () => {
  it("6 → 600；空 → 0；超过 30 或非法 → null", () => {
    expect(percentToBp("6")).toBe(600);
    expect(percentToBp("10.5")).toBe(1050);
    expect(percentToBp("")).toBe(0);
    expect(percentToBp("31")).toBeNull();
    expect(percentToBp("-1")).toBeNull();
    expect(percentToBp("abc")).toBeNull();
    expect(bpToPercent(600)).toBe("6");
  });
});

describe("OrdersBoard C24d", () => {
  it("点「取消」先出确认框；「再想想」不发请求；「确定取消」才 POST …/cancel 带原因", async () => {
    const fetchMock = boardFetch();
    vi.stubGlobal("fetch", fetchMock);
    render(<OrdersBoard />);

    fireEvent.click(await screen.findByRole("button", { name: "取消" }));
    expect(screen.getByRole("dialog", { name: "确定取消吗" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "再想想" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const posts = () => fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === "POST");
    expect(posts()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    const confirmButton = screen.getByRole("button", { name: "确定取消" }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true); // 没填原因不能点
    fireEvent.change(screen.getByLabelText("取消原因"), { target: { value: "食材用完" } });
    fireEvent.click(screen.getByRole("button", { name: "确定取消" }));

    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.[0]).toBe(`/api/admin/orders/${ORDER.id}/cancel`);
    expect(JSON.parse(String((posts()[0]?.[1] as RequestInit).body))).toEqual({ reason: "食材用完" });
  });

  it("店员取消成功后列表立刻更新：卡片马上显示取消，并立刻重新拉一次列表（不等下一轮轮询）", async () => {
    let cancelled = false;
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/staff-requests")) return jsonResponse(200, { requests: [] });
      if (init?.method === "POST") {
        cancelled = true;
        return jsonResponse(200, { order_id: ORDER.id, cancelled_at: "x" });
      }
      return jsonResponse(200, { orders: cancelled ? [] : [ORDER] });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<OrdersBoard />);

    fireEvent.click(await screen.findByRole("button", { name: "取消" }));
    fireEvent.change(screen.getByLabelText("取消原因"), { target: { value: "食材用完" } });
    const listCalls = () =>
      fetchMock.mock.calls.filter((call) => String(call[0]).startsWith("/api/admin/orders") && !(call[1] as RequestInit | undefined)?.method).length;
    const before = listCalls();
    fireEvent.click(screen.getByRole("button", { name: "确定取消" }));

    // 轮询间隔远大于 waitFor 的默认 1 秒：能等到说明是取消后马上拉的
    await waitFor(() => expect(listCalls()).toBe(before + 1));
    await waitFor(() => expect(screen.queryByText("#654321")).toBeNull());
  });

  it("已接单的单点「制作中」后，卡片状态马上变成「制作中」，不再停在「已接单」", async () => {
    const accepted = { ...ORDER, accepted_at: "2026-10-14T03:01:00.000Z", stage: "accepted", stage_label: "已接单" };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url.includes("/staff-requests")) return jsonResponse(200, { requests: [] });
        if (init?.method === "POST") return jsonResponse(200, { order: { ...ORDER, accepted_at: accepted.accepted_at, status: "preparing" } });
        return jsonResponse(200, { orders: [accepted] });
      }),
    );
    render(<OrdersBoard />);
    expect(await screen.findByText("已接单", { selector: "span" })).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "制作中" });
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(screen.queryByText("已接单", { selector: "span" })).toBeNull());
    expect(screen.getByText("制作中", { selector: "span" })).toBeTruthy();
  });

  it("没接单的单显示「接单」，不显示推进按钮", async () => {
    vi.stubGlobal("fetch", boardFetch());
    render(<OrdersBoard />);
    expect(await screen.findByRole("button", { name: "接单" })).toBeTruthy();
    // 「制作中」只剩筛选栏那一个按钮（订单卡上没有推进按钮）
    expect(screen.getAllByRole("button", { name: "制作中" })).toHaveLength(1);
  });

  it("筛选 / 搜索 / 翻页带对参数", async () => {
    const fetchMock = boardFetch();
    vi.stubGlobal("fetch", fetchMock);
    render(<OrdersBoard />);
    await screen.findByRole("button", { name: "接单" });

    fireEvent.click(screen.getByRole("button", { name: "待确认" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/orders?status=pending_staff&page=1&pageSize=20")).toBe(true),
    );
    expect(await screen.findByText("第 1 / 3 页（共 45 单）")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((call) => call[0] === "/api/admin/orders?status=pending_staff&page=2&pageSize=20")).toBe(true),
    );

    fireEvent.change(screen.getByLabelText("搜索桌号或单号"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (call) => call[0] === "/api/admin/orders?status=pending_staff&q=654321&page=1&pageSize=20",
        ),
      ).toBe(true),
    );
  });
});

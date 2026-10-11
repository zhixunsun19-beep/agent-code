import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KitchenBoard } from "../src/components/KitchenBoard";
import { ADMIN_TOKEN_KEY, KITCHEN_BOARD_POLL_MS, kitchenOptionLabel } from "../src/lib/orders";

type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function boardFetch(items: unknown) {
  return vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(200, { items })));
}

const QUEUED_ROW = {
  order_item_id: "11111111-1111-4111-8111-111111111111",
  order_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeee123456",
  order_id_tail: "123456",
  table_label: "3",
  name: "拍黄瓜",
  quantity: 1,
  kitchen_status: "queued" as const,
  kitchen_label: "待做",
  submitted_at: "2026-10-11T10:00:00.000Z",
  kitchen_updated_at: null,
};

const COOKING_ROW = {
  order_item_id: "22222222-2222-4222-8222-222222222222",
  order_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeee654321",
  order_id_tail: "654321",
  table_label: "3",
  name: "水煮鱼",
  quantity: 1,
  variant_name: "标准份",
  spice_label: "微辣",
  addons: [{ id: "addon-1", name: "加豆腐", price_cents: 500 }],
  kitchen_status: "cooking" as const,
  kitchen_label: "在做",
  submitted_at: "2026-10-11T10:00:00.000Z",
  kitchen_updated_at: "2026-10-11T10:01:00.000Z",
};

const DONE_ROW = {
  order_item_id: "33333333-3333-4333-8333-333333333333",
  order_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeee999999",
  order_id_tail: "999999",
  table_label: null,
  name: "米饭",
  quantity: 2,
  note: "少硬",
  kitchen_status: "done" as const,
  kitchen_label: "已出餐",
  submitted_at: "2026-10-11T09:00:00.000Z",
  kitchen_updated_at: "2026-10-11T09:05:00.000Z",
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

describe("kitchenOptionLabel", () => {
  it("规格 / 辣度 / 加料按顺序拼；没有选项返回 null", () => {
    expect(kitchenOptionLabel(COOKING_ROW)).toBe("标准份 · 微辣 · 加豆腐");
    expect(kitchenOptionLabel(QUEUED_ROW)).toBeNull();
  });
});

describe("KitchenBoard", () => {
  it("无 token：看见输入框，不发起请求", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    render(<KitchenBoard />);

    expect(screen.getByLabelText("管理员口令")).toBeDefined();
    expect(screen.getByText("保存并查看")).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("保存 token 后请求 /api/admin/kitchen，三栏各归其位", async () => {
    const fetchSpy = boardFetch([QUEUED_ROW, COOKING_ROW, DONE_ROW]);
    vi.stubGlobal("fetch", fetchSpy);

    render(<KitchenBoard />);

    fireEvent.change(screen.getByLabelText("管理员口令"), { target: { value: "kitchen-token" } });
    fireEvent.click(screen.getByText("保存并查看"));

    await waitFor(() => {
      expect(screen.getByText("拍黄瓜 × 1")).toBeDefined();
    });

    const call = fetchSpy.mock.calls[0];
    expect(call?.[0]).toBe("/api/admin/kitchen");
    expect(call?.[1]).toMatchObject({ headers: { Authorization: "Bearer kitchen-token" } });
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_KEY)).toBe("kitchen-token");

    // 三栏标题都在
    expect(screen.getByRole("heading", { name: /待做/ })).toBeDefined();
    expect(screen.getByRole("heading", { name: /在做/ })).toBeDefined();
    expect(screen.getByRole("heading", { name: /已出餐/ })).toBeDefined();

    // 三道菜分别落在三栏；桌号 / 末 6 位 / 规格辣度加料 / 备注都渲染出来了
    expect(screen.getByText("水煮鱼 × 1")).toBeDefined();
    expect(screen.getByText("米饭 × 2")).toBeDefined();
    expect(screen.getByText("#123456")).toBeDefined();
    expect(screen.getByText("#654321")).toBeDefined();
    expect(screen.getByText("#999999")).toBeDefined();
    expect(screen.getByText("标准份 · 微辣 · 加豆腐")).toBeDefined();
    expect(screen.getByText("备注：少硬")).toBeDefined();
    expect(screen.getByText("未绑桌")).toBeDefined();

    // 待做只有「开始做」；在做只有「已出餐」；已出餐那栏没有按钮
    expect(screen.getAllByRole("button", { name: "开始做" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "已出餐" })).toHaveLength(1);
  });

  it("点「开始做」POST 到 items/:id/status 并就地更新卡片", async () => {
    const fetchSpy = vi.fn().mockImplementation((_url: string, init?: { method?: string }) => {
      if (init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(200, {
            item: { ...QUEUED_ROW, kitchen_status: "cooking", kitchen_label: "在做" },
            order_status: "preparing",
          }),
        );
      }
      return Promise.resolve(jsonResponse(200, { items: [QUEUED_ROW, COOKING_ROW] }));
    });
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "advance-token");

    render(<KitchenBoard />);

    await waitFor(() => {
      expect(screen.getByText("拍黄瓜 × 1")).toBeDefined();
    });
    expect(screen.getAllByRole("button", { name: "开始做" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "开始做" }));

    // 归零断言必须用 queryAllByRole —— getAllByRole 匹配到 0 个会直接抛错
    await waitFor(() => {
      expect(screen.queryAllByRole("button", { name: "开始做" })).toHaveLength(0);
    });

    const post = fetchSpy.mock.calls.find(
      (call) => (call[1] as { method?: string } | undefined)?.method === "POST",
    );
    expect(post?.[0]).toBe(`/api/admin/kitchen/items/${QUEUED_ROW.order_item_id}/status`);
    expect(post?.[1]).toMatchObject({
      method: "POST",
      headers: { Authorization: "Bearer advance-token", "content-type": "application/json" },
      body: JSON.stringify({ status: "cooking" }),
    });

    // 更新后就地变成「在做」，可以继续点「已出餐」
    expect(screen.getAllByRole("button", { name: "已出餐" })).toHaveLength(2);
  });

  it("推进被 409 拦下：提示已被别人改过", async () => {
    const fetchSpy = vi.fn().mockImplementation((_url: string, init?: { method?: string }) => {
      if (init?.method === "POST") {
        return Promise.resolve(jsonResponse(409, { error: "invalid_transition" }));
      }
      return Promise.resolve(jsonResponse(200, { items: [QUEUED_ROW] }));
    });
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "conflict-token");

    render(<KitchenBoard />);

    await waitFor(() => {
      expect(screen.getByText("拍黄瓜 × 1")).toBeDefined();
    });

    fireEvent.click(screen.getByRole("button", { name: "开始做" }));

    await waitFor(() => {
      expect(screen.getByText(/刚被别人改过/)).toBeDefined();
    });
  });

  it("mock 401：提示重新输入并清掉口令", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(401, { error: "unauthorized" }));
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "bad-token");

    render(<KitchenBoard />);

    await waitFor(() => {
      expect(screen.getByText(/口令错误或已失效/)).toBeDefined();
    });
    expect(screen.getByLabelText("管理员口令")).toBeDefined();
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_KEY)).toBeNull();
  });

  it("空看板显示暂无", async () => {
    const fetchSpy = boardFetch([]);
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "empty-token");

    render(<KitchenBoard />);

    await waitFor(() => {
      expect(screen.getByText("暂无已提交给厨房的菜")).toBeDefined();
    });
  });

  it("挂载后立即请求一次；每 5 秒再请求；卸载后不再请求", async () => {
    vi.useFakeTimers();
    const fetchSpy = boardFetch([QUEUED_ROW]);
    vi.stubGlobal("fetch", fetchSpy);
    window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "poll-token");

    const { unmount } = render(<KitchenBoard />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(KITCHEN_BOARD_POLL_MS);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(KITCHEN_BOARD_POLL_MS * 2);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

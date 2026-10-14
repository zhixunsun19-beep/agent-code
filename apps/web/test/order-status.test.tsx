import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrderStatusView } from "../src/components/OrderStatusView";

const CODE = "AC-T00003";
const ORDER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeee123456";

function order(stage: string, stageLabel: string) {
  return {
    id: ORDER_ID,
    status: stage === "pending_staff" ? "submitted" : stage,
    stage,
    stage_label: stageLabel,
    party_size: 2,
    items: [{ item_id: "i1", name: "拍黄瓜", quantity: 1, unit_price_cents: 1600, subtotal_cents: 1600 }],
    total_cents: 1600,
    accepted_at: null,
    cancelled_by: null,
    staff_cancel_reason: null,
  };
}

function respond(status: number, payload: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.setItem(`agent-code:session:${CODE}`, `s-${Math.random().toString(36).slice(2)}`);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("OrderStatusView（C24c）", () => {
  it("待店员确认 → 下次刷新显示已接单 → 到已上菜后不再请求", async () => {
    const queue = [
      order("pending_staff", "待店员确认"),
      order("accepted", "已接单"),
      order("served", "已上菜"),
    ];
    const fetchMock = vi.fn().mockImplementation(() => respond(200, { order: queue.shift() ?? order("served", "已上菜") }));
    vi.stubGlobal("fetch", fetchMock);

    render(<OrderStatusView codeId={CODE} orderId={ORDER_ID} pollMs={5000} />);
    await flush();
    expect(screen.getByTestId("stage-label").textContent).toBe("待店员确认");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByTestId("stage-label").textContent).toBe("已接单");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByTestId("stage-label").textContent).toBe("已上菜");
    const calls = fetchMock.mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/orders/${ORDER_ID}`);
  });

  it("已上菜：每道菜显示「已出餐」，并显示「菜已上齐」", async () => {
    const served = {
      ...order("served", "已上菜"),
      items: [
        { item_id: "i1", name: "口水鸡", quantity: 1, unit_price_cents: 3800, subtotal_cents: 3800, kitchen_label: "已出餐" },
        { item_id: "i2", name: "番茄炒蛋", quantity: 1, unit_price_cents: 2200, subtotal_cents: 2200, kitchen_label: "已出餐" },
      ],
      progress_text: "菜已上齐",
    };
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => respond(200, { order: served })));
    render(<OrderStatusView codeId={CODE} orderId={ORDER_ID} pollMs={5000} />);
    await flush();
    expect(screen.getByTestId("progress-text").textContent).toBe("菜已上齐");
    expect(screen.getAllByText("已出餐")).toHaveLength(2);
  });

  it("接口 404 → 看不到这单", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => respond(404, { error: "order_not_found" })));
    render(<OrderStatusView codeId={CODE} orderId={ORDER_ID} />);
    await flush();
    expect(screen.getByText("看不到这单（可能不是这桌的订单）")).toBeTruthy();
  });

  it("本地没有会话（相当于别的桌）→ 不请求，直接看不到", async () => {
    window.localStorage.clear();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<OrderStatusView codeId={CODE} orderId={ORDER_ID} />);
    await flush();
    expect(screen.getByText("看不到这单（可能不是这桌的订单）")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("店员取消：显示原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        respond(200, {
          order: { ...order("cancelled", "店里取消了这单"), cancelled_by: "staff", staff_cancel_reason: "食材用完" },
        }),
      ),
    );
    render(<OrderStatusView codeId={CODE} orderId={ORDER_ID} />);
    await flush();
    expect(screen.getByTestId("stage-label").textContent).toBe("店里取消了这单");
    expect(screen.getByText("原因：食材用完")).toBeTruthy();
  });

  it("C24e-3 备注 / 菜名里的脚本只当纯文字渲染，页面上没有 <script> / <img>", async () => {
    const hostile = {
      ...order("pending_staff", "待店员确认"),
      items: [
        {
          item_id: "i1",
          name: "<img src=x onerror=alert(1)>",
          quantity: 1,
          unit_price_cents: 1600,
          subtotal_cents: 1600,
          note: "<script>alert(1)</script>",
        },
      ],
    };
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => respond(200, { order: hostile })));
    const { container } = render(<OrderStatusView codeId={CODE} orderId={ORDER_ID} />);
    await flush();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("备注：<script>alert(1)</script>");
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeErrorView } from "../src/components/CodeErrorView";
import { LandingView, type ResolvedCode } from "../src/components/LandingView";

const SESSION_KEY = "agent-code:session:AC-T00003";

const baseCode: ResolvedCode = {
  code: "AC-T00003",
  agent: { id: "agent-3", name: "川味小馆 · 3 号桌助手" },
  restaurant: {
    id: "restaurant-1",
    name: "川味小馆",
    address: "上海市徐汇区示例路 88 号",
    openingHours: { "mon-sun": "11:00-22:00" },
    isOpen: true,
  },
  table: { id: "table-3", label: "3" },
};

/** 普通对象当假响应，不依赖全局 Response */
type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function typeAndSend(text: string) {
  fireEvent.change(screen.getByLabelText("聊天输入"), { target: { value: text } });
  fireEvent.click(screen.getByText("发送"));
}

const SAMPLE_DRAFT = {
  id: "order-1",
  status: "draft" as const,
  party_size: 3,
  items: [
    {
      item_id: "item-1",
      name: "米饭",
      quantity: 1,
      unit_price_cents: 300,
      subtotal_cents: 300,
    },
  ],
  total_cents: 300,
  bill_text: "米饭 1 份 3 元\n合计：3 元",
};

function stubFetch(
  impl: (url: string, init?: RequestInit) => FakeResponse | Promise<FakeResponse>,
) {
  const spy = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (typeof url === "string" && url.includes("/draft-order") && (!init || !init.method || init.method === "GET")) {
      return Promise.resolve(jsonResponse(200, { draft_order: null }));
    }

    return impl(url, init);
  });

  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("LandingView", () => {
  it("正常数据：显示餐厅名、桌号、营业状态和四个快捷按钮", () => {
    render(<LandingView code={baseCode} />);

    expect(screen.getByText("川味小馆")).toBeDefined();
    expect(screen.getByText("3 号桌")).toBeDefined();
    expect(screen.getByText("营业中")).toBeDefined();

    for (const label of ["看菜单", "帮我推荐", "我有忌口", "我的订单"]) {
      expect(screen.getByText(label)).toBeDefined();
    }
  });

  it("isOpen 为 false 时显示休息中", () => {
    render(
      <LandingView code={{ ...baseCode, restaurant: { ...baseCode.restaurant, isOpen: false } }} />,
    );

    expect(screen.getByText("休息中")).toBeDefined();
    expect(screen.queryByText("营业中")).toBeNull();
  });

  it("没绑桌时不出现「号桌」，欢迎语用餐厅名", () => {
    render(<LandingView code={{ ...baseCode, table: null }} />);

    expect(screen.queryByText(/号桌/)).toBeNull();
    expect(screen.getByText("你好，我是川味小馆的点餐助手")).toBeDefined();
  });

  it("点快捷按钮只提示「即将上线」，不发任何请求", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    render(<LandingView code={baseCode} />);

    for (const label of ["看菜单", "帮我推荐", "我有忌口", "我的订单"]) {
      fireEvent.click(screen.getByText(label));
      expect(screen.getByText("即将上线")).toBeDefined();
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("ChatPanel", () => {
  it("发送：带上本地会话 id，先显示自己的话，再显示回答", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const fetchSpy = stubFetch(() => jsonResponse(200, { reply: "我们晚上 10 点关门" }));

    render(<LandingView code={baseCode} />);

    typeAndSend("你们几点关门");

    expect(await screen.findByText("我们晚上 10 点关门")).toBeDefined();
    expect(screen.getByText("你们几点关门")).toBeDefined();

    const messageCall = fetchSpy.mock.calls.find((call) => call[0] === "/api/sessions/sess-1/messages");
    expect(messageCall?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ content: "你们几点关门" }),
    });
  });

  it("发送中显示「正在输入…」且按钮禁用，回答到了就消失", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    let release: ((value: FakeResponse) => void) | undefined;

    stubFetch(
      () =>
        new Promise<FakeResponse>((resolve) => {
          release = resolve;
        }),
    );

    render(<LandingView code={baseCode} />);

    typeAndSend("你好");

    expect(await screen.findByText("正在输入…")).toBeDefined();
    expect(screen.getByText("发送")).toHaveProperty("disabled", true);

    release?.(jsonResponse(200, { reply: "好的" }));

    expect(await screen.findByText("好的")).toBeDefined();

    await waitFor(() => {
      expect(screen.queryByText("正在输入…")).toBeNull();
    });
  });

  it("后端 503 → 显示开小差提示", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch(() =>
      jsonResponse(503, { error: "model_unavailable", reply: "助手暂时开小差了，请稍后再试" }),
    );

    render(<LandingView code={baseCode} />);
    typeAndSend("你好");

    expect(await screen.findByText("助手暂时开小差了，请稍后再试")).toBeDefined();
  });

  it("网络错误 → 也显示开小差提示，不白屏", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch(() => Promise.reject(new Error("network down")));

    render(<LandingView code={baseCode} />);
    typeAndSend("你好");

    expect(await screen.findByText("助手暂时开小差了，请稍后再试")).toBeDefined();
  });

  it("后端 410 → 显示二维码已停用", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch(() => jsonResponse(410, { error: "code_disabled" }));

    render(<LandingView code={baseCode} />);
    typeAndSend("你好");

    expect(await screen.findByText("这个二维码已停用，请联系服务员")).toBeDefined();
  });

  it("输入为空或只有空格：按钮禁用，点了也不发请求", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    render(<LandingView code={baseCode} />);

    expect(screen.getByText("发送")).toHaveProperty("disabled", true);

    fireEvent.change(screen.getByLabelText("聊天输入"), { target: { value: "   " } });

    expect(screen.getByText("发送")).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByText("发送"));

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("本地没有会话：先建会话再用新会话发消息", async () => {
    const fetchSpy = stubFetch((url: string) => {
      if (url === "/api/sessions") {
        return jsonResponse(201, { sessionId: "sess-new" });
      }

      return jsonResponse(200, { reply: "好的" });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("你好");

    expect(await screen.findByText("好的")).toBeDefined();

    expect(window.localStorage.getItem(SESSION_KEY)).toBe("sess-new");
    expect(fetchSpy.mock.calls.map((call) => call[0])).toEqual([
      "/api/sessions",
      "/api/sessions/sess-new/messages",
    ]);
  });

  it("本地会话过期（404）：清掉重来，只重试一次", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-old");

    const urls: string[] = [];

    stubFetch((url: string) => {
      urls.push(url);

      if (url === "/api/sessions/sess-old/messages") {
        return jsonResponse(404, { error: "session_not_found" });
      }

      if (url === "/api/sessions") {
        return jsonResponse(201, { sessionId: "sess-new" });
      }

      return jsonResponse(200, { reply: "好的" });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("你好");

    expect(await screen.findByText("好的")).toBeDefined();

    expect(window.localStorage.getItem(SESSION_KEY)).toBe("sess-new");
    expect(urls.filter((url) => url === "/api/sessions/sess-old/messages")).toHaveLength(1);
    expect(urls).toEqual([
      "/api/sessions/sess-old/messages",
      "/api/sessions",
      "/api/sessions/sess-new/messages",
    ]);
  });

  it("回答带草稿时显示确认下单；点确认只发空对象，成功后按钮消失", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const fetchSpy = stubFetch((url: string, init?: RequestInit) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        expect(init?.method).toBe("POST");
        expect(init?.body).toBe("{}");
        expect(String(init?.body)).not.toContain("total");
        expect(String(init?.body)).not.toContain("price");
        return jsonResponse(200, {
          order: { ...SAMPLE_DRAFT, status: "confirmed", bill_text: SAMPLE_DRAFT.bill_text },
        });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("请点确认下单")).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
    expect(screen.getByText((content) => content.includes("合计") && content.includes("3 元"))).toBeDefined();

    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText(/下单成功/)).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();

    const confirmCall = fetchSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].endsWith("/confirm"),
    );
    expect(confirmCall?.[0]).toBe("/api/sessions/sess-1/orders/order-1/confirm");
    expect(confirmCall?.[1]).toMatchObject({
      method: "POST",
      body: "{}",
    });
  });

  it("确认 409 price_changed 显示请联系服务员，草稿卡片仍在", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, { error: "price_changed", item_ids: ["item-1"] });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("有菜品价格变了，请联系服务员")).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
  });

  it("确认 409 item_unavailable 显示已下架，草稿卡片仍在", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, { error: "item_unavailable", item_ids: ["item-1"] });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("有菜品已经下架了，请联系服务员")).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
  });

  it("确认 409 restaurant_closed 显示休息中，草稿卡片仍在", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, { error: "restaurant_closed" });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("餐厅现在休息中，暂时不能下单")).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
  });
});

describe("CodeErrorView", () => {
  it("invalid 显示「这个二维码无效，请联系服务员」", () => {
    render(<CodeErrorView kind="invalid" />);

    expect(screen.getByText("这个二维码无效，请联系服务员")).toBeDefined();
  });

  it("disabled 显示「这个二维码已停用，请联系服务员」", () => {
    render(<CodeErrorView kind="disabled" />);

    expect(screen.getByText("这个二维码已停用，请联系服务员")).toBeDefined();
  });
});

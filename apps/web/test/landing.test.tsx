import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KITCHEN_PROGRESS_POLL_MS } from "../src/components/ChatPanel";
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

  it("看菜单：打开面板且只显示接口返回的在售菜", async () => {
    const fetchSpy = stubFetch((url) => {
      if (typeof url === "string" && url.includes("/menu")) {
        return jsonResponse(200, {
          restaurant: { id: "restaurant-1", name: "川味小馆" },
          currency: "CNY",
          categories: [
            {
              id: "cat-1",
              name: "凉菜",
              items: [
                {
                  id: "item-1",
                  name: "拍黄瓜",
                  description: "清爽",
                  priceCents: 1600,
                  spicyLevel: 0,
                  tags: [],
                },
              ],
            },
          ],
        });
      }
      return jsonResponse(200, { reply: "ok" });
    });

    render(<LandingView code={baseCode} />);
    fireEvent.click(screen.getByText("看菜单"));

    expect(await screen.findByText("想点哪个直接跟助手说")).toBeDefined();
    expect(screen.getByText("拍黄瓜")).toBeDefined();
    expect(screen.getByText(/16 元/)).toBeDefined();
    expect(screen.getByText(/不辣/)).toBeDefined();
    expect(screen.queryByText("即将上线")).toBeNull();

    const menuCall = fetchSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/menu"),
    );
    expect(menuCall?.[0]).toBe("/api/codes/AC-T00003/menu");

    fireEvent.click(screen.getByText("关闭"));
    expect(screen.queryByText("想点哪个直接跟助手说")).toBeNull();
  });

  it("帮我推荐：往对话发送预设话", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    const fetchSpy = stubFetch(() => jsonResponse(200, { reply: "推荐拍黄瓜" }));

    render(<LandingView code={baseCode} />);
    fireEvent.click(screen.getByText("帮我推荐"));

    expect(await screen.findByText("帮我推荐几道菜")).toBeDefined();
    expect(await screen.findByText("推荐拍黄瓜")).toBeDefined();

    const messageCall = fetchSpy.mock.calls.find((call) => call[0] === "/api/sessions/sess-1/messages");
    expect(messageCall?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ content: "帮我推荐几道菜" }),
    });
  });

  it("我有忌口：填入「我不吃」且不自动发送", () => {
    const fetchSpy = stubFetch(() => jsonResponse(200, { reply: "ok" }));

    render(<LandingView code={baseCode} />);
    fireEvent.click(screen.getByText("我有忌口"));

    const input = screen.getByLabelText("聊天输入") as HTMLInputElement;
    expect(input.value).toBe("我不吃");
    expect(fetchSpy.mock.calls.some((call) => call[0] === "/api/sessions/sess-1/messages")).toBe(false);
    expect(screen.queryByText("我不吃")).toBeNull(); // 未作为气泡发出
  });

  it("我的订单：无订单时提示你还没有下单", async () => {
    render(<LandingView code={baseCode} />);
    fireEvent.click(screen.getByText("我的订单"));
    expect(await screen.findByText("你还没有下单")).toBeDefined();
  });

  it("点呼叫服务员：成功提示；已有 open 时提示已叫过", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-staff");
    let callCount = 0;
    const fetchSpy = stubFetch((url, init) => {
      if (typeof url === "string" && url.includes("/staff-requests") && init?.method === "POST") {
        callCount += 1;
        if (callCount === 1) {
          return jsonResponse(201, {
            request: {
              id: "sr-1",
              already_open: false,
              message: "已呼叫服务员，请稍候",
            },
          });
        }
        return jsonResponse(200, {
          request: {
            id: "sr-1",
            already_open: true,
            message: "已叫过，服务员正在来",
          },
        });
      }
      return jsonResponse(200, { reply: "ok" });
    });

    render(<LandingView code={baseCode} />);

    fireEvent.click(screen.getByText("呼叫服务员"));
    expect(await screen.findByText("已呼叫服务员，请稍候")).toBeDefined();

    const staffCall = fetchSpy.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("/staff-requests"),
    );
    expect(staffCall?.[0]).toBe("/api/sessions/sess-staff/staff-requests");
    expect(staffCall?.[1]).toMatchObject({ method: "POST" });

    fireEvent.click(screen.getByText("呼叫服务员"));
    expect(await screen.findByText("已叫过，服务员正在来")).toBeDefined();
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

    expect((await screen.findAllByText("已确认（还可改）")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("提交给厨房")).toBeDefined();
    // 按钮下有一句说明这个按钮做什么
    expect(screen.getByTestId("submit-caption").textContent).toBe("点了厨房才开始做；提交前还能改，提交后就不能改了");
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

  it("确认 409 price_changed 显示菜品有变动，草稿卡片仍在", async () => {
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

    expect(await screen.findByText("菜品有变动，请让助手帮你更新一下订单再确认")).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
  });

  it("确认 409 price_changed（费率变了，item_ids 为空）→ 重新拉草稿显示新小计/服务费/税/合计，按钮不锁，可再次确认", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    const repriced = {
      ...SAMPLE_DRAFT,
      items_subtotal_cents: 300,
      service_fee_cents: 30,
      tax_cents: 20,
      total_cents: 350,
    };
    let confirmCalls = 0;

    vi.stubGlobal("fetch", vi.fn().mockImplementation(async (url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        confirmCalls += 1;
        if (confirmCalls === 1) {
          return jsonResponse(409, { error: "price_changed", item_ids: [] });
        }
        return jsonResponse(200, { order: { ...repriced, status: "confirmed" } });
      }
      if (typeof url === "string" && url.endsWith("/draft-order")) {
        // 页面刚打开时没有草稿；确认被 409 退回后再拉，拿到按新费率重算的草稿
        return jsonResponse(200, { draft_order: confirmCalls > 0 ? repriced : null, submitted_orders: [] });
      }
      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    }));

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText(/店里刚调整了服务费或税率/)).toBeDefined();
    expect(screen.queryByText("菜品有变动，请让助手帮你更新一下订单再确认")).toBeNull();
    expect(screen.getByText(/^菜品小计：3(\.00)? 元$/)).toBeDefined();
    expect(screen.getByText(/^服务费：0\.30? 元$/)).toBeDefined();
    expect(screen.getByText(/^税：0\.20? 元$/)).toBeDefined();
    expect(screen.getAllByText((content) => content.includes("合计") && content.includes("3.5")).length).toBeGreaterThan(0);

    const button = screen.getByText("确认下单").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findAllByText("已确认（还可改）")).length).toBeGreaterThanOrEqual(1);
    expect(confirmCalls).toBe(2);
  });

  it("确认 409 item_unavailable 显示菜品有变动，草稿卡片仍在", async () => {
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

    expect(await screen.findByText("菜品有变动，请让助手帮你更新一下订单再确认")).toBeDefined();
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


  it("草稿卡片分列显示菜名、份数、单价、小计和合计", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const multiDraft = {
      id: "order-2",
      status: "draft" as const,
      party_size: 2,
      items: [
        {
          item_id: "item-cuke",
          name: "拍黄瓜",
          quantity: 1,
          unit_price_cents: 1600,
          subtotal_cents: 1600,
        },
        {
          item_id: "item-rice",
          name: "米饭",
          quantity: 2,
          unit_price_cents: 300,
          subtotal_cents: 600,
        },
      ],
      total_cents: 2200,
      bill_text: "BILL-TEXT-MARKER",
    };

    stubFetch(() => jsonResponse(200, { reply: "请点确认下单", draft_order: multiDraft }));

    render(<LandingView code={baseCode} />);
    typeAndSend("就这些");

    expect(await screen.findByText("确认下单")).toBeDefined();
    expect(screen.getByText("菜名")).toBeDefined();
    expect(screen.getByText("份数")).toBeDefined();
    expect(screen.getByText("单价")).toBeDefined();
    expect(screen.getByText("小计")).toBeDefined();

    const rows = screen.getAllByRole("row");
    const cuke = rows.find((row) => row.textContent?.includes("拍黄瓜"));
    const rice = rows.find((row) => row.textContent?.includes("米饭"));
    expect(cuke?.textContent).toContain("16 元");
    expect((cuke?.textContent?.match(/16 元/g) || []).length).toBe(2);
    expect(rice?.textContent).toContain("3 元");
    expect(rice?.textContent).toContain("6 元");
    expect(screen.getByText("合计：22 元")).toBeDefined();
    expect(screen.queryByText("BILL-TEXT-MARKER")).toBeNull();
  });

  it("C23a：草稿卡显示「标准份 · 微辣 · 加豆腐」；同一道菜两行不报 key 警告", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const optionDraft = {
      id: "order-c23a",
      status: "draft" as const,
      party_size: 2,
      items: [
        {
          item_id: "item-fish",
          line_key: "item-fish|v:v-std|s:1|a:a-tofu",
          name: "水煮鱼",
          quantity: 1,
          unit_price_cents: 9300,
          subtotal_cents: 9300,
          variant_id: "v-std",
          variant_name: "标准份",
          spice_level: 1,
          spice_label: "微辣",
          addons: [{ id: "a-tofu", name: "加豆腐", price_cents: 500 }],
        },
        {
          item_id: "item-fish",
          line_key: "item-fish|v:v-std|s:2|a:",
          name: "水煮鱼",
          quantity: 1,
          unit_price_cents: 8800,
          subtotal_cents: 8800,
          variant_id: "v-std",
          variant_name: "标准份",
          spice_level: 2,
          spice_label: "中辣",
        },
      ],
      total_cents: 18100,
      bill_text: "BILL-TEXT-MARKER",
    };

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    stubFetch(() => jsonResponse(200, { reply: "请点确认下单", draft_order: optionDraft }));

    render(<LandingView code={baseCode} />);
    typeAndSend("两个人，水煮鱼微辣加豆腐，再要一份中辣的");

    expect(await screen.findByText("确认下单")).toBeDefined();
    expect(screen.getByText("标准份 · 微辣 · 加豆腐")).toBeDefined();
    expect(screen.getByText("标准份 · 中辣")).toBeDefined();

    // 同一道菜两行都在（key 用 line_key，不是 item_id）
    const fishRows = screen
      .getAllByRole("row")
      .filter((row) => row.textContent?.includes("水煮鱼"));
    expect(fishRows).toHaveLength(2);

    const keyWarnings = errorSpy.mock.calls.filter((call) =>
      call.some((arg) => typeof arg === "string" && arg.includes("same key")),
    );
    expect(keyWarnings).toHaveLength(0);

    errorSpy.mockRestore();
  });

  it("C23b：菜单里售罄菜变灰标「今日售罄」，份数不多时提示「今日仅剩 N 份」", async () => {
    stubFetch((url) => {
      if (typeof url === "string" && url.includes("/menu")) {
        return jsonResponse(200, {
          restaurant: { id: "restaurant-1", name: "川味小馆" },
          currency: "CNY",
          categories: [
            {
              id: "cat-1",
              name: "热菜",
              items: [
                {
                  id: "item-fish",
                  name: "水煮鱼",
                  description: "辣",
                  priceCents: 8800,
                  spicyLevel: 3,
                  tags: [],
                  variants: [],
                  addons: [],
                  spiceChoices: [],
                  soldOut: true,
                  remainingToday: null,
                },
                {
                  id: "item-tofu",
                  name: "麻婆豆腐",
                  description: "嫩",
                  priceCents: 2800,
                  spicyLevel: 2,
                  tags: [],
                  variants: [],
                  addons: [],
                  spiceChoices: [],
                  soldOut: false,
                  remainingToday: 2,
                },
              ],
            },
          ],
        });
      }
      return jsonResponse(200, { reply: "ok" });
    });

    render(<LandingView code={baseCode} />);
    fireEvent.click(screen.getByText("看菜单"));

    expect(await screen.findByText("今日售罄")).toBeDefined();
    expect(screen.getByText("今日仅剩 2 份")).toBeDefined();
  });

  it("C23b：确认 409 sold_out 时，气泡说清哪道菜卖完了、能换成什么", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, {
          error: "sold_out",
          items: [{ item_id: "item-fish", name: "水煮鱼", remaining: 0 }],
          alternatives: [{ item_id: "item-chicken", name: "辣子鸡", price_cents: 5800 }],
        });
      }
      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText(/有菜刚卖完了：水煮鱼/)).toBeDefined();
    expect(screen.getByText(/可以跟助手说换成 辣子鸡/)).toBeDefined();
  });

  it("确认 409 后按钮变灰不能再点", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const fetchSpy = stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, { error: "price_changed", item_ids: ["item-1"] });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("菜品有变动，请让助手帮你更新一下订单再确认")).toBeDefined();
    const button = screen.getByText("确认下单");
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    const confirmCalls = fetchSpy.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].endsWith("/confirm"),
    );
    expect(confirmCalls).toHaveLength(1);
  });

  it("确认 410 后按钮变灰不能再点", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const fetchSpy = stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(410, { error: "code_disabled" });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("这个二维码已停用，请联系服务员")).toBeDefined();
    expect((screen.getByText("确认下单") as HTMLButtonElement).disabled).toBe(true);

    const confirmCalls = fetchSpy.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].endsWith("/confirm"),
    );
    expect(confirmCalls).toHaveLength(1);
  });

  it("确认 409 confirm_pending / order_already_confirmed 提示先提交或取消", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, { error: "confirm_pending" });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("请先点『提交给厨房』或取消当前确认单，再另开新单")).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
    expect((screen.getByText("确认下单") as HTMLButtonElement).disabled).toBe(true);
  });


describe("ChatPanel", () => {
  it("备注显示：有备注的行显示备注，没备注的行不含备注", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const draft = {
      ...SAMPLE_DRAFT,
      items: [
        {
          item_id: "item-1",
          name: "米饭",
          quantity: 1,
          unit_price_cents: 300,
          subtotal_cents: 300,
        },
        {
          item_id: "item-2",
          name: "清炒时蔬",
          quantity: 1,
          unit_price_cents: 2000,
          subtotal_cents: 2000,
          note: "不要香菜",
        },
      ],
      total_cents: 2300,
      bill_text: "x",
    };

    stubFetch(() => jsonResponse(200, { reply: "请核对", draft_order: draft }));

    render(<LandingView code={baseCode} />);
    typeAndSend("下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    const rows = screen.getAllByRole("row");
    const rice = rows.find((row) => row.textContent?.includes("米饭"));
    const veg = rows.find((row) => row.textContent?.includes("清炒时蔬"));
    expect(veg?.textContent).toContain("备注：不要香菜");
    expect(rice?.textContent).not.toContain("备注");
  });

  it("已取消：显示已取消，确认按钮消失", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch(() =>
      jsonResponse(200, {
        reply: "好的，这份草稿不要了",
        draft_order: { ...SAMPLE_DRAFT, status: "cancelled" },
      }),
    );

    render(<LandingView code={baseCode} />);
    typeAndSend("不要了");

    expect(await screen.findByText("已取消")).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();
  });

  it("改单后按钮恢复可点", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    let confirmCount = 0;

    const updatedDraft = {
      ...SAMPLE_DRAFT,
      items: [
        {
          item_id: "item-1",
          name: "米饭",
          quantity: 1,
          unit_price_cents: 400,
          subtotal_cents: 400,
        },
      ],
      total_cents: 400,
      bill_text: "米饭 1 份 4 元\n合计：4 元",
    };

    let round = 0;
    const fetchSpy = stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        confirmCount += 1;
        if (confirmCount === 1) {
          return jsonResponse(409, { error: "price_changed", item_ids: ["item-1"] });
        }
        return jsonResponse(200, {
          order: { ...updatedDraft, status: "confirmed", bill_text: updatedDraft.bill_text },
        });
      }

      round += 1;
      if (round === 1) {
        return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
      }
      return jsonResponse(200, { reply: "已改好", draft_order: updatedDraft });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("菜品有变动，请让助手帮你更新一下订单再确认")).toBeDefined();
    expect((screen.getByText("确认下单") as HTMLButtonElement).disabled).toBe(true);

    typeAndSend("改一下");
    expect(await screen.findByText("已改好")).toBeDefined();
    await waitFor(() => {
      expect((screen.getByText("确认下单") as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getByText("确认下单"));
    expect((await screen.findAllByText("已确认（还可改）")).length).toBeGreaterThanOrEqual(1);

    const confirmCalls = fetchSpy.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].endsWith("/confirm"),
    );
    expect(confirmCalls).toHaveLength(2);
  });

  it("确认 409 order_cancelled 显示提示且卡片消失", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(409, { error: "order_cancelled" });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");

    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(
      await screen.findByText("这份草稿已经取消了，需要的话请让助手重新下单"),
    ).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();
  });

  it("没变的卡片不挪位置", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    let round = 0;

    stubFetch(() => {
      round += 1;
      if (round === 1) {
        return jsonResponse(200, { reply: "请确认", draft_order: SAMPLE_DRAFT });
      }
      return jsonResponse(200, {
        reply: "这次没改成，请再说一下要改哪道菜、改成几份。",
      });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("下单");
    expect(await screen.findByText("请确认")).toBeDefined();
    expect(await screen.findByText("确认下单")).toBeDefined();

    typeAndSend("拍黄瓜再加一份");
    const fallback = await screen.findByText("这次没改成，请再说一下要改哪道菜、改成几份。");
    const firstReply = screen.getByText("请确认");
    const confirmButton = screen.getByText("确认下单");
    const card = confirmButton.closest("div");

    expect(screen.getByText("合计：3 元")).toBeDefined();
    expect(screen.getAllByText("确认下单")).toHaveLength(1);
    expect(card).not.toBeNull();
    expect(firstReply.compareDocumentPosition(card!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(card!.compareDocumentPosition(fallback)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("变了的卡片跟着新回答走", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    let round = 0;
    const updated = {
      ...SAMPLE_DRAFT,
      items: [
        {
          item_id: "item-1",
          name: "米饭",
          quantity: 2,
          unit_price_cents: 300,
          subtotal_cents: 600,
        },
      ],
      total_cents: 600,
      bill_text: "米饭 2 份 6 元\n合计：6 元",
    };

    stubFetch(() => {
      round += 1;
      if (round === 1) {
        return jsonResponse(200, { reply: "请确认", draft_order: SAMPLE_DRAFT });
      }
      return jsonResponse(200, { reply: "已改好", draft_order: updated });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("下单");
    expect(await screen.findByText("请确认")).toBeDefined();

    typeAndSend("米饭两份");
    const secondReply = await screen.findByText("已改好");
    const confirmButton = screen.getByText("确认下单");
    const card = confirmButton.closest("div");

    expect(screen.getByText("合计：6 元")).toBeDefined();
    expect(card).not.toBeNull();
    expect(secondReply.compareDocumentPosition(card!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("已取消只显示一轮", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    let round = 0;

    stubFetch(() => {
      round += 1;
      if (round === 1) {
        return jsonResponse(200, { reply: "请确认", draft_order: SAMPLE_DRAFT });
      }
      if (round === 2) {
        return jsonResponse(200, {
          reply: "好的，不要了",
          draft_order: { ...SAMPLE_DRAFT, status: "cancelled" },
        });
      }
      return jsonResponse(200, { reply: "您好" });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("下单");
    expect(await screen.findByText("确认下单")).toBeDefined();

    typeAndSend("取消");
    expect(await screen.findByText("已取消")).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();

    typeAndSend("你好");
    expect(await screen.findByText("您好")).toBeDefined();
    expect(screen.queryByText("已取消")).toBeNull();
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

describe("C12c：正式单刷新回显", () => {
  it("刷新拉取 confirmed 正式单：显示已确认与提交按钮、合计正确、无确认按钮", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    const confirmed = {
      ...SAMPLE_DRAFT,
      id: "order-confirmed-abcdef",
      status: "confirmed" as const,
      total_cents: 2200,
      bill_text: "拍黄瓜 1 份 16 元\n米饭 2 份 6 元\n合计：22 元",
      items: [
        {
          item_id: "item-1",
          name: "拍黄瓜",
          quantity: 1,
          unit_price_cents: 1600,
          subtotal_cents: 1600,
        },
        {
          item_id: "item-2",
          name: "米饭",
          quantity: 2,
          unit_price_cents: 300,
          subtotal_cents: 600,
        },
      ],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          return Promise.resolve(jsonResponse(200, { draft_order: confirmed }));
        }

        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );

    render(<LandingView code={baseCode} />);

    expect(await screen.findByText("已确认（还可改）")).toBeDefined();
    expect(screen.getByText("提交给厨房")).toBeDefined();
    expect(screen.getByText((content) => content.includes("合计") && content.includes("22 元"))).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();
  });

  it("确认成功后页面留下已确认卡与提交按钮", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string, init?: RequestInit) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(200, {
          order: { ...SAMPLE_DRAFT, status: "confirmed", bill_text: SAMPLE_DRAFT.bill_text },
        });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");
    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect((await screen.findAllByText("已确认（还可改）")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("提交给厨房")).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();
    expect(
      screen.getAllByText("已确认（还可改）").length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText((content) => content.includes("合计") && content.includes("3 元")).length,
    ).toBeGreaterThanOrEqual(1);
  });
});


describe("C12e：提交给厨房按钮", () => {
  it("confirmed 卡有提交给厨房、无确认下单；提交成功变为已提交", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");

    stubFetch((url: string, init?: RequestInit) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(200, {
          order: { ...SAMPLE_DRAFT, status: "confirmed", bill_text: SAMPLE_DRAFT.bill_text },
        });
      }

      if (typeof url === "string" && url.endsWith("/submit")) {
        expect(init?.method).toBe("POST");
        expect(init?.body).toBe("{}");
        return jsonResponse(200, {
          order: { ...SAMPLE_DRAFT, status: "submitted", bill_text: SAMPLE_DRAFT.bill_text },
        });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");
    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));

    expect(await screen.findByText("已确认（还可改）")).toBeDefined();
    expect(screen.getByText("提交给厨房")).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();

    fireEvent.click(screen.getByText("提交给厨房"));
    expect(
      (await screen.findAllByText(/已提交（订单号末 6 位：rder-1）/)).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("提交给厨房")).toBeNull();
    expect(screen.queryByText("确认下单")).toBeNull();
  });

  it("刷新拉取 submitted：显示已提交文案、无按钮", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-refresh-sub");
    const submitted = {
      ...SAMPLE_DRAFT,
      id: "order-submitted-abcdef",
      status: "submitted" as const,
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          return Promise.resolve(
            jsonResponse(200, { draft_order: null, submitted_orders: [submitted] }),
          );
        }
        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );

    render(<LandingView code={baseCode} />);
    expect(await screen.findByText("已提交订单")).toBeDefined();
    expect(
      await screen.findByText((content) => content.includes("已提交（订单号末 6 位：abcdef）")),
    ).toBeDefined();
    expect(screen.getByText((content) => content.includes("米饭") && content.includes("×"))).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();
    expect(screen.queryByText("提交给厨房")).toBeNull();
  });
});

describe("C12f：已提交列表与多单", () => {
  it("刷新后显示已提交列表（含菜名）+ 当前 draft 卡", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-c12f-refresh");
    const submitted = {
      ...SAMPLE_DRAFT,
      id: "order-submitted-aaaaaa",
      status: "submitted" as const,
      items: [{ ...SAMPLE_DRAFT.items[0], name: "拍黄瓜", quantity: 1 }],
    };
    const draft = {
      ...SAMPLE_DRAFT,
      id: "order-draft-bbbbbb",
      status: "draft" as const,
      items: [{ ...SAMPLE_DRAFT.items[0], name: "米饭", quantity: 2 }],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          return Promise.resolve(
            jsonResponse(200, { draft_order: draft, submitted_orders: [submitted] }),
          );
        }
        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );

    render(<LandingView code={baseCode} />);
    expect(await screen.findByText("已提交订单")).toBeDefined();
    expect(
      screen.getByText((content) => content.includes("已提交（订单号末 6 位：aaaaaa）")),
    ).toBeDefined();
    expect(screen.getByText((content) => content.includes("拍黄瓜") && content.includes("×"))).toBeDefined();
    expect(screen.getByText("确认下单")).toBeDefined();
    expect(screen.getByText("米饭")).toBeDefined();
  });

  it("提交成功后列表 +1，当前卡清空（沉入列表）", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-c12f-sink");

    stubFetch((url: string, init?: RequestInit) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return jsonResponse(200, {
          order: { ...SAMPLE_DRAFT, status: "confirmed", bill_text: SAMPLE_DRAFT.bill_text },
        });
      }

      if (typeof url === "string" && url.endsWith("/submit")) {
        return jsonResponse(200, {
          order: {
            ...SAMPLE_DRAFT,
            id: "order-sink-xyz789",
            status: "submitted",
            bill_text: SAMPLE_DRAFT.bill_text,
          },
        });
      }

      return jsonResponse(200, { reply: "请点确认下单", draft_order: SAMPLE_DRAFT });
    });

    render(<LandingView code={baseCode} />);
    typeAndSend("就这样下单");
    expect(await screen.findByText("确认下单")).toBeDefined();
    fireEvent.click(screen.getByText("确认下单"));
    expect(await screen.findByText("提交给厨房")).toBeDefined();
    fireEvent.click(screen.getByText("提交给厨房"));

    expect(await screen.findByText("已提交订单")).toBeDefined();
    expect(
      (await screen.findAllByText(/已提交（订单号末 6 位：xyz789）/)).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("提交给厨房")).toBeNull();
    expect(screen.queryByText("确认下单")).toBeNull();
    // 菜名明细在列表里
    expect(screen.getByText((content) => content.includes("米饭") && content.includes("×"))).toBeDefined();
  });
});

describe("C23c：已提交订单按道显示后厨进度", () => {
  it("显示总体进度文案 + 每道菜的待做/在做/已出餐", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-c23c-progress");
    const submitted = {
      ...SAMPLE_DRAFT,
      id: "order-c23c-aaaaaa",
      status: "submitted" as const,
      item_count: 2,
      served_count: 1,
      progress_text: "2 道菜已上 1 道",
      items: [
        { ...SAMPLE_DRAFT.items[0], name: "拍黄瓜", quantity: 1, kitchen_label: "已出餐" },
        {
          ...SAMPLE_DRAFT.items[0],
          name: "米饭",
          quantity: 2,
          line_key: "rice",
          kitchen_label: "在做",
        },
      ],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          return Promise.resolve(
            jsonResponse(200, { draft_order: null, submitted_orders: [submitted] }),
          );
        }
        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );

    render(<LandingView code={baseCode} />);

    expect(await screen.findByText("已提交订单")).toBeDefined();
    // 整单进度文案
    expect(screen.getByText((content) => content.includes("2 道菜已上 1 道"))).toBeDefined();
    // 每道菜各自的后厨状态
    expect(screen.getByText("已出餐")).toBeDefined();
    expect(screen.getByText("在做")).toBeDefined();
    // 同一道菜两行也不会撞 key（line_key 生效）
    expect(screen.getByText((content) => content.includes("拍黄瓜") && content.includes("×"))).toBeDefined();
    expect(screen.getByText((content) => content.includes("米饭") && content.includes("×"))).toBeDefined();
  });

  it("店员取消后：轮询时旧的「已确认」卡片收起、「提交给厨房」消失，显示「店里取消了这单」和原因", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(SESSION_KEY, "sess-staff-cancel");
    const confirmed = { ...SAMPLE_DRAFT, id: "order-sc", status: "confirmed" as const };
    const cancelled = {
      ...SAMPLE_DRAFT,
      id: "order-sc",
      status: "cancelled",
      stage: "cancelled",
      stage_label: "店里取消了这单",
      staff_cancel_reason: "食材用完",
    };
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          calls += 1;
          return Promise.resolve(
            jsonResponse(
              200,
              calls === 1
                ? { draft_order: confirmed, submitted_orders: [], cancelled_orders: [] }
                : { draft_order: null, submitted_orders: [], cancelled_orders: [cancelled] },
            ),
          );
        }
        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );
    try {
      render(<LandingView code={baseCode} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText("已确认（还可改）")).toBeDefined();
      expect(screen.getByText("提交给厨房")).toBeDefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(KITCHEN_PROGRESS_POLL_MS);
      });
      expect(screen.queryByText("已确认（还可改）")).toBeNull();
      expect(screen.queryByText("提交给厨房")).toBeNull();
      expect(screen.getByText((content) => content.includes("店里取消了这单"))).toBeDefined();
      expect(screen.getByText("原因：食材用完")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("刷新页面后被取消的单还在，显示「已取消」，不会消失", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-cancel-reload");
    const cancelled = { ...SAMPLE_DRAFT, id: "order-cr", status: "cancelled", stage: "cancelled", stage_label: "已取消" };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(jsonResponse(200, { draft_order: null, submitted_orders: [], cancelled_orders: [cancelled] })),
      ),
    );
    render(<LandingView code={baseCode} />);
    expect(await screen.findByText((content) => content.startsWith("已取消（订单号末 6 位"))).toBeDefined();
    expect(screen.getByTestId("cancelled-orders")).toBeDefined();
  });

  it("已上菜后：旧的「已确认」卡片收起，按钮消失，单子出现在已提交订单里", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(SESSION_KEY, "sess-served");
    const confirmed = { ...SAMPLE_DRAFT, id: "order-sv", status: "confirmed" as const };
    const served = {
      ...SAMPLE_DRAFT,
      id: "order-sv",
      status: "ready",
      stage: "served",
      stage_label: "已上菜",
      progress_text: "菜已上齐",
      items: [{ ...SAMPLE_DRAFT.items[0], kitchen_label: "已出餐" }],
    };
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          calls += 1;
          return Promise.resolve(
            jsonResponse(200, calls === 1 ? { draft_order: confirmed, submitted_orders: [] } : { draft_order: null, submitted_orders: [served] }),
          );
        }
        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );
    try {
      render(<LandingView code={baseCode} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByText("提交给厨房")).toBeDefined();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(KITCHEN_PROGRESS_POLL_MS);
      });
      expect(screen.queryByText("提交给厨房")).toBeNull();
      expect(screen.queryByText("已确认（还可改）")).toBeNull();
      expect(screen.getByText((content) => content.includes("已上菜 · 菜已上齐"))).toBeDefined();
      expect(screen.getByText("已出餐")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("每 3 秒轮询一次：菜从「待做」刷成「已出餐」", async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(SESSION_KEY, "sess-c23c-poll");

    const baseOrder = {
      ...SAMPLE_DRAFT,
      id: "order-c23c-poll",
      status: "submitted" as const,
      items: [{ ...SAMPLE_DRAFT.items[0], name: "米饭", quantity: 1, kitchen_label: "待做" }],
    };
    const updatedOrder = {
      ...baseOrder,
      served_count: 1,
      progress_text: "菜已上齐",
      items: [{ ...baseOrder.items[0], kitchen_label: "已出餐" }],
    };

    let draftOrderCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (typeof url === "string" && url.includes("/draft-order")) {
          draftOrderCalls += 1;
          const payload = draftOrderCalls === 1 ? baseOrder : updatedOrder;
          return Promise.resolve(
            jsonResponse(200, { draft_order: null, submitted_orders: [payload] }),
          );
        }
        return Promise.resolve(jsonResponse(200, { reply: "你好" }));
      }),
    );

    try {
      render(<LandingView code={baseCode} />);

      // 不推进 3 秒，只冲掉微任务：首次拉取是挂载时那一次
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(screen.getByText((content) => content.includes("待做"))).toBeDefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(KITCHEN_PROGRESS_POLL_MS);
      });

      expect(screen.getByText("已出餐")).toBeDefined();
      expect(screen.getByText((content) => content.includes("菜已上齐"))).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});


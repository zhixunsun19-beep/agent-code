import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LandingView, type ResolvedCode } from "../src/components/LandingView";
import { cartStorageKey, filterMenuItems, type MenuItem, type MenuPayload } from "../src/components/MenuBrowser";
import { mapHref, telHref } from "../src/components/StoreHero";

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

type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

const MENU: MenuPayload = {
  restaurant: {
    id: "restaurant-1",
    name: "川味小馆",
    address: "上海市徐汇区示例路 88 号",
    phone: "028-8888-0000",
    coverImage: null,
  },
  currency: "CNY",
  categories: [
    {
      id: "cat-cold",
      name: "凉菜",
      items: [
        {
          id: "item-cucumber",
          name: "拍黄瓜",
          description: "清爽",
          priceCents: 1600,
          spicyLevel: 0,
          tags: [],
          image: null,
          imageColor: "#22aa55",
        },
      ],
    },
    {
      id: "cat-hot",
      name: "热菜",
      items: [
        {
          id: "item-fish",
          name: "水煮鱼",
          description: "鲜嫩鱼片，麻辣过瘾",
          priceCents: 8800,
          spicyLevel: 3,
          tags: [],
          image: null,
          imageColor: null,
          variants: [{ id: "v1", name: "标准份", priceCents: 8800, isDefault: true }],
        },
        {
          id: "item-tofu",
          name: "麻婆豆腐",
          description: "下饭",
          priceCents: 2800,
          spicyLevel: 2,
          tags: [],
          image: null,
          imageColor: null,
        },
      ],
    },
  ],
};

function stubFetch(
  impl?: (url: string, init?: RequestInit) => FakeResponse | Promise<FakeResponse>,
) {
  const spy = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
    if (url.includes("/draft-order") && (!init || !init.method || init.method === "GET")) {
      return Promise.resolve(jsonResponse(200, { draft_order: null }));
    }
    if (url.endsWith("/menu")) {
      return Promise.resolve(jsonResponse(200, MENU));
    }
    return Promise.resolve(impl ? impl(url, init) : jsonResponse(200, { reply: "ok" }));
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

async function openMenu() {
  fireEvent.click(screen.getByText("看菜单"));
  await screen.findByText("水煮鱼");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("C24a 顾客菜单页", () => {
  it("filterMenuItems：按菜名和描述过滤", () => {
    const items: MenuItem[] = MENU.categories.flatMap((category) => category.items);
    expect(filterMenuItems(items, "鱼").map((item) => item.name)).toEqual(["水煮鱼"]);
    expect(filterMenuItems(items, "下饭").map((item) => item.name)).toEqual(["麻婆豆腐"]);
    expect(filterMenuItems(items, "  ")).toHaveLength(3);
  });

  it("头图区：店名、电话是 tel: 链接并标「示例号码」，地址是地图链接", () => {
    stubFetch();
    render(<LandingView code={baseCode} store={{ phone: "028-8888-0000", coverImage: null }} />);

    const phone = screen.getByText("028-8888-0000");
    expect(phone.closest("a")?.getAttribute("href")).toBe("tel:02888880000");
    expect(screen.getByText("示例号码")).toBeDefined();

    const address = screen.getByText("上海市徐汇区示例路 88 号");
    expect(address.closest("a")?.getAttribute("href")).toBe(mapHref("上海市徐汇区示例路 88 号"));
    expect(mapHref("A 路")).toBe("https://uri.amap.com/search?keyword=A%20%E8%B7%AF");
    expect(telHref("028-8888-0000")).toBe("tel:02888880000");
  });

  it("搜索「鱼」只剩含「鱼」的菜（停 300 毫秒后过滤）", async () => {
    stubFetch();
    render(<LandingView code={baseCode} />);
    await openMenu();

    fireEvent.change(screen.getByLabelText("搜索菜品"), { target: { value: "鱼" } });

    await waitFor(() => expect(screen.queryByText("麻婆豆腐")).toBeNull());
    expect(screen.getByText("水煮鱼")).toBeDefined();
    expect(screen.queryByText("拍黄瓜")).toBeNull();
  });

  it("点分类只显示该类，点「全部」恢复", async () => {
    stubFetch();
    render(<LandingView code={baseCode} />);
    await openMenu();

    fireEvent.click(screen.getByRole("tab", { name: "凉菜" }));
    expect(screen.getByText("拍黄瓜")).toBeDefined();
    expect(screen.queryByText("水煮鱼")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "全部" }));
    expect(screen.getByText("水煮鱼")).toBeDefined();
  });

  it("点卡片弹详情，按 Esc 关闭", async () => {
    stubFetch();
    render(<LandingView code={baseCode} />);
    await openMenu();

    fireEvent.click(screen.getByText("水煮鱼"));
    const dialog = screen.getByRole("dialog", { name: "菜品详情" });
    expect(within(dialog).getByText("鲜嫩鱼片，麻辣过瘾")).toBeDefined();
    expect(within(dialog).getByText(/规格：标准份/)).toBeDefined();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "菜品详情" })).toBeNull();
  });

  it("购物车下单：调新接口、请求体没有任何价格字段；草稿卡出现，备注 <b> 当文字显示", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    const fetchSpy = stubFetch((url, init) => {
      if (url === "/api/sessions/sess-1/draft-order/items" && init?.method === "POST") {
        return jsonResponse(200, {
          order: {
            id: "order-9",
            status: "draft",
            party_size: 1,
            items: [
              {
                item_id: "item-fish",
                name: "水煮鱼",
                quantity: 2,
                unit_price_cents: 8800,
                subtotal_cents: 17600,
                note: "<b>少放花椒</b>",
              },
            ],
            total_cents: 17600,
            bill_text: "水煮鱼 2 份 176 元\n合计：176 元",
            recap_text: "请核对订单（1 位）：",
            recap_version: "abc",
          },
        });
      }
      return jsonResponse(200, { reply: "ok" });
    });

    const { container } = render(<LandingView code={baseCode} />);
    await openMenu();

    fireEvent.click(screen.getByLabelText("加入 水煮鱼"));
    fireEvent.click(screen.getByLabelText("加入 水煮鱼"));
    expect(screen.getByText(/购物车 2 份 · 预估 176 元/)).toBeDefined();
    expect(screen.getByText(/以下单时为准/)).toBeDefined();

    // 购物车存 localStorage，键名带桌码
    expect(window.localStorage.getItem(cartStorageKey("AC-T00003"))).toContain("item-fish");

    fireEvent.click(screen.getByText(/购物车 2 份/));
    const noteInput = screen.getByLabelText("备注 水煮鱼") as HTMLInputElement;
    expect(noteInput.maxLength).toBe(50);
    fireEvent.change(noteInput, { target: { value: "<b>少放花椒</b>" } });

    fireEvent.click(screen.getByText("去下单"));

    expect(await screen.findByText("确认下单")).toBeDefined();

    const call = fetchSpy.mock.calls.find(
      (entry) => entry[0] === "/api/sessions/sess-1/draft-order/items",
    );
    expect(call).toBeDefined();
    const body = JSON.parse(String((call?.[1] as RequestInit).body)) as Record<string, unknown>;
    expect(body).toEqual({ items: [{ item_id: "item-fish", quantity: 2, note: "<b>少放花椒</b>" }] });
    const raw = JSON.stringify(body);
    for (const forbidden of ["price", "cents", "total", "status"]) {
      expect(raw).not.toContain(forbidden);
    }

    // 备注当纯文字显示，页面上没有 <b> 元素
    expect(screen.getByText("备注：<b>少放花椒</b>")).toBeDefined();
    expect(container.querySelector("b")).toBeNull();
    // 下单后购物车清空
    expect(window.localStorage.getItem(cartStorageKey("AC-T00003"))).toBeNull();
  });

  it("草稿被锁（已有确认单）→ 提示去聊天改，不出草稿卡", async () => {
    window.localStorage.setItem(SESSION_KEY, "sess-1");
    stubFetch((url, init) => {
      if (url.endsWith("/draft-order/items") && init?.method === "POST") {
        return jsonResponse(409, { error: "order_locked" });
      }
      return jsonResponse(200, { reply: "ok" });
    });

    render(<LandingView code={baseCode} />);
    await openMenu();
    fireEvent.click(screen.getByLabelText("加入 拍黄瓜"));
    fireEvent.click(screen.getByText("去下单"));

    expect(await screen.findByText(/改单请跟助手说或找服务员/)).toBeDefined();
    expect(screen.queryByText("确认下单")).toBeNull();
  });
});

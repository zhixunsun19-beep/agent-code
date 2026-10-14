import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MenuBoard, moveInList } from "../src/components/MenuBoard";
import { ADMIN_TOKEN_KEY } from "../src/lib/orders";

type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

const CATEGORIES = [
  { id: "c1", name: "凉菜", sort_order: 1, is_published: true, available_from: null, available_to: null, serving_now: true },
  { id: "c2", name: "热菜", sort_order: 2, is_published: true, available_from: null, available_to: null, serving_now: true },
];

function item(id: string, name: string, sort: number) {
  return {
    id,
    category_id: "c1",
    category_name: "凉菜",
    name,
    description: "",
    price_cents: 1600,
    spicy_level: 0,
    tags: [],
    is_available: true,
    sort_order: sort,
    spice_choices: [],
    variants: [],
    addons: [],
    sold_out_today: false,
    remaining_today: null,
    sold_today: 0,
    image: null,
    image_color: null,
    is_published: true,
  };
}

const MENU = { categories: CATEGORIES, items: [item("i1", "拍黄瓜", 1), item("i2", "皮蛋豆腐", 2)] };

function categoryNames(): string[] {
  const region = screen.getByRole("region", { name: "分类管理" });
  return Array.from(region.querySelectorAll("li > span:first-child")).map((node) => node.textContent ?? "");
}

beforeEach(() => {
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, `t-${Math.random().toString(36).slice(2)}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("moveInList", () => {
  it("上移 / 下移，越界不动", () => {
    expect(moveInList(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveInList(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    const list = ["a"];
    expect(moveInList(list, 0, -1)).toBe(list);
  });
});

describe("MenuBoard C24b", () => {
  it("分类下移成功：发 PUT 新顺序", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return Promise.resolve(jsonResponse(200, { ok: true }));
      return Promise.resolve(jsonResponse(200, MENU));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<MenuBoard />);
    await screen.findByRole("button", { name: "下移分类 凉菜" });
    fireEvent.click(screen.getByRole("button", { name: "下移分类 凉菜" }));
    await waitFor(() => expect(categoryNames()).toEqual(["热菜", "凉菜"]));
    const put = fetchMock.mock.calls.find((call) => (call[1] as RequestInit | undefined)?.method === "PUT");
    expect(put?.[0]).toBe("/api/admin/menu/categories/order");
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({ ids: ["c2", "c1"] });
  });

  it("排序失败：恢复原顺序并提示", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        if (init?.method === "PUT") return Promise.resolve(jsonResponse(500, {}));
        return Promise.resolve(jsonResponse(200, MENU));
      }),
    );
    render(<MenuBoard />);
    fireEvent.click(await screen.findByRole("button", { name: "下移 拍黄瓜" }));
    expect(await screen.findByText("排序保存失败，已恢复原顺序")).toBeTruthy();
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]?.textContent).toContain("拍黄瓜");
  });

  it("取消发布：PATCH is_published=false，界面显示「未发布」", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return Promise.resolve(jsonResponse(200, { item: { ...item("i1", "拍黄瓜", 1), is_published: false } }));
      }
      return Promise.resolve(jsonResponse(200, MENU));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<MenuBoard />);
    const buttons = await screen.findAllByRole("button", { name: "取消发布" });
    fireEvent.click(buttons[0]!);
    expect(await screen.findByText("未发布")).toBeTruthy();
    const patch = fetchMock.mock.calls.find((call) => (call[1] as RequestInit | undefined)?.method === "PATCH");
    expect(patch?.[0]).toBe("/api/admin/menu/items/i1");
    expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({ is_published: false });
  });

  it("供应时间只填一个：后台 400 invalid_time → 中文提示", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") return Promise.resolve(jsonResponse(400, { error: "invalid_time" }));
        return Promise.resolve(jsonResponse(200, MENU));
      }),
    );
    render(<MenuBoard />);
    const from = await screen.findByLabelText("凉菜 开始供应");
    fireEvent.change(from, { target: { value: "11:00" } });
    fireEvent.click(screen.getAllByRole("button", { name: "保存供应时间" })[0]!);
    expect(await screen.findByText("供应时间要同时填开始和结束（HH:MM）")).toBeTruthy();
  });
});

describe("StoreBoard C24b", () => {
  it("种子电话旁显示「示例号码」", async () => {
    const { StoreBoard } = await import("../src/components/StoreBoard");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(200, {
          restaurant: {
            id: "r",
            name: "川味小馆",
            address: "x",
            opening_hours: null,
            is_open: true,
            phone: "028-8888-0000",
            cover_image: null,
          },
        }),
      ),
    );
    render(<StoreBoard />);
    expect(await screen.findByText("示例号码")).toBeTruthy();
  });
});

describe("MenuBoard 加载重试（「网络异常」排查）", () => {
  it("第一次连接断开、第二次 502 → 悄悄重试，第三次成功后不显示「网络异常」", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/admin/menu") {
          calls += 1;
          if (calls === 1) throw new TypeError("Failed to fetch");
          if (calls === 2) return jsonResponse(502, {});
          return jsonResponse(200, MENU);
        }
        return jsonResponse(200, {});
      }),
    );
    render(<MenuBoard />);
    expect(await screen.findByText("拍黄瓜", {}, { timeout: 4000 })).toBeTruthy();
    expect(calls).toBe(3);
    expect(screen.queryByText(/网络异常/)).toBeNull();
  });

  it("一直连不上 → 重试用完才提示「网络异常，请稍后刷新重试」", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    render(<MenuBoard />);
    expect(await screen.findByText("网络异常，请稍后刷新重试", {}, { timeout: 4000 })).toBeTruthy();
  });
});

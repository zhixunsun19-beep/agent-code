import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShopOnboardForm } from "../src/components/ShopOnboardForm";

function json(status: number, payload: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

const rules = {
  categories: ["服装", "首饰", "茶饮", "美妆", "数码", "其他"],
  faq: { maxItems: 20, maxQuestionChars: 30, maxAnswerChars: 120 },
  description_max_chars: 200,
  name_max_chars: 40,
  location_max_chars: 40,
  too_long_message: "请写短一点",
  miniapp_domains: ["weixin.qq.com"],
};

const savedShop = {
  agent_id: "11111111-1111-4111-8111-111111111111",
  name: "测试茶饮店",
  category: "茶饮",
  floor: 3,
  unit_number: null,
  opening_hours: "10:00-22:00",
  description: "",
  faq: [],
  miniapp_url: null,
  is_published: false,
  status_label: "已保存，未上架",
};

let posts: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  posts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/admin/mall/shop-onboard/rules") return json(200, rules);
      if (url === "/api/admin/mall/shop-onboard" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posts.push({ url, body });
        if (String(body.miniapp_url ?? "").startsWith("javascript:")) {
          return json(400, {
            error: "validation_failed",
            fields: { miniapp_url: "链接不在允许范围：只能填微信、抖音、美团、淘宝官方的 https 链接" },
          });
        }
        return json(201, { agent_id: savedShop.agent_id, shop: savedShop });
      }
      if (url.endsWith("/submit")) {
        return json(200, { shop: { ...savedShop, review_status: "pending", status_label: "待审核" } });
      }
      if (url.endsWith("/approve")) {
        return json(200, {
          shop: { ...savedShop, is_published: true, review_status: "published", status_label: "已上架" },
        });
      }
      return json(200, {});
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function fillBasics() {
  render(<ShopOnboardForm token="t" />);
  await screen.findByRole("option", { name: "茶饮" });
  fireEvent.change(screen.getByLabelText("开通-店名"), { target: { value: "测试茶饮店" } });
  fireEvent.change(screen.getByLabelText("开通-品类"), { target: { value: "茶饮" } });
  fireEvent.change(screen.getByLabelText("开通-楼层"), { target: { value: "3" } });
}

describe("C33c：新店开通表单", () => {
  it("品类下拉固定六项（来自服务端规则）", async () => {
    render(<ShopOnboardForm token="t" />);
    await screen.findByRole("option", { name: "茶饮" });
    for (const c of rules.categories) expect(screen.getByRole("option", { name: c })).toBeTruthy();
  });

  it("填好 → 保存 → 显示「已保存，未上架」→ 点上架 → 已上架", async () => {
    await fillBasics();
    fireEvent.change(screen.getByLabelText("问题1"), { target: { value: "能外送吗" } });
    fireEvent.change(screen.getByLabelText("回答1"), { target: { value: "不外送" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByTestId("onboard-status").textContent).toContain("已保存，未上架"));
    expect(posts[0]?.body).toMatchObject({ name: "测试茶饮店", category: "茶饮", faq: [{ q: "能外送吗", a: "不外送" }] });
    fireEvent.click(screen.getByRole("button", { name: "上架" }));
    await waitFor(() => expect(screen.getByTestId("onboard-status").textContent).toContain("已上架"));
  });

  it("javascript: 链接 → 红字提示，不显示已保存", async () => {
    await fillBasics();
    fireEvent.change(screen.getByLabelText("开通-小程序链接"), { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByTestId("err-miniapp_url").textContent).toContain("链接不在允许范围"));
    expect(screen.queryByTestId("onboard-status")).toBeNull();
  });

  it("问题 31 字 → 「请写短一点」，保存按钮不可点；30 字可以", async () => {
    await fillBasics();
    fireEvent.change(screen.getByLabelText("问题1"), { target: { value: "问".repeat(31) } });
    fireEvent.change(screen.getByLabelText("回答1"), { target: { value: "好" } });
    expect(screen.getByTestId("err-faq.0.q").textContent).toContain("请写短一点");
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("问题1"), { target: { value: "问".repeat(30) } });
    expect(screen.queryByTestId("err-faq.0.q")).toBeNull();
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("回答 121 字 → 请写短一点不让保存；120 字可以", async () => {
    await fillBasics();
    fireEvent.change(screen.getByLabelText("问题1"), { target: { value: "好" } });
    fireEvent.change(screen.getByLabelText("回答1"), { target: { value: "答".repeat(121) } });
    expect(screen.getByTestId("err-faq.0.a").textContent).toContain("请写短一点");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(posts).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("回答1"), { target: { value: "答".repeat(120) } });
    expect(screen.queryByTestId("err-faq.0.a")).toBeNull();
  });

  it("问答加到 20 条后不能再加（21 条加不出来）", async () => {
    await fillBasics();
    const add = screen.getByRole("button", { name: "加一条问答" }) as HTMLButtonElement;
    for (let i = 1; i < 20; i++) fireEvent.click(add);
    expect(screen.getByLabelText("问题20")).toBeTruthy();
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(screen.queryByLabelText("问题21")).toBeNull();
  });

  it("问题 / 回答旁实时显示还能写几个字；超了显示超出并提示请写短一点、保存变灰", async () => {
    await fillBasics();
    expect(screen.getByTestId("left-faq.0.q").textContent).toBe("还能写 30 字");
    expect(screen.getByTestId("left-faq.0.a").textContent).toBe("还能写 120 字");
    fireEvent.change(screen.getByLabelText("问题1"), { target: { value: "问".repeat(28) } });
    expect(screen.getByTestId("left-faq.0.q").textContent).toBe("还能写 2 字");
    fireEvent.change(screen.getByLabelText("回答1"), { target: { value: "答".repeat(122) } });
    expect(screen.getByTestId("left-faq.0.a").textContent).toBe("超出 2 字");
    expect(screen.getByTestId("onboard-too-long").textContent).toBe("请写短一点");
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

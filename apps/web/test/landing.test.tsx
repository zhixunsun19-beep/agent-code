import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeErrorView } from "../src/components/CodeErrorView";
import { LandingView, type ResolvedCode } from "../src/components/LandingView";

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
    fireEvent.click(screen.getByText("看菜单"));

    expect(screen.getByText("即将上线")).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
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

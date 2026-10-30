import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_TOKEN_KEY } from "../src/lib/orders";

function json(status: number, payload: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

const mall = {
  id: "a2000000-0000-4000-8000-000000000001",
  name: "龙湖·北城天街",
  address: "a",
  opening_hours: null,
  description: "",
  is_enabled: true,
  walking_config: { same_floor_minutes: 3, per_floor_minutes: 2 },
};

const previewRows = [
  { row: 1, status: "new", errors: [], error_messages: [], data: { name: "甲店", floor: 2, tags: [], external_url: null } },
  {
    row: 2,
    status: "error",
    errors: ["external_url_invalid"],
    error_messages: ["外链只允许 http / https"],
    input_name: "坏链接店",
    data: null,
  },
  { row: 3, status: "exists", errors: [], error_messages: [], data: { name: "示例服装", floor: 2, tags: [], external_url: null } },
];

let calls: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  calls = [];
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "t-import");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/agents/status")) return json(200, { statuses: [] });
      if (url === "/api/admin/mall") return json(200, { mall });
      if (url === "/api/admin/mall/merchants") return json(200, { merchants: [] });
      if (url.includes("/import/")) {
        calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
        if (url.endsWith("/preview")) {
          return json(200, { summary: { total: 3, new: 1, exists: 1, error: 1 }, rows: previewRows });
        }
        return json(201, {
          summary: { total: 3, new: 1, exists: 1, error: 1, created: 1 },
          rows: previewRows,
        });
      }
      return json(200, {});
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("C28d：后台批量导入界面", () => {
  it("粘贴 → 预览逐行标错 → 确认写入（预览前确认按钮不可点）", async () => {
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    const textarea = (await screen.findByLabelText("批量导入内容")) as HTMLTextAreaElement;
    const confirmButton = screen.getByRole("button", { name: /确认写入/ }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(textarea, { target: { value: "店名\t楼层\n甲店\t2\n坏店\t2" } });
    fireEvent.click(screen.getByRole("button", { name: "预览" }));

    const summary = await screen.findByTestId("import-summary");
    expect(summary.textContent).toContain("将新增 1");
    expect(summary.textContent).toContain("有错 1");
    const table = screen.getByRole("table");
    const errorRow = table.querySelector('tr[data-status="error"]') as HTMLElement;
    expect(within(errorRow).getByText("外链只允许 http / https")).toBeTruthy();
    expect(within(errorRow).getByText("坏链接店")).toBeTruthy();
    expect(errorRow.textContent).not.toContain("（空）");
    expect(table.querySelector('tr[data-status="exists"]')).toBeTruthy();
    expect(calls[0]?.url).toBe("/api/admin/mall/generic-merchants/import/preview");

    await waitFor(() => expect((screen.getByRole("button", { name: /确认写入/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /确认写入/ }));
    expect(await screen.findByText(/已写入 1 家/)).toBeTruthy();
    expect(calls[1]?.url).toBe("/api/admin/mall/generic-merchants/import/confirm");
    expect((calls[1]?.body as { text: string }).text).toContain("甲店");
  });

  it("文案里写明上限与「只新增、不改已有店」；界面上没有英文 Agent 字样", async () => {
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    const section = await screen.findByTestId("import-section");
    expect(section.textContent).toContain("一次最多 100 行");
    expect(section.textContent).toContain("不会改已有的餐厅、影院");
    expect(section.textContent).toContain("只改楼层");
    expect(section.textContent).not.toMatch(/Agent/);
  });

  it("C38a：勾选只改楼层后预览带 mode=floors", async () => {
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    const textarea = (await screen.findByLabelText("批量导入内容")) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "店名\t楼层\nCOACH（旗舰店）\t2" } });
    fireEvent.click(await screen.findByTestId("import-floors-only"));
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    await waitFor(() => expect(calls[0]?.url).toContain("/import/preview"));
    expect((calls[0]?.body as { mode: string }).mode).toBe("floors");
  });
});

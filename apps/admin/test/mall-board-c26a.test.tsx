import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_TOKEN_KEY } from "../src/lib/orders";

vi.mock("../src/lib/image-compress", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/image-compress")>();
  return {
    ...actual,
    compressLogo: vi.fn(async (file: File) => {
      if (file.type === "image/svg+xml") throw new Error("Logo 只支持 PNG / JPG / WebP 图片");
      return { dataUrl: "data:image/png;base64,iVBORw0KGgo=" };
    }),
  };
});

function json(status: number, payload: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

const merchant = {
  agent_id: "c0000000-0000-4000-8000-000000000098",
  business_type: "restaurant",
  shop_name: "樱花寿司",
  mall_id: null,
  floor: 5,
  unit_number: "L5-12",
  tags: [],
  discoverable_in_mall: true,
  category: "餐厅",
  avatar_icon: null,
  avatar_url: null,
};
const mall = {
  id: "m", name: "M", address: "a", opening_hours: null, description: "", is_enabled: true,
  walking_config: { same_floor_minutes: 3, per_floor_minutes: 2 },
};

let putStatus = 200;
let statusState = "idle";

beforeEach(() => {
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "t-mall");
  putStatus = 200;
  statusState = "idle";
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/agents/status")) {
        return json(200, { statuses: [{ agent_id: merchant.agent_id, state: statusState }] });
      }
      if (url === "/api/admin/mall") return json(200, { mall });
      if (url === "/api/admin/mall/merchants") return json(200, { merchants: [merchant] });
      if (url.endsWith("/avatar") && init?.method === "PUT") {
        return putStatus === 200
          ? json(200, { merchant: { ...merchant, avatar_url: "data:image/png;base64,iVBORw0KGgo=" } })
          : json(putStatus, { error: "invalid_image" });
      }
      if (url.endsWith("/avatar") && init?.method === "DELETE") return json(200, { merchant });
      return json(200, { merchant });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("C26a：商场页头像设置", () => {
  it("有品类 / 图标下拉和上传、删除按钮；上传失败红字，之后成功红字消失", async () => {
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    const input = (await screen.findByLabelText("上传 Logo 樱花寿司")) as HTMLInputElement;
    expect(screen.getByLabelText("品类 樱花寿司")).toBeTruthy();
    expect(screen.getByLabelText("图标 樱花寿司")).toBeTruthy();
    expect(screen.getByText("删除 Logo")).toBeTruthy();

    fireEvent.change(input, { target: { files: [new File(["x"], "a.svg", { type: "image/svg+xml" })] } });
    expect(await screen.findByText("Logo 只支持 PNG / JPG / WebP 图片")).toBeTruthy();

    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(screen.queryByText("Logo 只支持 PNG / JPG / WebP 图片")).toBeNull());
    await waitFor(() => expect(screen.getByText("樱花寿司 的 Logo 已更新")).toBeTruthy());
  });

  it("服务器拒绝（400）时显示中文红字", async () => {
    putStatus = 400;
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    const input = (await screen.findByLabelText("上传 Logo 樱花寿司")) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    expect(await screen.findByText(/Logo 不符合要求/)).toBeTruthy();
  });
});

describe("C26a：Logo 前端校验函数", () => {
  it("类型 / 文件头", async () => {
    const real = await vi.importActual<typeof import("../src/lib/image-compress")>("../src/lib/image-compress");
    expect(real.isAllowedLogoType("image/png")).toBe(true);
    expect(real.isAllowedLogoType("image/svg+xml")).toBe(false);
    expect(real.isAllowedLogoType("image/gif")).toBe(false);
    expect(real.sniffLogoType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(real.sniffLogoType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(real.sniffLogoType(new TextEncoder().encode("<svg xmlns='x'/>"))).toBeNull();
    // 声明 png 但内容不是 → 拒绝
    await expect(real.compressLogo(new File(["<svg/>"], "a.png", { type: "image/png" }))).rejects.toThrow(/PNG/);
    // 超大 → 拒绝（不解码）
    const big = new File([new Uint8Array(real.LOGO_MAX_FILE_BYTES + 1)], "b.png", { type: "image/png" });
    await expect(real.compressLogo(big)).rejects.toThrow(/太大/);
    // svg 类型 → 拒绝
    await expect(real.compressLogo(new File(["<svg/>"], "c.svg", { type: "image/svg+xml" }))).rejects.toThrow(/PNG/);
  });
});

describe("评审小问题：文案与提示位置", () => {
  it("Logo 被拒的提示紧挨「上传 Logo」按钮（同一行容器里），不在页面最底下", async () => {
    putStatus = 400;
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    const input = (await screen.findByLabelText("上传 Logo 樱花寿司")) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    const msg = await screen.findByText(/Logo 不符合要求/);
    expect(msg.closest("div")).toBe(input.closest("div"));
  });

  it("店铺离线时，名字旁说明「休息中或不在营业时间」；空闲时没有这行", async () => {
    statusState = "offline";
    const { MallBoard } = await import("../src/components/MallBoard");
    render(<MallBoard />);
    expect(await screen.findByText(/当前离线：店铺休息中，或现在不在营业时间内/, undefined, { timeout: 3000 })).toBeTruthy();
    cleanup();
    statusState = "idle";
    render(<MallBoard />);
    await screen.findByLabelText("上传 Logo 樱花寿司");
    expect(screen.queryByText(/当前离线/)).toBeNull();
  });

  it("界面上没有英文 Agent 字样，也不直接展示内部 id；商场用下拉选店名", async () => {
    const { MallBoard } = await import("../src/components/MallBoard");
    const { container } = render(<MallBoard />);
    await screen.findByLabelText("上传 Logo 樱花寿司");
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Agent/);
    expect(text).not.toContain(merchant.agent_id.slice(0, 8));
    expect(text).not.toContain("商场 id");
    const select = screen.getByLabelText("所在商场 樱花寿司") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toContain("未入驻");
    expect([...select.options].map((o) => o.textContent)).toContain("M");
  });
});

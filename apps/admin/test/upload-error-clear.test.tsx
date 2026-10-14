import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_TOKEN_KEY } from "../src/lib/orders";

// jsdom 里没法真画 canvas：把压缩换成「png 被拒、jpg 成功」
vi.mock("../src/lib/image-compress", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/image-compress")>();
  return {
    ...actual,
    compressImage: vi.fn(async (file: File) => {
      if (file.type !== "image/jpeg") throw new Error("只支持 JPG / WebP 图片");
      return { dataUrl: "data:image/jpeg;base64,/9j/4AAQ", color: "#aabbcc" };
    }),
  };
});

function jsonResponse(status: number, payload: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

beforeEach(() => {
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, "t-upload");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe("上传被拒后再传成功，红字提示消失", () => {
  it("店铺头图：先 png 显示「只支持 JPG / WebP 图片」，再传 jpg 后红字消失", async () => {
    const { StoreBoard } = await import("../src/components/StoreBoard");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        jsonResponse(200, {
          restaurant: { id: "r", name: "川味小馆", address: "x", opening_hours: null, is_open: true, phone: null, cover_image: null },
        }),
      ),
    );
    render(<StoreBoard />);
    const input = (await screen.findByLabelText("上传头图")) as HTMLInputElement;

    fireEvent.change(input, { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    expect(await screen.findByText("只支持 JPG / WebP 图片")).toBeTruthy();

    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(screen.queryByText("只支持 JPG / WebP 图片")).toBeNull());
  });
});

import { describe, expect, it } from "vitest";

import {
  IMAGE_ACCEPT,
  compressImage,
  dataUrlBytes,
  dominantColor,
  fitSize,
  isAllowedImageType,
  needsRetry,
  sniffImageType,
} from "../src/lib/image-compress";

describe("image-compress 纯函数", () => {
  it("fitSize 等比缩放，小图不放大", () => {
    expect(fitSize(1600, 1200, 800)).toEqual({ width: 800, height: 600 });
    expect(fitSize(600, 3000, 1600)).toEqual({ width: 320, height: 1600 });
    expect(fitSize(400, 300, 800)).toEqual({ width: 400, height: 300 });
    expect(fitSize(0, 10, 800)).toEqual({ width: 0, height: 0 });
  });

  it("dataUrlBytes / needsRetry 按 300 KB 判断", () => {
    expect(dataUrlBytes("data:image/jpeg;base64,QUJD")).toBe(3);
    expect(needsRetry(`data:image/jpeg;base64,${"A".repeat(420_000)}`)).toBe(true);
    expect(needsRetry(`data:image/jpeg;base64,${"A".repeat(1000)}`)).toBe(false);
  });

  it("dominantColor 取最多的颜色，跳过透明像素", () => {
    const red = [200, 10, 10, 255];
    const blue = [10, 10, 200, 255];
    const clear = [0, 255, 0, 0];
    const pixels = [...red, ...red, ...red, ...blue, ...clear, ...clear, ...clear, ...clear];
    expect(dominantColor(pixels)).toBe("#c80a0a");
    expect(dominantColor([...clear])).toBeNull();
  });
});

// 真 1×1 PNG
const REAL_PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

describe("只收 jpg / webp", () => {
  it("isAllowedImageType / IMAGE_ACCEPT 不含 png", () => {
    expect(isAllowedImageType("image/jpeg")).toBe(true);
    expect(isAllowedImageType("image/webp")).toBe(true);
    expect(isAllowedImageType("image/png")).toBe(false);
    expect(isAllowedImageType("image/svg+xml")).toBe(false);
    expect(IMAGE_ACCEPT).toBe("image/jpeg,image/webp");
  });

  it("sniffImageType：png 头认不出来，jpg / webp 认得出", () => {
    expect(sniffImageType(REAL_PNG)).toBeNull();
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  });

  it("compressImage 直接拒绝真 png，也拒绝改名成 .jpg 的 png", async () => {
    await expect(compressImage(new Blob([REAL_PNG], { type: "image/png" }))).rejects.toThrow("只支持 JPG / WebP 图片");
    await expect(compressImage(new Blob([REAL_PNG], { type: "image/jpeg" }))).rejects.toThrow("只支持 JPG / WebP 图片");
  });
});

import { describe, expect, it } from "vitest";

import { dataUrlBytes, dominantColor, fitSize, needsRetry } from "../src/lib/image-compress";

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

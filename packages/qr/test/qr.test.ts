import JSZip from "jszip";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";

import { buildCodeUrl, buildQrZip, generateQrPng, qrFileName } from "../src/index";

/** 把 PNG 解回二维码里的文字。两个包的测试各写一份，不为它新建共享包。 */
function decodePng(png: Buffer): string | null {
  const image = PNG.sync.read(png);
  const decoded = jsQR(new Uint8ClampedArray(image.data), image.width, image.height);

  return decoded?.data ?? null;
}

describe("buildCodeUrl", () => {
  it("baseUrl 末尾有没有斜杠，结果都一样", () => {
    expect(buildCodeUrl("http://localhost:3000", "AC-T00001")).toBe(
      "http://localhost:3000/a/AC-T00001",
    );
    expect(buildCodeUrl("http://localhost:3000/", "AC-T00001")).toBe(
      "http://localhost:3000/a/AC-T00001",
    );
  });
});

describe("generateQrPng", () => {
  it("生成的图能被解回原文", async () => {
    const url = "http://localhost:3000/a/AC-T00001";
    const png = await generateQrPng(url);

    expect(decodePng(png)).toBe(url);
  });

  it("图片宽高都不小于 512 像素", async () => {
    const png = await generateQrPng("http://localhost:3000/a/AC-T00001");
    const image = PNG.sync.read(png);

    expect(image.width).toBeGreaterThanOrEqual(512);
    expect(image.height).toBeGreaterThanOrEqual(512);
  });
});

describe("qrFileName", () => {
  it("纯数字桌号补成两位", () => {
    expect(qrFileName("1", "AC-T00001")).toBe("桌01_AC-T00001.png");
    expect(qrFileName("10", "AC-T00010")).toBe("桌10_AC-T00010.png");
  });

  it("非纯数字桌号原样用", () => {
    expect(qrFileName("A3", "AC-ABC123")).toBe("桌A3_AC-ABC123.png");
  });

  it("没绑桌用「未绑桌」", () => {
    expect(qrFileName(null, "AC-ABC123")).toBe("未绑桌_AC-ABC123.png");
  });
});

describe("buildQrZip", () => {
  it("打出来的 zip 里能取回原图", async () => {
    const png = await generateQrPng("http://localhost:3000/a/AC-T00001");
    const zipBuffer = await buildQrZip([{ name: "桌01_AC-T00001.png", png }]);

    const zip = await JSZip.loadAsync(zipBuffer);
    const entry = zip.file("桌01_AC-T00001.png");

    expect(entry).not.toBeNull();

    const restored = await entry?.async("nodebuffer");
    expect(restored).toBeDefined();
    if (restored) {
      expect(decodePng(restored)).toBe("http://localhost:3000/a/AC-T00001");
    }
  });
});

import { describe, expect, it } from "vitest";

import { isValidLogoDataUrl } from "../src/image-data-url";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64");
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

describe("isValidLogoDataUrl 只收 png / jpeg / webp", () => {
  it("svg 一律拒绝（各种写法，包括拿合法 PNG 头去配 svg 类型）", () => {
    const svg = "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>";
    for (const url of [
      `data:image/svg+xml;base64,${b64(svg)}`,
      `data:image/svg+xml;base64,${b64(PNG_HEAD)}`,
      `data:image/svg;base64,${b64(svg)}`,
      `data:image/SVG+XML;base64,${b64(svg)}`,
      `data:image/svg+xml,${encodeURIComponent(svg)}`,
      `data:image/png;base64,${b64(svg)}`,
    ]) {
      expect(isValidLogoDataUrl(url), url.slice(0, 40)).toBe(false);
    }
  });

  it("只有三种类型 + 对应文件头才通过；其他类型拒绝", () => {
    expect(isValidLogoDataUrl(`data:image/png;base64,${b64(PNG_HEAD)}`)).toBe(true);
    expect(isValidLogoDataUrl(`data:image/jpeg;base64,${b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))}`)).toBe(true);
    expect(isValidLogoDataUrl(`data:image/webp;base64,${b64(Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBP")]))}`)).toBe(true);
    for (const type of ["gif", "bmp", "tiff", "x-icon", "avif", "heic"]) {
      expect(isValidLogoDataUrl(`data:image/${type};base64,${b64(PNG_HEAD)}`)).toBe(false);
    }
    expect(isValidLogoDataUrl(123)).toBe(false);
    expect(isValidLogoDataUrl(null)).toBe(false);
  });
});

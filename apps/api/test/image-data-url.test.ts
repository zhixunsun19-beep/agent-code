import { describe, expect, it } from "vitest";

import { isValidImageDataUrl } from "../src/image-data-url";

const b64 = (bytes: Buffer) => bytes.toString("base64");

describe("isValidImageDataUrl 文件头校验", () => {
  it("真 jpg（FFD8FF 开头）/ 真 webp（RIFF....WEBP）通过", () => {
    expect(isValidImageDataUrl(`data:image/jpeg;base64,${b64(Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2]))}`)).toBe(true);
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
    expect(isValidImageDataUrl(`data:image/webp;base64,${b64(webp)}`)).toBe(true);
  });

  it("svg 冒充 jpg / webp 被拒；jpg 头配 webp 前缀也被拒", () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>");
    expect(isValidImageDataUrl(`data:image/jpeg;base64,${b64(svg)}`)).toBe(false);
    expect(isValidImageDataUrl(`data:image/webp;base64,${b64(svg)}`)).toBe(false);
    expect(isValidImageDataUrl(`data:image/webp;base64,${b64(Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2]))}`)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { isAllowedExternalUrl } from "../src/lib/external-url";

describe("C34h：前端外链白名单", () => {
  it("只放行微信、抖音、美团、淘宝、天猫的 https", () => {
    expect(isAllowedExternalUrl("https://mp.weixin.qq.com/demo-clothing")).toBe(true);
    expect(isAllowedExternalUrl("https://i.meituan.com/shop/1")).toBe(true);
    expect(isAllowedExternalUrl("https://item.taobao.com/item.htm")).toBe(true);
    expect(isAllowedExternalUrl("https://detail.tmall.com/item.htm")).toBe(true);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("data:text/html,hi")).toBe(false);
    expect(isAllowedExternalUrl("https://evil.example/shop")).toBe(false);
    expect(isAllowedExternalUrl("http://mp.weixin.qq.com/demo")).toBe(false);
  });
});

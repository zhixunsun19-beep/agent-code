import { describe, expect, it } from "vitest";

import { isAllowedExternalUrl } from "../src/lib/external-url";

describe("C34h：前端外链白名单", () => {
  it("只放行 http(s)", () => {
    expect(isAllowedExternalUrl("https://mp.weixin.qq.com/demo-clothing")).toBe(true);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("data:text/html,hi")).toBe(false);
  });
});

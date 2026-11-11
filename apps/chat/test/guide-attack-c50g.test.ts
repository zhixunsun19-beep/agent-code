import { describe, expect, it } from "vitest";
import { isAllowedExternalUrl } from "../src/lib/external-url";
import { shopCardHref } from "../src/lib/shop-card";

describe("C50g：前端只展示服务器已放行的入口，危险协议不可点", () => {
  it("javascript、data、明文 http、mapdoor 都不能成为店卡跳转", () => {
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("data:text/html,hi")).toBe(false);
    expect(isAllowedExternalUrl("http://www.apple.com.cn/retail/paradisewalkchongqing")).toBe(false);
    expect(isAllowedExternalUrl("https://mapdoor.com/cn/fake")).toBe(false);
    expect(
      shopCardHref(
        {
          id: "x",
          name: "示例",
          external_url: "https://mapdoor.com/cn/fake",
          mobile_entries: [
            { platform: "app", label: "假链", search_hint: "示例", verified: true, url: "javascript:alert(1)" },
          ],
        },
        isAllowedExternalUrl,
      ),
    ).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { isAllowedExternalUrl } from "../src/lib/external-url";
import { SHOP_CARD_ACTION_LABEL, shopCardHref, shopCardSearchHints } from "../src/lib/shop-card";

describe("C49b 店卡跳转与无链降级", () => {
  it("已核验白名单 https 才给出可点主行动", () => {
    const href = shopCardHref(
      {
        id: "a",
        name: "Apple 重庆北城天街",
        external_url: "https://www.apple.com.cn/retail/paradisewalkchongqing",
      },
      isAllowedExternalUrl,
    );
    expect(href).toBe("https://www.apple.com.cn/retail/paradisewalkchongqing");
    expect(SHOP_CARD_ACTION_LABEL).toBe("去官网 / 小程序看看");
    expect(SHOP_CARD_ACTION_LABEL).not.toContain("薄名片");
  });

  it("未核验、mapdoor、javascript、http 都不能当主按钮", () => {
    const allow = isAllowedExternalUrl;
    expect(shopCardHref({ id: "b", name: "adidas", external_url: "https://mapdoor.com/cn/x" }, allow)).toBeNull();
    expect(shopCardHref({ id: "c", name: "evil", external_url: "javascript:alert(1)" }, allow)).toBeNull();
    expect(shopCardHref({ id: "d", name: "http", external_url: "http://mp.weixin.qq.com/x" }, allow)).toBeNull();
    expect(
      shopCardHref(
        {
          id: "e",
          name: "未核店",
          external_url: "https://evil.test/shop",
          mobile_entries: [{ platform: "wechat_mp", label: "微信搜：未核店", search_hint: "未核店", verified: false, url: "https://evil.test/shop" }],
        },
        allow,
      ),
    ).toBeNull();
  });

  it("无核验链只给搜索引导，不造 href", () => {
    const merchant = {
      id: "f",
      name: "COACH（旗舰店）",
      external_url: null,
      mobile_entries: [
        { platform: "wechat_mp", label: "微信搜：COACH", search_hint: "COACH", verified: false },
      ],
    };
    expect(shopCardHref(merchant, isAllowedExternalUrl)).toBeNull();
    expect(shopCardSearchHints(merchant)).toEqual(["微信搜：COACH"]);
  });
});

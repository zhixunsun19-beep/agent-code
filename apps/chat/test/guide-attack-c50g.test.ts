import { describe, expect, it } from "vitest";
import { isAllowedExternalUrl } from "../src/lib/external-url";
import { shopCardHref } from "../src/lib/shop-card";
import {
  loadGuideHistory,
  saveGuideHistory,
  sanitizeRestoredMerchants,
  type GuideStorageScope,
} from "../src/lib/guide-session";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key() {
      return null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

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

  it("篡改缓存把别人的已核验链接写进店卡，恢复后不可点", () => {
    const scope: GuideStorageScope = { mallId: "mall-1", visitorId: "visitor-aaaa" };
    const storage = memoryStorage();
    saveGuideHistory(storage, [
      {
        role: "assistant",
        content: "看看这家",
        merchants: [
          {
            id: "shop-stolen",
            name: "示例服装",
            external_url: "https://www.apple.com.cn/retail/ok",
            mobile_entries: [
              {
                platform: "app",
                label: "官方",
                search_hint: "示例服装",
                verified: true,
                url: "https://www.apple.com.cn/retail/ok",
              },
            ],
          },
        ],
      },
    ], scope);
    const restored = loadGuideHistory(storage, scope)[0]?.merchants?.[0];
    expect(restored).toBeTruthy();
    expect(shopCardHref(restored!, isAllowedExternalUrl)).toBeNull();
    const sanitized = sanitizeRestoredMerchants(restored ? [restored] : []);
    expect(sanitized[0]?.mobile_entries?.[0]?.verified).toBe(false);
    expect(sanitized[0]?.mobile_entries?.[0]?.url).toBeNull();
  });
});

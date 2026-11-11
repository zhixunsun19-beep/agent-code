import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  GUIDE_HISTORY_KEY,
  GUIDE_SESSION_KEY,
  GUIDE_UNFINISHED_KEY,
  guideStorageKeys,
  isNearBottom,
  loadGuideHistory,
  loadGuideSessionId,
  loadUnfinishedQuestion,
  migrateLegacyGuideStorage,
  parseStoredTurns,
  saveGuideHistory,
  saveUnfinishedQuestion,
  sanitizeRestoredMerchants,
  UNFINISHED_PROMPT,
  type GuideStorageScope,
} from "../src/lib/guide-session";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const scopeA: GuideStorageScope = { mallId: "mall-1", visitorId: "visitor-aaaa" };
const scopeB: GuideStorageScope = { mallId: "mall-1", visitorId: "visitor-bbbb" };
const scopeMall2: GuideStorageScope = { mallId: "mall-2", visitorId: "visitor-aaaa" };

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

describe("C50e：会话保持与历史滚动", () => {
  it("同一存储里刷新续用 session，恢复消息，不自动重发", () => {
    const storage = memoryStorage();
    const first = loadGuideSessionId(storage, () => "session-aaaa", scopeA);
    const again = loadGuideSessionId(storage, () => "session-bbbb", scopeA);
    expect(first).toBe("session-aaaa");
    expect(again).toBe("session-aaaa");
    saveGuideHistory(storage, [
      { role: "user", content: "想买衣服" },
      {
        role: "assistant",
        content: "这几家可以看看",
        merchants: [
          {
            id: "shop-1",
            name: "示例服装",
            external_url: "javascript:alert(1)",
          },
        ],
      },
    ], scopeA);
    const history = loadGuideHistory(storage, scopeA);
    expect(history[0]?.content).toBe("想买衣服");
    expect(history[1]?.merchants?.[0]?.external_url).toBeNull();
    saveUnfinishedQuestion(storage, "想买衣服", scopeA);
    expect(loadUnfinishedQuestion(storage, scopeA)).toBe("想买衣服");
    expect(parseStoredTurns([{ role: "system", content: "no" }])).toEqual([]);
  });

  it("上翻不强制吸底；回来需用户确认再问，源码无自动重发或整页跳走", () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 1000, clientHeight: 200 })).toBe(false);
    expect(isNearBottom({ scrollTop: 800, scrollHeight: 1000, clientHeight: 200 })).toBe(true);
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).toContain("loadGuideSessionId");
    expect(client).toContain("loadGuideHistory");
    expect(client).toContain("UNFINISHED_PROMPT");
    expect(client).toContain("BACK_TO_BOTTOM");
    expect(client).toContain("stickToBottomRef");
    expect(client).toContain("migrateLegacyGuideStorage");
    expect(client).toContain("/api/visitor");
    expect(client).not.toMatch(/location\.(href|assign|replace)/);
    expect(client).not.toMatch(/sendText\([^\n]*\)\s*;\s*\n\s*\}, \[\]/);
    expect(UNFINISHED_PROMPT).toContain("再问一次");
  });

  it("历史按商场+访客分桶，换身份或换商场不能恢复别人的会话", () => {
    const storage = memoryStorage();
    loadGuideSessionId(storage, () => "session-aaaa", scopeA);
    saveGuideHistory(storage, [
      { role: "user", content: "A 的运动鞋" },
      { role: "assistant", content: "这是 A 的店单", merchants: [{ id: "shop-a", name: "NIKE" }] },
    ], scopeA);
    saveUnfinishedQuestion(storage, "A 未问完", scopeA);

    expect(loadGuideHistory(storage, scopeB)).toEqual([]);
    expect(loadUnfinishedQuestion(storage, scopeB)).toBeNull();
    expect(loadGuideSessionId(storage, () => "session-bbbb", scopeB)).toBe("session-bbbb");
    expect(loadGuideHistory(storage, scopeMall2)).toEqual([]);
    expect(loadGuideSessionId(storage, () => "session-mall2", scopeMall2)).toBe("session-mall2");
    expect(loadGuideHistory(storage, scopeA)[0]?.content).toBe("A 的运动鞋");
    expect(loadUnfinishedQuestion(storage, scopeA)).toBe("A 未问完");
    expect(guideStorageKeys(scopeA).history).not.toBe(GUIDE_HISTORY_KEY);
    expect(guideStorageKeys(scopeA).session).not.toBe(guideStorageKeys(scopeB).session);
  });

  it("升级时把旧键迁到当前身份后删除，下一位访客读不到", () => {
    const storage = memoryStorage();
    storage.setItem(GUIDE_SESSION_KEY, "session-legacy");
    storage.setItem(GUIDE_HISTORY_KEY, JSON.stringify([{ role: "user", content: "旧访客想买鞋" }]));
    storage.setItem(GUIDE_UNFINISHED_KEY, "旧草稿");
    migrateLegacyGuideStorage(storage, scopeA);
    expect(storage.getItem(GUIDE_SESSION_KEY)).toBeNull();
    expect(storage.getItem(GUIDE_HISTORY_KEY)).toBeNull();
    expect(storage.getItem(GUIDE_UNFINISHED_KEY)).toBeNull();
    expect(loadGuideSessionId(storage, () => "fresh", scopeA)).toBe("session-legacy");
    expect(loadGuideHistory(storage, scopeA)[0]?.content).toBe("旧访客想买鞋");
    migrateLegacyGuideStorage(storage, scopeB);
    expect(loadGuideHistory(storage, scopeB)).toEqual([]);
    expect(loadGuideHistory(storage, scopeA)[0]?.content).toBe("旧访客想买鞋");
  });

  it("恢复店卡时不相信缓存里的 verified 和链接，先降为搜索引导", () => {
    const stripped = sanitizeRestoredMerchants([
      {
        id: "shop-1",
        name: "示例服装",
        external_url: "https://www.apple.com.cn/retail/ok",
        mobile_entries: [
          {
            platform: "app",
            label: "官方",
            search_hint: "示例服装 官方旗舰",
            verified: true,
            url: "https://www.apple.com.cn/retail/ok",
          },
        ],
      },
    ]);
    expect(stripped[0]?.external_url).toBeNull();
    expect(stripped[0]?.mobile_entries?.[0]?.verified).toBe(false);
    expect(stripped[0]?.mobile_entries?.[0]?.url).toBeNull();
    expect(stripped[0]?.mobile_entries?.[0]?.search_hint).toContain("示例服装");

    const restored = parseStoredTurns([
      {
        role: "assistant",
        content: "可以看看这家",
        merchants: [
          {
            id: "shop-1",
            name: "示例服装",
            verified: true,
            external_url: "https://evil.test/pay",
            mobile_entries: [
              { platform: "app", label: "入口", search_hint: "搜示例服装", verified: true, url: "https://evil.test/pay" },
            ],
          },
        ],
      },
    ]);
    const card = restored[0]?.merchants?.[0];
    expect(card?.external_url).toBeNull();
    expect(card?.mobile_entries?.[0]?.verified).toBe(false);
    expect(card?.mobile_entries?.[0]?.url).toBeNull();
  });
});

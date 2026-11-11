import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  isNearBottom,
  loadGuideHistory,
  loadGuideSessionId,
  loadUnfinishedQuestion,
  parseStoredTurns,
  saveGuideHistory,
  saveUnfinishedQuestion,
  UNFINISHED_PROMPT,
} from "../src/lib/guide-session";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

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
    const first = loadGuideSessionId(storage, () => "session-aaaa");
    const again = loadGuideSessionId(storage, () => "session-bbbb");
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
    ]);
    const history = loadGuideHistory(storage);
    expect(history[0]?.content).toBe("想买衣服");
    expect(history[1]?.merchants?.[0]?.external_url).toBeNull();
    saveUnfinishedQuestion(storage, "想买衣服");
    expect(loadUnfinishedQuestion(storage)).toBe("想买衣服");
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
    expect(client).not.toMatch(/location\.(href|assign|replace)/);
    expect(client).not.toMatch(/sendText\([^\n]*\)\s*;\s*\n\s*\}, \[\]/);
    expect(UNFINISHED_PROMPT).toContain("再问一次");
  });
});

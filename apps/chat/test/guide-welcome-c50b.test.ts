import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CONTINUE_HINT,
  EMPTY_GREETING,
  EMPTY_SUGGESTIONS,
  GUIDE_TAGLINE,
  shouldShowEmptySuggestions,
} from "../src/lib/guide-welcome";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("C50b：欢迎、建议与真实身份", () => {
  it("未就绪或已有回顾时不先闪空态建议", () => {
    expect(shouldShowEmptySuggestions({ ready: false, hasTurns: false })).toBe(false);
    expect(shouldShowEmptySuggestions({ ready: true, hasTurns: true })).toBe(false);
    expect(shouldShowEmptySuggestions({ ready: true, hasTurns: false })).toBe(true);
    expect(EMPTY_GREETING).toBe("今天想找什么？");
    expect(EMPTY_SUGGESTIONS).toEqual(["有什么店", "想买衣服", "运动品牌", "怎么走"]);
    expect(GUIDE_TAGLINE).toBe("只查店，不替你下单");
    expect(CONTINUE_HINT).toBe("继续问");
  });

  it("顶栏与空态文案不含伪称连接或内部词，建议可点发出", () => {
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).toContain("GUIDE_TAGLINE");
    expect(client).toContain("已经带上你扫码的那家店");
    expect(client).toContain("EMPTY_SUGGESTIONS");
    expect(client).toContain("shouldShowEmptySuggestions");
    expect(client).toContain("sendText(suggestion)");
    expect(client).toContain("CONTINUE_HINT");
    expect(client).not.toMatch(/个人 Agent 已连接|个人 Agent\s*↔|薄名片/);
    expect(client).not.toContain("正在准备匿名编号");
  });
});

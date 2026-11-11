import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ASKING_STATUS,
  canAcceptSend,
  draftAfterUnlock,
  FAILED_STATUS,
  GUIDE_WAIT_TIMEOUT_MS,
  isStaleGuideResponse,
  nextCooldownUntil,
  RETRY_LABEL,
  shouldBlockEnter,
} from "../src/lib/guide-send";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("C50d：发送锁、组字与失败重试", () => {
  it("进行中或冷却中不接受发送，失败后可重试", () => {
    expect(canAcceptSend({ status: "ready", cooldownUntil: 0, now: 100 })).toBe(true);
    expect(canAcceptSend({ status: "sending", cooldownUntil: 0, now: 100 })).toBe(false);
    expect(canAcceptSend({ status: "failed", cooldownUntil: 0, now: 100 })).toBe(true);
    expect(canAcceptSend({ status: "failed", cooldownUntil: 200, now: 100 })).toBe(false);
    expect(nextCooldownUntil(429, 1000)).toBe(3000);
    expect(nextCooldownUntil(502, 1000)).toBe(0);
  });

  it("组字过程中回车不提交；页面有重试而无停止钮", () => {
    expect(shouldBlockEnter({ key: "Enter", isComposing: true })).toBe(true);
    expect(shouldBlockEnter({ key: "Enter", isComposing: false })).toBe(false);
    expect(shouldBlockEnter({ key: "a", isComposing: true })).toBe(false);
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).toContain("ASKING_STATUS");
    expect(client).toContain("FAILED_STATUS");
    expect(client).toContain("RETRY_LABEL");
    expect(client).toContain("sendLockRef");
    expect(client).toContain("{ retry: true }");
    expect(client).toContain("isComposing");
    expect(client).not.toMatch(/停止|abort|rejected_tools|session 哈希/);
    expect(ASKING_STATUS).toBe("正在问商场…");
    expect(FAILED_STATUS).toBe("这轮没问到");
    expect(RETRY_LABEL).toBe("再试一次");
  });

  it("等待超过上限后应视为失败可重试；迟到回复按请求编号丢弃，已改草稿不被回填覆盖", () => {
    expect(GUIDE_WAIT_TIMEOUT_MS).toBe(20_000);
    expect(isStaleGuideResponse({ requestId: 2, activeRequestId: 2 })).toBe(false);
    expect(isStaleGuideResponse({ requestId: 1, activeRequestId: 2 })).toBe(true);
    expect(isStaleGuideResponse({ requestId: 1, activeRequestId: 0 })).toBe(true);
    expect(draftAfterUnlock("", "想买运动鞋")).toBe("想买运动鞋");
    expect(draftAfterUnlock("再问问咖啡", "想买运动鞋")).toBe("再问问咖啡");
    const client = readFileSync(join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).toContain("GUIDE_WAIT_TIMEOUT_MS");
    expect(client).toContain("isStaleGuideResponse");
    expect(client).toContain("requestIdRef");
    expect(client).toContain("draftAfterUnlock");
  });
});

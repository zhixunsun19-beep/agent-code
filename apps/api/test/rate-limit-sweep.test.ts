import { describe, expect, it } from "vitest";

import { createRateLimiter } from "../src/external-rate-limit";

describe("createRateLimiter 清理过期 key", () => {
  it("过了窗口，只来过一次的旧 IP 键会被清掉；窗口内的保留", () => {
    let t = 0;
    const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
    for (let i = 0; i < 100; i++) rl.tryConsume(`ip-${i}`);
    expect(rl.size()).toBe(100);

    t = 500;
    rl.tryConsume("fresh");
    expect(rl.size()).toBe(101); // 还没到一个窗口，不清

    t = 1200; // 旧的 100 个已过期，fresh（start=500）还在窗口内
    rl.tryConsume("another");
    expect(rl.size()).toBe(2); // fresh + another
  });

  it("清理不影响限速语义：超限仍 429，过窗口后恢复", () => {
    let t = 0;
    const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
    expect(rl.tryConsume("a")).toBe(true);
    expect(rl.tryConsume("a")).toBe(true);
    expect(rl.tryConsume("a")).toBe(false);
    t = 1000;
    expect(rl.tryConsume("a")).toBe(true);
  });

  it("大量不同 IP 持续来：内存不会无限涨", () => {
    let t = 0;
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: () => t });
    for (let sec = 0; sec < 50; sec++) {
      t = sec * 1000;
      for (let i = 0; i < 200; i++) rl.tryConsume(`ip-${sec}-${i}`);
    }
    expect(rl.size()).toBeLessThanOrEqual(400);
  });
});

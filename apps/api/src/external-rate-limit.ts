/**
 * 每个凭证每分钟最多 N 次（默认 60）。内存计数，可注入 clock / limit 方便测试。
 */

export type RateLimitClock = () => number;

export type RateLimitOptions = {
  /** 每窗口最大次数，默认 60 */
  limit?: number;
  /** 窗口长度毫秒，默认 60_000 */
  windowMs?: number;
  /** 可注入的「现在」毫秒时间戳 */
  now?: RateLimitClock;
};

type Bucket = {
  /** 窗口起点 */
  windowStart: number;
  count: number;
};

export type RateLimiter = {
  /** 是否允许本次调用；超限返回 false */
  tryConsume: (key: string) => boolean;
  /** 测试用：清空计数 */
  reset: () => void;
};

export function createRateLimiter(options: RateLimitOptions = {}): RateLimiter {
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, Bucket>();

  return {
    tryConsume(key: string): boolean {
      const t = now();
      const existing = buckets.get(key);

      if (!existing || t - existing.windowStart >= windowMs) {
        buckets.set(key, { windowStart: t, count: 1 });
        return true;
      }

      if (existing.count >= limit) {
        return false;
      }

      existing.count += 1;
      return true;
    },
    reset() {
      buckets.clear();
    },
  };
}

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
  /** 当前还记着多少个 key（用来确认过期的 key 会被清掉） */
  size: () => number;
};

export function createRateLimiter(options: RateLimitOptions = {}): RateLimiter {
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, Bucket>();
  // 过期 key 的清理：按真实 IP 分桶后 key 会越来越多，不清就是内存只增不减。
  // 每过一个窗口，顺手把已过期的桶删掉（摊销到 tryConsume 里，不需要定时器）。
  let lastSweep = now();

  function sweep(t: number) {
    if (t - lastSweep < windowMs) {
      return;
    }
    lastSweep = t;
    for (const [key, bucket] of buckets) {
      if (t - bucket.windowStart >= windowMs) {
        buckets.delete(key);
      }
    }
  }

  return {
    tryConsume(key: string): boolean {
      const t = now();
      sweep(t);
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
    size() {
      return buckets.size;
    },
  };
}

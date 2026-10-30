/**
 * C38c：店主口令 / 运营 token 校验失败按客户端键限速。
 * 成功清零；超限 429，响应体与口令错误相同，不泄露店是否存在。
 */

export type AuthFailClock = () => number;

export type AuthFailLimiter = {
  isLimited: (key: string) => boolean;
  recordFailure: (key: string) => boolean;
  clear: (key: string) => void;
  reset: () => void;
};

export type AuthFailOptions = {
  limit?: number;
  windowMs?: number;
  now?: AuthFailClock;
};

type Bucket = { windowStart: number; count: number };

export function createAuthFailLimiter(options: AuthFailOptions = {}): AuthFailLimiter {
  const limit = Math.max(1, options.limit ?? 8);
  const windowMs = Math.max(100, options.windowMs ?? 600_000);
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, Bucket>();

  function current(key: string, t: number): Bucket | undefined {
    const existing = buckets.get(key);
    if (!existing) return undefined;
    if (t - existing.windowStart >= windowMs) {
      buckets.delete(key);
      return undefined;
    }
    return existing;
  }

  return {
    isLimited(key: string): boolean {
      const bucket = current(key, now());
      return Boolean(bucket && bucket.count >= limit);
    },
    recordFailure(key: string): boolean {
      const t = now();
      const existing = current(key, t);
      if (!existing) {
        buckets.set(key, { windowStart: t, count: 1 });
        return 1 >= limit;
      }
      existing.count += 1;
      return existing.count >= limit;
    },
    clear(key: string): void {
      buckets.delete(key);
    },
    reset(): void {
      buckets.clear();
    },
  };
}

export const AUTH_FAIL_BODY = { error: "unauthorized" } as const;

export function authFailKey(parts: { prefix?: string; ip: string; target: string }): string {
  return `${parts.prefix ?? ""}:${parts.ip}:${parts.target}`;
}

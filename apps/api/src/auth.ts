import { createHash, timingSafeEqual } from "node:crypto";

/** 先压成定长摘要，这样长度不同的字符串也能安全比较，且不泄露长度信息 */
function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** 从 `Authorization: Bearer <token>` 里取出 token；格式不对返回 undefined */
export function extractBearerToken(header: string | undefined): string | undefined {
  if (!header) {
    return undefined;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

/**
 * 校验管理员 token。
 *
 * `expected` 为空（环境变量没配）时一律不通过 —— 绝不允许"没设置就谁都能进"。
 */
export function isAdminTokenValid(received: string | undefined, expected: string): boolean {
  if (!expected || !received) {
    return false;
  }

  return timingSafeEqual(digest(received), digest(expected));
}

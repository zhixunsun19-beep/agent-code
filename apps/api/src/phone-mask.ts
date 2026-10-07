/**
 * 把入参里像手机号的字段打码后再写日志。
 * 11 位国内手机号 → 前 3 + **** + 后 4；其它长数字串保守处理。
 */

const MOBILE_PATTERN = /(?<!\d)(1\d{2})\d{4}(\d{4})(?!\d)/g;

function maskString(value: string): string {
  return value.replace(MOBILE_PATTERN, "$1****$2");
}

export function maskPhonesInValue(value: unknown): unknown {
  if (typeof value === "string") {
    return maskString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => maskPhonesInValue(item));
  }

  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out[key] = maskPhonesInValue(child);
    }
    return out;
  }

  return value;
}

/**
 * C24b：后台上传图片的服务器校验。
 *
 * 只接受浏览器压缩后的 `data:image/jpeg;base64,` 或 `data:image/webp;base64,`，base64 必须合法，
 * 总长 ≤ 400000 字符（约 300KB 图片）。**不接受 svg**（可以藏脚本）、`javascript:`、外链网址。
 */
export const IMAGE_DATA_URL_MAX_LENGTH = 400_000;

const ALLOWED_PREFIXES = ["data:image/jpeg;base64,", "data:image/webp;base64,"] as const;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/;
const IMAGE_COLOR = /^#[0-9a-f]{6}$/;

export function isValidImageDataUrl(value: string): boolean {
  if (value.length > IMAGE_DATA_URL_MAX_LENGTH) {
    return false;
  }

  const prefix = ALLOWED_PREFIXES.find((entry) => value.startsWith(entry));
  if (!prefix) {
    return false;
  }

  const body = value.slice(prefix.length);
  return body.length > 0 && body.length % 4 === 0 && BASE64_BODY.test(body);
}

/** 主色只认小写 `#rrggbb`（和数据库 CHECK 一致） */
export function isValidImageColor(value: string): boolean {
  return IMAGE_COLOR.test(value);
}

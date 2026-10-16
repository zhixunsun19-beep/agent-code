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
  if (!(body.length > 0 && body.length % 4 === 0 && BASE64_BODY.test(body))) {
    return false;
  }

  // 再看文件头（magic bytes）：防止把 svg / html 改个前缀冒充图片
  const head = Buffer.from(body.slice(0, 24), "base64");
  if (prefix === "data:image/jpeg;base64,") {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  return (
    head.length >= 12 &&
    head.toString("latin1", 0, 4) === "RIFF" &&
    head.toString("latin1", 8, 12) === "WEBP"
  );
}

/** 主色只认小写 `#rrggbb`（和数据库 CHECK 一致） */
export function isValidImageColor(value: string): boolean {
  return IMAGE_COLOR.test(value);
}

/**
 * C26a：店铺 Logo 专用校验（和菜品图 `isValidImageDataUrl` 分开写，旧的不放宽）。
 *
 * 只收 `data:image/png|jpeg|webp;base64,`；base64 合法；文件开头字节必须和声明的类型一致；
 * 总长 ≤ 400000 字符。**不收 svg**、`javascript:`、外链。
 */
const LOGO_PREFIXES = [
  "data:image/png;base64,",
  "data:image/jpeg;base64,",
  "data:image/webp;base64,",
] as const;

export function isValidLogoDataUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > IMAGE_DATA_URL_MAX_LENGTH) {
    return false;
  }

  const prefix = LOGO_PREFIXES.find((entry) => value.startsWith(entry));
  if (!prefix) {
    return false;
  }

  const body = value.slice(prefix.length);
  if (!(body.length > 0 && body.length % 4 === 0 && BASE64_BODY.test(body))) {
    return false;
  }

  const head = Buffer.from(body.slice(0, 24), "base64");
  if (prefix === "data:image/png;base64,") {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return head.length >= 8 && png.every((byte, i) => head[i] === byte);
  }
  if (prefix === "data:image/jpeg;base64,") {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  return (
    head.length >= 12 &&
    head.toString("latin1", 0, 4) === "RIFF" &&
    head.toString("latin1", 8, 12) === "WEBP"
  );
}

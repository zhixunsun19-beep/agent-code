/**
 * 改编自 vercel/chatbot 的会话识别思路，已修改：匿名随机编号，不注册、不收姓名。
 */
export const VISITOR_COOKIE = "visitor_id";
export const VISITOR_STORAGE_KEY = "visitor_id";
export const VISITOR_COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 10;

export function isVisitorIdShape(value: string | undefined | null): boolean {
  if (!value) return false;
  return /^[A-Za-z0-9_-]{32,64}$/.test(value);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newVisitorId(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

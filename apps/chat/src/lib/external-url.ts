/**
 * 和后端域名白名单对齐：只允许微信 / 抖音 / 美团 / 淘宝 / 天猫的 https。
 * javascript:、data:、别的网站都不能点。
 */
const MINIAPP_DOMAINS = [
  "weixin.qq.com",
  "wxaurl.cn",
  "douyin.com",
  "iesdouyin.com",
  "meituan.com",
  "taobao.com",
  "tb.cn",
  "tmall.com",
] as const;

export function isAllowedExternalUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== "443") return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || /^[0-9.]+$/.test(host)) return false;
    return MINIAPP_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

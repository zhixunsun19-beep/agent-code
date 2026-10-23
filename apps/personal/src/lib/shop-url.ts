/**
 * 和后端 MINIAPP_DOMAIN_ALLOWLIST 对齐：只有这些官方域名的 https 才能变成可点链接。
 * 微信 / 抖音 / 美团 / 淘宝 / 天猫。没有核实过的入口只显示文字。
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

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (/^[0-9.]+$/.test(host)) return true;
  return false;
}

export function isAllowlistedShopUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== "443") return false;
  if (isPrivateHost(parsed.hostname)) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  return MINIAPP_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * 手机入口域名白名单。API、个人页、聊天页共用这一份。
 * 微信/抖音/美团/淘宝/天猫 + Phase24 补核打开过的品牌官网/地图 https + 演示 host。
 * host 等于名单，或是其子域名。无核实 URL 不编链接。
 */
export const MINIAPP_DOMAIN_ALLOWLIST = [
  "weixin.qq.com",
  "wxaurl.cn",
  "douyin.com",
  "iesdouyin.com",
  "meituan.com",
  "taobao.com",
  "tb.cn",
  "tmall.com",
  /** C38b：补核表 6 条已打开 https 的注册域（不要扩到未打开的镜像站） */
  "apple.com.cn",
  "muji.com.cn",
  "amap.com",
  "harmay.com",
  "alexanderwang.com",
  "americanvintage-store.com",
  /** C38e：演示假链专用，禁止拿来冒充实店 deep link */
  "example.com",
] as const;

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (host.includes(":")) {
    return (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80") ||
      host.startsWith("::ffff:")
    );
  }
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  return false;
}

/** 可点的官方链接。javascript:、http、内网、白名单外一律否。 */
export function isAllowlistedMiniappUrl(
  value: unknown,
  allowlist: readonly string[] = MINIAPP_DOMAIN_ALLOWLIST,
): value is string {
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
  if (isPrivateOrLocalHost(parsed.hostname)) return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  return allowlist.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

import type { NextConfig } from "next";

/**
 * 把 /api/:path* 转发到后端，浏览器只请求同源的 /api/...。
 * 这样后端不用加任何跨域设置。
 * C21f：proxyTimeout 65s，大于服务端整轮 50s，保证 JSON 错误体能先到。
 */
const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:4000";

/** 与 apps/api/src/assistant/timeouts.ts 的 ASSISTANT_PROXY_TIMEOUT_MS 保持一致 */
export const ASSISTANT_PROXY_TIMEOUT_MS = 65_000;

const nextConfig: NextConfig = {
  experimental: {
    proxyTimeout: ASSISTANT_PROXY_TIMEOUT_MS,
  },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${apiBaseUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;

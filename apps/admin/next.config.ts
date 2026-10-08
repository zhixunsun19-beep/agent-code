import type { NextConfig } from "next";

/**
 * 把 /api/:path* 转发到后端，浏览器只请求同源的 /api/...。
 * 这样后端不用加任何跨域设置。
 * C21f：与 web 一致，转发超时 65 秒。
 */
const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  experimental: {
    proxyTimeout: 65_000,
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

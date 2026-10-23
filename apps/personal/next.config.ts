import type { NextConfig } from "next";

const apiBaseUrl = process.env.API_BASE_URL ?? "http://localhost:4000";

/** 与助理转发一致：大于服务端整轮 50s */
const PROXY_TIMEOUT_MS = 65_000;

const nextConfig: NextConfig = {
  transpilePackages: ["@agent-code/shared"],
  devIndicators: false,
  experimental: {
    proxyTimeout: PROXY_TIMEOUT_MS,
  },
  async rewrites() {
    return [
      {
        source: "/.well-known/agent-card.json",
        destination: `${apiBaseUrl}/.well-known/agent-card.json`,
      },
      {
        source: "/api/:path*",
        destination: `${apiBaseUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;

/**
 * 改编自 vercel/chatbot，已修改：去掉 Vercel 专属依赖与登录，只保留聊天界面。
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@agent-code/shared"],
  poweredByHeader: false,
};

export default nextConfig;

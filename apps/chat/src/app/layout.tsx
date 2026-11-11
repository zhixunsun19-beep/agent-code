/**
 * 改编自 vercel/chatbot，已修改：去掉登录与用户菜单。
 */
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "商场导览聊天",
  description: "匿名逛店问答，不登录",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="h-[100dvh] overflow-hidden bg-[#f7f5f2] text-zinc-900">{children}</body>
    </html>
  );
}

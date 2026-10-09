import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "至洵的 Agent",
  description: "只属于至洵的个人 Agent",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="bg-neutral-50 text-neutral-900">{children}</body>
    </html>
  );
}

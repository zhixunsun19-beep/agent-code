import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Code · admin",
  description: "Agent Code merchant admin app",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}

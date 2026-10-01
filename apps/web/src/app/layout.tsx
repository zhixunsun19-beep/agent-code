import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Code · web",
  description: "Agent Code user web app",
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

import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CipherVault · 私有零知识密码库",
  description: "端到端零知识加密的个人密码保险库：PBKDF2 60 万次派生 + AES-256-GCM 整库加密。",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#070b14",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="flex min-h-full flex-col bg-[#070b14] text-slate-100">{children}</body>
    </html>
  );
}

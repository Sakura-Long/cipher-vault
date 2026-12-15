import type { Metadata, Viewport } from "next";
import { NativePlatformBootstrap } from "@/components/native-bootstrap";
import { ServiceWorkerRegister } from "@/components/service-worker-register";
import "./globals.css";

export const metadata: Metadata = {
  title: "CipherVault · 私有零知识密码库",
  description:
    "本地优先的零知识加密密码保险库：PBKDF2 60 万次派生 + AES-256-GCM 整库加密，支持离线使用与 .cvault 密文接力。",
  applicationName: "CipherVault",
  manifest: "/manifest.webmanifest",
  robots: { index: false, follow: false },
  appleWebApp: {
    capable: true,
    title: "CipherVault",
    statusBarStyle: "black-translucent",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#070b14",
  colorScheme: "dark",
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="flex min-h-full flex-col bg-[#070b14] text-slate-100">
        <NativePlatformBootstrap />
        <ServiceWorkerRegister />
        {children}
      </body>
    </html>
  );
}

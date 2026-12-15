"use client";

import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";

/**
 * Applies native Capacitor chrome integration (StatusBar) on Android/iOS only.
 * On the web/Electron this component does nothing.
 */
export function NativePlatformBootstrap() {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let cancelled = false;
    void (async () => {
      try {
        const { StatusBar, Style } = await import("@capacitor/status-bar");
        if (cancelled) return;
        await StatusBar.setOverlaysWebView({ overlay: false });
        await StatusBar.setStyle({ style: Style.Dark });
        await StatusBar.setBackgroundColor({ color: "#070b14" });
      } catch {
        // StatusBar integration is best-effort; the web UI stays fully usable without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}

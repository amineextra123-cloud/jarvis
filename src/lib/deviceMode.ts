import { useEffect, useState } from "react";

export type DeviceEdition = "phone" | "tablet" | "pc";
export type DevicePreference = "auto" | DeviceEdition;

export function detectDeviceEdition(
  width: number,
  height: number,
  userAgent = "",
  coarsePointer = false,
  maxTouchPoints = 0
): DeviceEdition {
  const w = Math.max(1, Number.isFinite(width) ? width : 1280);
  const h = Math.max(1, Number.isFinite(height) ? height : 800);
  const ua = String(userAgent || "").toLowerCase();

  // Explicit mobile phone widths always render the Phone Edition so layout never crushes
  if (w < 768) {
    return "phone";
  }

  const isPhoneUa =
    /(?:iphone|ipod|windows phone|blackberry|opera mini|mobile)/i.test(ua) &&
    !/ipad|tablet/i.test(ua);
  if (isPhoneUa && Math.min(w, h) < 600) {
    return "phone";
  }

  const isTabletUa = /ipad|tablet|playbook|silk|(?:android(?!.*mobile))/i.test(ua);
  const hasTouch = coarsePointer || maxTouchPoints > 0;

  if (w < 1180 && (isTabletUa || hasTouch || w < 1060)) {
    return "tablet";
  }

  if (isTabletUa && w <= 1380) {
    return "tablet";
  }

  return "pc";
}

function readBrowserMetrics(): {
  width: number;
  height: number;
  ua: string;
  coarse: boolean;
  touchPoints: number;
} {
  if (typeof window === "undefined") {
    return { width: 1440, height: 900, ua: "", coarse: false, touchPoints: 0 };
  }
  const coarse = Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
  return {
    width: window.innerWidth || document.documentElement?.clientWidth || 1440,
    height: window.innerHeight || document.documentElement?.clientHeight || 900,
    ua: typeof navigator !== "undefined" ? navigator.userAgent || "" : "",
    coarse,
    touchPoints: typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0,
  };
}

export function useDeviceEdition(preference: DevicePreference = "auto") {
  const [detected, setDetected] = useState<DeviceEdition>(() => {
    const m = readBrowserMetrics();
    return detectDeviceEdition(m.width, m.height, m.ua, m.coarse, m.touchPoints);
  });
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => {
    const m = readBrowserMetrics();
    return { width: m.width, height: m.height };
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => {
      const m = readBrowserMetrics();
      setViewport({ width: m.width, height: m.height });
      setDetected(detectDeviceEdition(m.width, m.height, m.ua, m.coarse, m.touchPoints));
    };
    sync();
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
    };
  }, []);

  const edition: DeviceEdition =
    preference === "phone" || preference === "tablet" || preference === "pc" ? preference : detected;

  return { edition, detected, viewport };
}

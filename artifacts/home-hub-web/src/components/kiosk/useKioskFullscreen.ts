import { useCallback, useEffect, useRef } from "react";

/** True when this page was opened as the installed "Wall Screen" app, or on a touch screen. */
function looksLikeTheWallTablet(): boolean {
  if (typeof window === "undefined") return false;
  const installed = window.matchMedia("(display-mode: standalone)").matches
    || window.matchMedia("(display-mode: minimal-ui)").matches
    || new URLSearchParams(window.location.search).get("app") === "wall";
  return installed || window.matchMedia("(pointer: coarse)").matches;
}

/**
 * Hides Android's status bar and Chrome's own bars when the installed app
 * didn't open full screen (installed before the manifest asked for it, or a
 * browser that ignores `display: fullscreen`). Browsers only allow full
 * screen from a tap, so this returns a function for the screen's pointerdown;
 * it asks once, and again after the screen was left (another app, the screen
 * going off) or someone swiped out of full screen.
 *
 * Off on a parent's computer (`enabled` false when signed in to the app).
 * Exit is a normal page load, which leaves full screen on its own.
 */
export function useKioskFullscreen(enabled: boolean): () => void {
  const armed = useRef(true);
  useEffect(() => {
    const rearm = () => { if (document.visibilityState === "visible" && !document.fullscreenElement) armed.current = true; };
    document.addEventListener("visibilitychange", rearm);
    document.addEventListener("fullscreenchange", rearm);
    return () => {
      document.removeEventListener("visibilitychange", rearm);
      document.removeEventListener("fullscreenchange", rearm);
    };
  }, []);
  return useCallback(() => {
    if (!enabled || !armed.current) return;
    armed.current = false;
    if (!document.fullscreenEnabled || document.fullscreenElement) return;
    if (window.matchMedia("(display-mode: fullscreen)").matches) return;
    if (!looksLikeTheWallTablet()) return;
    // Refused (no permission, an iframe…): nothing to do; the next visit asks again.
    void document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => undefined);
  }, [enabled]);
}

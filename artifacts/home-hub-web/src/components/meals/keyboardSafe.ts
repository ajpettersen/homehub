import { useEffect, useState, type CSSProperties } from "react";

/**
 * Keeps a centred dialog inside the part of the screen the on-screen keyboard
 * leaves. The page asks browsers to shrink the layout for the keyboard
 * (`interactive-widget=resizes-content` in index.html), but some (Safari, some
 * Android WebViews such as Fully Kiosk) only shrink the visual viewport, and
 * the keyboard then covers the lower half of the dialog. While that happens
 * this centres the dialog in what is visible and caps its height to fit.
 */
export function useKeyboardSafeStyle(active: boolean): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) { setStyle(undefined); return; }
    const update = () => {
      const covered = window.innerHeight - viewport.height;
      // Under ~120 px is browser chrome or zoom, not a keyboard.
      if (covered < 120) { setStyle(undefined); return; }
      setStyle({ top: viewport.offsetTop + viewport.height / 2, maxHeight: Math.max(240, viewport.height - 16) });
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active]);
  return style;
}

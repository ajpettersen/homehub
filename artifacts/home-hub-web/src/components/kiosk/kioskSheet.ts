import { useEffect, useRef } from "react";

// Shared by the wall screen's sheets (Sports news): where they're drawn and
// closing them after a while. A sheet goes into the wall screen's own element
// (not <body>), at the ordinary sheet layer (z-40), so a ringing timer, the PIN
// pad and the bus countdown still come up over it. (Inside a frosted card it
// couldn't be fixed to the screen: backdrop-filter traps fixed children.)

/** Where wall-screen sheets go: the wall screen's own element, else <body>. */
export function kioskSheetRoot(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-kiosk-root]") ?? document.body;
}

/** Calls `onClose` after `ms`, counted from when the sheet opened (a parent redrawing doesn't restart it). */
export function useCloseAfter(onClose: () => void, ms: number) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const timer = window.setTimeout(() => latest.current(), ms);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") latest.current(); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearTimeout(timer); window.removeEventListener("keydown", onKey); };
  }, [ms]);
}

import { useLayoutEffect, useSyncExternalStore } from "react";
import { kioskPinPadOpen, openPinPad, subscribePinPads } from "@/lib/kioskPinPads";

/**
 * Call at the top of every wall-screen PIN pad (anything with a digit
 * keypad). While it's mounted the wake listener is paused (lib/kioskPinPads.ts);
 * it resumes when the pad unmounts, however it closes (Enter, Cancel, idle,
 * a lockout that closes it, a tab switch). A layout effect, so it's paused
 * before the pad is painted and can take a tap. `test:kiosk-pin-pads` fails
 * if a kiosk file draws a keypad without it.
 */
export function useKioskPinPad(): void {
  useLayoutEffect(() => openPinPad(), []);
}

/** Whether any PIN pad is open (the page, for the wake listener's `busy`). */
export function useAnyKioskPinPad(): boolean {
  return useSyncExternalStore(subscribePinPads, kioskPinPadOpen, kioskPinPadOpen);
}

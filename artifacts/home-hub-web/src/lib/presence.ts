/**
 * Whether someone is actually at this screen (coordinator's call,
 * 2026-12-24): Home's "seen means read" needs the page visible and focused,
 * and a touch, key, click or scroll on it in the last minute or so. A
 * computer left on Home otherwise archives a cold cabin nobody saw. Tapping
 * the check or opening an item still reads it at once.
 */

/** A touch this recent counts as someone here. */
export const PRESENCE_MS = 60_000;

export function someoneIsHere(state: { visible: boolean; focused: boolean; lastInteractionAt: number | null; now: number }): boolean {
  return state.visible && state.focused && state.lastInteractionAt !== null && state.now - state.lastInteractionAt <= PRESENCE_MS;
}

let lastInteractionAt: number | null = null;
let listening = false;

/** Starts noting touches, keys, clicks and scrolls on this page (once). */
export function watchPresence(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const note = () => { lastInteractionAt = Date.now(); };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const) {
    window.addEventListener(type, note, { passive: true, capture: true });
  }
}

/** Someone is at this screen right now. */
export function isSomeoneHere(): boolean {
  if (typeof document === "undefined") return false;
  return someoneIsHere({
    visible: document.visibilityState === "visible",
    focused: document.hasFocus(),
    lastInteractionAt,
    now: Date.now(),
  });
}

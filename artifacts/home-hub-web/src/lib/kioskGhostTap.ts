// The ghost tap after pairing (the family's survey, 2026-12-15): the finger
// that tapped "Pair" (or "Use my HomeHub sign-in") is still on the glass when
// Home appears under it, and the touch's late click lands on whatever tile is
// there now. For a moment after the screen changes, taps are swallowed before
// anything sees them (capture phase on the document).

export const GHOST_TAP_MS = 700;

/** Swallow clicks and pointer-ups on `doc` for `ms`; returns a function that stops early. */
export function swallowGhostTaps(doc: Pick<Document, "addEventListener" | "removeEventListener">, ms = GHOST_TAP_MS, now: () => number = () => Date.now()): () => void {
  const until = now() + ms;
  const stop = (event: Event) => {
    if (now() > until) { done(); return; }
    event.preventDefault();
    event.stopPropagation();
  };
  const types = ["click", "pointerup", "mouseup", "touchend"] as const;
  const done = () => { for (const type of types) doc.removeEventListener(type, stop, true); };
  for (const type of types) doc.addEventListener(type, stop, true);
  const timer = setTimeout(done, ms + 50);
  return () => { clearTimeout(timer); done(); };
}

// The wall screen ticker's crawl (components/kiosk/KioskTicker.tsx): the
// numbers only, so they can be tested without a browser.
//
// The strip holds the items twice, side by side ("halves"), and slides left by
// exactly one half, then starts again: the second half is then where the first
// was, so the loop has no seam. A half repeats the items until it is at least
// as wide as the strip, or a short list would leave a gap.

/** A steady reading speed (owner's ask: readable at a glance). */
export const CRAWL_PX_PER_S = 70;
/** Slower at night, when the screen is dark and the kitchen is quiet. */
export const CRAWL_NIGHT_PX_PER_S = 50;

/** How many times one copy of the items must repeat in a half so the half covers the strip. */
export function crawlRepeats(itemsWidth: number, stripWidth: number): number {
  if (!(itemsWidth > 0) || !(stripWidth > 0)) return 1;
  return Math.min(20, Math.max(1, Math.ceil(stripWidth / itemsWidth)));
}

/** How long one half takes to slide past, in ms. */
export function crawlDurationMs(halfWidth: number, pxPerSecond: number): number {
  if (!(halfWidth > 0) || !(pxPerSecond > 0)) return 0;
  return Math.round((halfWidth / pxPerSecond) * 1000);
}

/**
 * Where a restarted loop should begin, in ms, so the strip carries on from the
 * same place (in pixels) after the items or the speed change: no visible jump.
 */
export function crawlResumeAt(offsetPx: number, halfWidth: number, durationMs: number): number {
  if (!(halfWidth > 0) || !(durationMs > 0) || !Number.isFinite(offsetPx)) return 0;
  const within = ((offsetPx % halfWidth) + halfWidth) % halfWidth;
  return (within / halfWidth) * durationMs;
}

// Whether the wall screen is waiting for a coloring page to be drawn (Kids →
// Coloring, up to a minute). The page doesn't reload for a new version
// meanwhile: the drawing uses one of the day's pages whether or not anyone
// is still there to see it. Pure, for test/kiosk-version-reload.test.mjs.

const drawing = new Set<symbol>();

/** A drawing was asked for. Returns its end, safe to call more than once (an old one never ends a newer one). */
export function startKioskDrawing(): () => void {
  const id = Symbol("drawing");
  drawing.add(id);
  return () => { drawing.delete(id); };
}

/** Whether a coloring page is being drawn right now. */
export function kioskDrawing(): boolean {
  return drawing.size > 0;
}

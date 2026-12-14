// Where the wall screen app's native Update button may sit (Android app 9 and
// later, MainActivity's top-right corner): the first spot near the top-right
// corner with nothing tappable under it. Home's top band (the news ticker or a
// weather alert) runs the full width and other tabs have buttons just under
// their header, so no single place is free on every screen: the page works it
// out from what it's showing and tells the app (lib/wallAppCorner.ts). Pure,
// so test:wall-corner-spot runs it in Node.

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Room kept for the button (it's 48 high and up to about 240 wide), in CSS px (= the app's dp). */
export const CORNER_SIZE = { width: 260, height: 56 } as const;
/** Where it sits when nothing's in the way: the top-right, left of the 64 px corner held for the status screen. */
export const CORNER_DEFAULT = { top: 12, right: 72 } as const;
/** A blocker covering at least this share of the screen is a background, not in the way. */
export const BACKGROUND_SHARE = 0.5;
/** Never further down or in than this: it's still "the top-right corner". */
export const CORNER_MAX = { top: 400, right: 480 } as const;

/**
 * The spot for the button as distances from the top and right edges, nearest the top first, then nearest
 * the right. `blockers` are what it mustn't cover (buttons, links, the ticker, the alert, the "Kiosk mode"
 * label), each kept `gap` px clear. With no free spot, the default.
 */
export function pickCorner(width: number, height: number, blockers: ReadonlyArray<Box>, size = CORNER_SIZE, gap = 8): { top: number; right: number } {
  // A tap target that covers most of the screen (the bus countdown's "tap anywhere") is the background, not
  // something to steer around: the button sits over it like it sits over the page.
  const screen = width * height;
  blockers = blockers.filter(box => (box.right - box.left) * (box.bottom - box.top) < screen * BACKGROUND_SHARE);
  const maxTop = Math.min(height - size.height, CORNER_MAX.top);
  const maxRight = Math.min(width - size.width, CORNER_MAX.right);
  for (let top = CORNER_DEFAULT.top; top <= maxTop; top += 4) {
    for (let right = CORNER_DEFAULT.right; right <= maxRight; right += 8) {
      const x1 = width - right;
      const x0 = x1 - size.width;
      const y1 = top + size.height;
      const blocked = blockers.some(box => box.right > x0 - gap && box.left < x1 + gap && box.bottom > top - gap && box.top < y1 + gap);
      if (!blocked) return { top, right };
    }
  }
  return { ...CORNER_DEFAULT };
}

/** What the page sends the app: "corner:<top>,<right>". */
export function cornerMessage(spot: { top: number; right: number }): string {
  return `corner:${Math.round(spot.top)},${Math.round(spot.right)}`;
}

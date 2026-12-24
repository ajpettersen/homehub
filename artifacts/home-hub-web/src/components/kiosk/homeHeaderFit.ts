// Home's header when its bar is too narrow for everything (a narrow screen with rain coming, or a wide font):
// the clock's column is never squeezed under what its words need, which drew the clock over the weather and
// broke "Holden's birthday" mid-word. The bar gives up its extras instead, one at a time, and starts again with
// everything whenever the bar, the time, the words or the font change (KioskHomeHeader.tsx measures).

/**
 * What the header has given up so far: 0 nothing, 1 the Radar button (the rain pop-up has its own), 2 the
 * weather's words (its picture and temperature stay), 3 the weather now (as on a bar under 700 px).
 */
export type HeaderGive = 0 | 1 | 2 | 3;

/** The clock column's parts, measured as they're drawn, each at the smallest its FitText may go. */
export interface ClockColumnParts {
  /** The clock line ("6:45 PM"): it never shrinks or wraps. */
  clock: number;
  /** The widest of the date's longest word and the countdown line's least (icon, longest word, "· in 5 days"). */
  date: number;
  /** The greeting's longest word. */
  greeting: number;
  /** The room between the clock and the date beside it. */
  gap: number;
  /** Portrait: the date goes under the clock instead of beside it. */
  stacked: boolean;
}

/** The narrowest the clock's column can be with nothing drawn over anything or broken mid-word. */
export function clockColumnNeed(parts: ClockColumnParts): number {
  const clockRow = parts.stacked ? Math.max(parts.clock, parts.date) : parts.clock + parts.gap + parts.date;
  return Math.ceil(Math.max(clockRow, parts.greeting));
}

/** Squeezed: narrower than it needs, or its words taller than the bar (a date wrapped onto line after line). */
export function clockColumnSqueezed(need: number, width: number, wordsHeight: number, height: number): boolean {
  return width + 1 < need || wordsHeight > height + 1;
}

/** The next thing to give up after a squeezed look, skipping what isn't there; the same when nothing's left. */
export function nextGive(given: HeaderGive, showing: { radar: boolean; weather: boolean }): HeaderGive {
  if (given < 1 && showing.radar) return 1;
  if (given < 2 && showing.weather) return 2;
  if (given < 3 && showing.weather) return 3;
  return given;
}

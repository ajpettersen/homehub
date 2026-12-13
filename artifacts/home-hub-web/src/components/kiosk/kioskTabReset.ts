/**
 * Every wall-screen tab can be left with its own button. A tab keeps its
 * sub-views (Home's thermostats or message board, a Kids sheet, a Calendar
 * day, a Music page) in its own state, so tapping the tab you're already on
 * changes nothing unless something resets it: the tab is drawn again from
 * the top (`reset` is part of its key). The idle timer does the same, once
 * per quiet spell, so the screen never sits on a sub-view.
 */
export interface TabView<T extends string> { tab: T; reset: number }

/** What a tap on a tab button does: another tab opens; the same tab goes back to its top view. */
export function tapTab<T extends string>(current: TabView<T>, tapped: T): TabView<T> & { sameTab: boolean } {
  return tapped === current.tab
    ? { tab: tapped, reset: current.reset + 1, sameTab: true }
    : { tab: tapped, reset: current.reset, sameTab: false };
}

/**
 * True when the screen has been left alone for `idleMs` and hasn't already
 * gone back to Home for this quiet spell (`resetFor` is the touch time it
 * last went back for).
 */
export function idleBackToHome(now: number, lastTouch: number, resetFor: number | null, idleMs: number): boolean {
  return now - lastTouch > idleMs && resetFor !== lastTouch;
}

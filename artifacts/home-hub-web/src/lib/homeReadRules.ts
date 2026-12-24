/**
 * Small rules for Home's For you list and the Archive (components/home/HomeForYou.tsx,
 * pages/ActivityHistory.tsx), kept here so test/home-reading.test.mjs can check them.
 */

/** After a tap on a row's check, further check taps are ignored this long: the next row slides up under the finger. */
export const CHECK_GUARD_MS = 400;

/** A tap filter for the check buttons: true when a tap should count. */
export function checkTapGuard(windowMs = CHECK_GUARD_MS): (now?: number) => boolean {
  let last = -Infinity;
  return (now = Date.now()) => {
    if (now - last < windowMs) return false;
    last = now;
    return true;
  };
}

/** Waiting on a person (a kid's ask, a kid's home job, overdue maintenance, a home check due). */
const WAITING = /^(request\.|money\.ask$|maintenance\.kid_job$|maintenance-overdue$|home-check-due:)/;

/**
 * The quiet mark on something not over yet: "Still waiting" when it waits on
 * someone, "Still happening" when it goes on by itself (a thermostat, the hot
 * tablet, a broken connection, a low battery). `kind` is an activity kind or
 * a Home row's id.
 */
export function ongoingLabel(kind: string): "Still waiting" | "Still happening" {
  return WAITING.test(kind) ? "Still waiting" : "Still happening";
}

/** Home's line with nothing new: and how many read things are still going on (in the Archive). */
export function caughtUpLine(stillHappening: number): string {
  return stillHappening > 0 ? `All caught up · ${stillHappening} still happening` : "All caught up";
}

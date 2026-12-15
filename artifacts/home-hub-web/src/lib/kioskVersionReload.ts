// ── New version pickup on the wall screen ───────────────────────────────────
//
// The tablet keeps one page open for days, so a deploy used to reach it only
// at the day change or an app restart. The summary now carries the web build
// the server hands out (`buildId`, a hash of the built index.html; null in
// development). The first one the page sees is the build it runs; when a later
// summary names another, the page reloads, but only when nobody is using it:
// no timer ringing, no Talk, no camera, no PIN pad, no guided cooking, no
// pop-up up, and nobody has touched it for READY_IDLE_MS. Pure, for
// test/kiosk-version-reload.test.mjs.

/** Nobody touched the screen for this long. */
export const READY_IDLE_MS = 2 * 60_000;
/** Never reload again within this long of a reload (a server that keeps flip-flopping can't loop the tablet). */
export const RELOAD_COOLDOWN_MS = 10 * 60_000;
export const RELOADED_AT_KEY = "homehub.kiosk.reloadedForBuildAt";

export interface ScreenBusy {
  timerRinging: boolean;
  talking: boolean;
  cameraOpen: boolean;
  pinPadOpen: boolean;
  cooking: boolean;
  popupUp: boolean;
}

/** The build this page runs: the first id it saw (kept as is), never replaced by a later one. */
export function runningBuild(current: string | null | undefined, seen: string | null | undefined): string | null {
  return current ?? (typeof seen === "string" && seen ? seen : null);
}

/** A newer build is out: both known and different. */
export function newBuildOut(running: string | null, latest: string | null | undefined): boolean {
  return !!running && typeof latest === "string" && !!latest && latest !== running;
}

/** Whether to reload now. */
export function shouldReloadForBuild(input: {
  running: string | null; latest: string | null | undefined;
  busy: ScreenBusy; lastTouch: number; now: number; lastReloadAt: number | null;
}): boolean {
  if (!newBuildOut(input.running, input.latest)) return false;
  if (input.lastReloadAt !== null && input.now - input.lastReloadAt < RELOAD_COOLDOWN_MS) return false;
  if (input.now - input.lastTouch < READY_IDLE_MS) return false;
  return !Object.values(input.busy).some(Boolean);
}

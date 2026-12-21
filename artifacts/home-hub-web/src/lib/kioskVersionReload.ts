// ── New version pickup on the wall screen ───────────────────────────────────
//
// The tablet keeps one page open for days, so a deploy used to reach it only
// at the day change or an app restart. The summary now carries the web build
// the server hands out (`buildId`, a hash of the built index.html; null in
// development). The first one the page sees is the build it runs; when a later
// summary names another, the page reloads, but only when nobody is using it:
// no timer ringing, no Talk, no camera, no PIN pad, no guided cooking, no
// coloring page being drawn, no pop-up up, and nobody has used it for
// READY_IDLE_MS. Pure, for
// test/kiosk-version-reload.test.mjs.
//
// Used means touched, or answered by Talk. A wake that came to nothing isn't
// use, and neither is the tap that closes it: on 2026-12-21 a screen waking
// falsely every minute, closed by hand each time, never sat still long enough
// to load the version that stopped it. And after LONG_WAIT_MS of waiting, a
// short quiet moment is enough, whatever keeps the screen busy.

/** Nobody used the screen for this long. */
export const READY_IDLE_MS = 2 * 60_000;
/** Once a new version has waited this long, a moment this short between uses is enough. */
export const LONG_WAIT_MS = 30 * 60_000;
export const LONG_WAIT_IDLE_MS = 30_000;
/** Never reload again within this long of a reload (a server that keeps flip-flopping can't loop the tablet). */
export const RELOAD_COOLDOWN_MS = 10 * 60_000;
export const RELOADED_AT_KEY = "homehub.kiosk.reloadedForBuildAt";

export interface ScreenBusy {
  timerRinging: boolean;
  talking: boolean;
  cameraOpen: boolean;
  pinPadOpen: boolean;
  cooking: boolean;
  drawing: boolean;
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

/** Whether Talk, in this state, just answered someone or did what they asked ("didn't catch that" isn't use). */
export function talkWasUsed(phase: { kind: string; ok?: boolean }): boolean {
  return phase.kind === "result" && phase.ok === true;
}

/** Whether to reload now. `lastUsed`: see the top. `outSince`: when this page first saw the newer build. */
export function shouldReloadForBuild(input: {
  running: string | null; latest: string | null | undefined;
  busy: ScreenBusy; lastUsed: number; outSince: number | null; now: number; lastReloadAt: number | null;
}): boolean {
  if (!newBuildOut(input.running, input.latest)) return false;
  if (input.lastReloadAt !== null && input.now - input.lastReloadAt < RELOAD_COOLDOWN_MS) return false;
  const waitedLong = input.outSince !== null && input.now - input.outSince >= LONG_WAIT_MS;
  if (input.now - input.lastUsed < (waitedLong ? LONG_WAIT_IDLE_MS : READY_IDLE_MS)) return false;
  return !Object.values(input.busy).some(Boolean);
}

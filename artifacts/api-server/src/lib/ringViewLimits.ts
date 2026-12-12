// How often a Ring live view (or its still picture) may be opened. In
// memory, like the other limits: a restart forgets the day's count, which
// only ever errs toward a few more views.
//
// Every view wakes a camera (battery, on some) and is a call to Ring made
// with the household's full login, so even a screen with no sign-in can't
// be made to hammer Ring.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** Opens per minute per household and source: enough for a few "Keep watching" taps and a retry. */
export const VIEWS_PER_MINUTE = 6;
/** The signed-in app's own daily ceiling per household (parents only, so generous). */
export const APP_DAILY_VIEWS = 200;
/** All households together, a day. */
export const SERVER_DAILY_VIEWS = 2000;

const opened = new Map<string, number[]>();

export type ViewLimit = "ok" | "minute" | "day" | "server";

/** Counts one open if it's allowed. `dailyLimit` is the household's own (the wall screen's is set in Settings). */
export function allowView(source: "wall" | "app", householdId: number, dailyLimit: number, what: "view" | "still" = "view", now = Date.now()): ViewLimit {
  const key = `${source}:${what}:${householdId}`;
  const mine = (opened.get(key) ?? []).filter(at => at > now - DAY_MS);
  const all = (opened.get("server") ?? []).filter(at => at > now - DAY_MS);
  if (mine.filter(at => at > now - MINUTE_MS).length >= VIEWS_PER_MINUTE) return "minute";
  if (mine.length >= dailyLimit) return "day";
  if (all.length >= SERVER_DAILY_VIEWS) return "server";
  opened.set(key, [...mine, now]);
  opened.set("server", [...all, now]);
  return "ok";
}

export function viewLimitMessage(limit: Exclude<ViewLimit, "ok">, source: "wall" | "app"): string {
  if (limit === "minute") return "That's a lot of looks in a row. Try again in a minute.";
  if (limit === "day" && source === "wall") return "The wall screen has shown the cameras as many times as it's allowed today. A parent can raise the limit in the HomeHub app, under Settings, Ring.";
  return "The cameras have been opened too many times today. Try again tomorrow.";
}

/** For tests. */
export function resetViewLimits(): void {
  opened.clear();
}

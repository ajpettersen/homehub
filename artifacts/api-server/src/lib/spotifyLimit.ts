// Spotify's rate limit, for the whole server.
//
// Spotify counts requests per app (HomeHub's client id) over a rolling 30
// seconds, not per household or per account, so when it answers 429 every
// household stops asking until its Retry-After is over, however long that is
// (it can be hours). Only what a person just asked for may still try: a tap on
// Pause shouldn't have to wait out a limit that polling ran into. A try that
// Spotify refuses too makes that household's next one wait longer, and all
// households together get a few tries at a time, so it stays careful.
//
// Nothing ever asks just to see whether the limit is over. But once people's
// own requests have gone through for several minutes, it plainly is, however
// long Spotify's Retry-After was: polling starts again, slowly until that time
// (spotifyEasingIn). If Spotify then refuses, its next word is kept to the end.
//
// A person's player command can also be refused for that one account ("too
// many plays in a row"): that household's commands wait (a few minutes at most, so a tap always gets
// another try), nobody else does.
//
// Memory only: after a restart the first request learns the limit again.
// What's counted and logged is numbers only.

/**
 * Who is asking. `background`: polling and lookups nobody is waiting for. `command`: a play, pause, volume…
 * `search`: a search or a playlist link typed by a person, kept apart so it can't use up a command's tries.
 */
export type SpotifyLane = "background" | "command" | "search";
export type SpotifyRequestKind = "player" | "devices" | "playlists" | "tracks" | "search" | "commands" | "token" | "other";

/** No (usable) Retry-After: wait this long, twice as long each time in a row, up to the most. */
const DEFAULT_PAUSE_MS = 30_000;
const DOUBLED_PAUSE_MAX_MS = 10 * 60_000;
/** A Retry-After is honoured up to a day; more than that is taken for a mistake. */
const RETRY_AFTER_MAX_MS = 24 * 60 * 60_000;
/** A person's request that Spotify refused: the next try waits this long, doubling up to the most. */
const TRY_AGAIN_MS = 5_000;
const TRY_AGAIN_MAX_MS = 5 * 60_000;
/** While limited, people's requests from every household together: at most this many in WINDOW_MS. */
const TRIES_TOGETHER = 12;
/** And at most this many of them from one household, so it can't use up everyone's. */
const TRIES_EACH = 6;
/** People's requests that worked while limited, this many over this long: the limit is over. */
const OVER_AFTER_MS = 3 * 60_000;
const OVER_AFTER_REQUESTS = 3;
const REPORT_EVERY_MS = 60 * 60_000;
/** The stretch Spotify counts over. */
const WINDOW_MS = 30_000;

let until = 0;
let inARow = 0;
/** Per household and lane. `own`: Spotify's limit on that account, whether or not the app's is on. */
const tries = new Map<string, { nextAt: number; refused: number; own: boolean }>();
const tryKey = (householdId: number, lane: SpotifyLane) => `${householdId}:${lane}`;
/** When people's requests went out while limited. */
let sentWhileLimited: Array<{ at: number; householdId: number }> = [];
/** People's requests that worked since the limit started, or since one was last refused. */
let worked: { since: number; count: number } | null = null;
/** Polling again before Spotify's own wait is over: slowly, until then. */
let easeUntil = 0;
/** The limit came back after it was taken for over: this one is waited out to the end. */
let waitItOut = false;

export type SpotifyTrafficEvent = { event: "spotify_requests" | "spotify_limited" } & Record<string, string | number>;
let reporter: (info: SpotifyTrafficEvent) => void = () => {};
export function reportSpotifyTrafficTo(report: (info: SpotifyTrafficEvent) => void): void {
  reporter = report;
}
function report(info: SpotifyTrafficEvent): void {
  try {
    reporter(info);
  } catch {
    // Logging never breaks music.
  }
}

/** Retry-After in ms: seconds, or a date. Null when missing or unusable. */
export function parseRetryAfter(header: string | null | undefined, now = Date.now()): number | null {
  const value = header?.trim();
  if (!value) return null;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? Math.ceil(seconds) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(RETRY_AFTER_MAX_MS, ms) : null;
}

/** How long this household's request has to wait before Spotify may be asked; 0 = go ahead. */
export function spotifyWaitMs(householdId: number, lane: SpotifyLane, now = Date.now()): number {
  const tried = tries.get(tryKey(householdId, lane));
  const own = tried?.own ? Math.max(0, tried.nextAt - now) : 0;
  if (until <= now) return own;
  if (lane === "background") return until - now;
  sentWhileLimited = sentWhileLimited.filter(sent => now - sent.at < WINDOW_MS);
  // Full: until enough of them are over 30 seconds old.
  const room = (sent: typeof sentWhileLimited, most: number) => (sent.length >= most ? sent[sent.length - most].at + WINDOW_MS - now : 0);
  const together = Math.max(room(sentWhileLimited, TRIES_TOGETHER), room(sentWhileLimited.filter(sent => sent.householdId === householdId), TRIES_EACH));
  return Math.max(own, together, Math.min(until, tried?.nextAt ?? 0) - now, 0);
}

/** Whether Spotify's limit is on for polling. */
export function spotifyLimited(now = Date.now()): boolean {
  return until > now;
}

/** Polling started again before Spotify's own wait was over: screens get their slowest pace. */
export function spotifyEasingIn(now = Date.now()): boolean {
  return easeUntil > now;
}

/** A 429 about one account's player ("rate limited due to too frequent track play"), not HomeHub's requests as a whole. */
export function isAccountLimit(method: string, reason: string): boolean {
  return method !== "GET" && reason === "RATE_LIMITED";
}

/** Spotify answered 429. `own`: only for this household's account (isAccountLimit). */
export function noteSpotifyLimited(householdId: number, lane: SpotifyLane, retryAfterMs: number | null, own = false, now = Date.now()): void {
  if (lane !== "background") {
    const refused = (tries.get(tryKey(householdId, lane))?.refused ?? 0) + 1;
    const next = Math.min(TRY_AGAIN_MAX_MS, TRY_AGAIN_MS * 2 ** Math.min(10, refused - 1));
    tries.set(tryKey(householdId, lane), { refused, own, nextAt: now + (own ? Math.min(TRY_AGAIN_MAX_MS, Math.max(next, retryAfterMs ?? 0)) : next) });
  }
  if (own) {
    // Refused all the same: the count of requests that worked starts again.
    worked = null;
    report({ event: "spotify_limited", scope: "account", lane, waitSeconds: Math.round(spotifyWaitMs(householdId, lane, now) / 1000), requestsLast30s: recent(now).length });
    return;
  }
  const already = until > now;
  // Several requests on their way at once are one refusal, not several in a row.
  if (!already) inARow++;
  const doubled = Math.min(DOUBLED_PAUSE_MAX_MS, DEFAULT_PAUSE_MS * 2 ** Math.min(10, Math.max(0, inARow - 1)));
  // Refused again right after a pause: at least a little longer than Spotify's own word each time.
  const least = retryAfterMs === null ? doubled : inARow > 1 ? doubled / 2 : 0;
  if (spotifyEasingIn(now)) {
    // It wasn't over after all: at least Spotify's first word again, and this time to the end.
    until = easeUntil;
    easeUntil = 0;
    waitItOut = true;
  }
  until = Math.max(until, now + Math.max(retryAfterMs ?? 0, least));
  worked = null;
  if (!already) report({ event: "spotify_limited", scope: "app", lane, waitSeconds: Math.round((until - now) / 1000), inARow, requestsLast30s: recent(now).length });
}

/** Spotify answered something other than 429. */
export function noteSpotifyAnswered(householdId: number, lane: SpotifyLane, now = Date.now()): void {
  if (lane !== "background") tries.delete(tryKey(householdId, lane));
  if (until > now) {
    // One command getting through doesn't end the pause; people's requests going through for minutes do.
    if (lane === "background" || waitItOut) return;
    worked = { since: worked?.since ?? now, count: (worked?.count ?? 0) + 1 };
    if (now - worked.since < OVER_AFTER_MS || worked.count < OVER_AFTER_REQUESTS) return;
    easeUntil = until;
    until = 0;
    report({ event: "spotify_limited", scope: "app", over: 1, earlySeconds: Math.round((easeUntil - now) / 1000) });
  } else if (!spotifyEasingIn(now)) {
    waitItOut = false;
  }
  worked = null;
  inARow = 0;
  for (const [key, tried] of tries) if (!tried.own || tried.nextAt <= now) tries.delete(key);
}

// ── counting ─────────────────────────────────────────────────────────────────

let times: number[] = [];
let hour: { since: number; counts: Partial<Record<SpotifyRequestKind, number>> } | null = null;

function recent(now: number): number[] {
  return times = times.filter(at => now - at < WINDOW_MS);
}

/** What a request is, for the counts. */
export function spotifyRequestKind(method: string, path: string): SpotifyRequestKind {
  if (method !== "GET") return "commands";
  const plain = path.split("?")[0];
  if (plain === "/me/player") return "player";
  if (plain === "/me/player/devices") return "devices";
  if (plain === "/me/playlists") return "playlists";
  if (plain === "/search") return "search";
  if (plain.startsWith("/tracks/")) return "tracks";
  return "other";
}

/** One request is going to Spotify, for this household. Once an hour the last hour's counts are logged. */
export function countSpotifyRequest(kind: SpotifyRequestKind, householdId: number, now = Date.now()): void {
  recent(now).push(now);
  if (until > now) sentWhileLimited.push({ at: now, householdId });
  if (hour && now - hour.since >= REPORT_EVERY_MS) {
    const counts = hour.counts;
    report({ event: "spotify_requests", minutes: Math.round((now - hour.since) / 60_000), total: Object.values(counts).reduce((sum, count) => sum + count, 0), ...counts });
    hour = null;
  }
  hour ??= { since: now, counts: {} };
  hour.counts[kind] = (hour.counts[kind] ?? 0) + 1;
}

/** Tests only. */
export function resetSpotifyLimit(): void {
  until = 0;
  inARow = 0;
  tries.clear();
  sentWhileLimited = [];
  worked = null;
  easeUntil = 0;
  waitItOut = false;
  times = [];
  hour = null;
}

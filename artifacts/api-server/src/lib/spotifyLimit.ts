// Spotify's rate limit, for the whole server.
//
// Spotify counts requests per app (HomeHub's client id) over a rolling 30
// seconds, not per household or per account, so when it answers 429 every
// household stops asking until its Retry-After is over, however long that is
// (it can be hours). Only what a person just asked for may still try: a tap on
// Pause shouldn't have to wait out a limit that polling ran into. A try that
// Spotify refuses too makes the next one wait longer, so it stays careful.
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
const REPORT_EVERY_MS = 60 * 60_000;
/** The stretch Spotify counts over. */
const WINDOW_MS = 30_000;

let until = 0;
let inARow = 0;
const tries = new Map<SpotifyLane, { nextAt: number; refused: number }>();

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

/** How long this kind of request has to wait before Spotify may be asked; 0 = go ahead. */
export function spotifyWaitMs(lane: SpotifyLane, now = Date.now()): number {
  if (until <= now) return 0;
  if (lane === "background") return until - now;
  return Math.max(0, Math.min(until, tries.get(lane)?.nextAt ?? 0) - now);
}

/** Whether Spotify's limit is on for polling. */
export function spotifyLimited(now = Date.now()): boolean {
  return until > now;
}

/** Spotify answered 429. */
export function noteSpotifyLimited(lane: SpotifyLane, retryAfterMs: number | null, now = Date.now()): void {
  const already = until > now;
  // Several requests on their way at once are one refusal, not several in a row.
  if (!already) inARow++;
  const doubled = Math.min(DOUBLED_PAUSE_MAX_MS, DEFAULT_PAUSE_MS * 2 ** Math.min(10, Math.max(0, inARow - 1)));
  // Refused again right after a pause: at least a little longer than Spotify's own word each time.
  const least = retryAfterMs === null ? doubled : inARow > 1 ? doubled / 2 : 0;
  until = Math.max(until, now + Math.max(retryAfterMs ?? 0, least));
  if (lane !== "background") {
    const refused = (tries.get(lane)?.refused ?? 0) + 1;
    tries.set(lane, { refused, nextAt: now + Math.min(TRY_AGAIN_MAX_MS, TRY_AGAIN_MS * 2 ** Math.min(10, refused - 1)) });
  }
  if (!already) report({ event: "spotify_limited", lane, waitSeconds: Math.round((until - now) / 1000), inARow, requestsLast30s: recent(now).length });
}

/** Spotify answered something other than 429. */
export function noteSpotifyAnswered(lane: SpotifyLane, now = Date.now()): void {
  if (lane !== "background") tries.delete(lane);
  // A command getting through doesn't end the pause: polling still waits for as long as Spotify said.
  if (until <= now) {
    inARow = 0;
    tries.clear();
  }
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

/** One request is going to Spotify. Once an hour the last hour's counts are logged. */
export function countSpotifyRequest(kind: SpotifyRequestKind, now = Date.now()): void {
  recent(now).push(now);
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
  times = [];
  hour = null;
}

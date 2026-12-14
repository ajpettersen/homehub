// Sports lines for the wall screen's ticker: each followed team's next game
// (start time), live score, or final, from ESPN's public site API
// (site.api.espn.com/apis/site/v2/sports/<sport>/<league>/teams/<id>, whose
// `nextEvent` is the game in progress, the next one, or the last final).
//
// Public data, no login, fetched by the server only and cached per team for
// every household: about a minute while a game is on, otherwise 15 minutes
// (sooner if a game starts before then). If ESPN blocks, limits or fails,
// every team backs off together (1 minute doubling to an hour) and the
// ticker simply shows no sports. Never try to get around a block. Only team
// names, scores, start times and ESPN's short status leave this file.

import { DEFAULT_TEAMS, RANK, TICKER_LEAGUES, addDays, cleanLine, dayWord, localNow, type RankedItem, type TickerLeague, type TickerTeam } from "./kioskTicker";

const PRODUCTION_BASE = "https://site.api.espn.com/apis/site/v2/sports";
const MAX_BYTES = 2 * 1024 * 1024;
const TEAM_LIST_MAX_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 8_000;
export const LIVE_TTL_MS = 60_000;
export const QUIET_TTL_MS = 15 * 60_000;
const NOT_FOUND_TTL_MS = 6 * 60 * 60_000;
const BACKOFF_MIN_MS = 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/** How far ahead an upcoming game is worth a line. */
export const UPCOMING_DAYS = 7;
/** How long after its start a final stays news. */
export const FINAL_FOR_MS = 36 * 60 * 60_000;

/** TICKER_ESPN_URL points at a fake ESPN for local work; ignored in production. */
export function tickerEspnBase(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV !== "production" && env.TICKER_ESPN_URL) return env.TICKER_ESPN_URL.replace(/\/+$/, "");
  return PRODUCTION_BASE;
}

export interface GameSide { id: string; name: string; score: string | null; home: boolean }
export interface TeamGame {
  start: number;
  state: "pre" | "in" | "post";
  completed: boolean;
  /** ESPN's short status: "2nd 4:12", "Final", "Postponed". */
  status: string;
  us: GameSide;
  them: GameSide;
}

class TickerEspnError extends Error {
  constructor(readonly kind: "blocked" | "not_found" | "failed") { super(`ESPN ${kind}`); }
}

let backoffUntil = 0;
let backoffMs = 0;

function noteFailure(): void {
  backoffMs = backoffMs ? Math.min(BACKOFF_MAX_MS, backoffMs * 2) : BACKOFF_MIN_MS;
  backoffUntil = Date.now() + backoffMs;
}
function noteSuccess(): void {
  backoffMs = 0;
  backoffUntil = 0;
}
/**
 * A GET to ESPN's site API under the same backoff as the teams (the morning
 * screen's headlines, lib/kioskSportsNews.ts). Null while ESPN is saying no,
 * or on any failure; never retried around a block.
 */
export async function espnJsonOrNull(path: string, maxBytes: number): Promise<unknown | null> {
  if (Date.now() < backoffUntil) return null;
  try {
    const raw = await getJson(`${tickerEspnBase()}/${path}`, maxBytes);
    noteSuccess();
    return raw;
  } catch (err) {
    if (!(err instanceof TickerEspnError && err.kind === "not_found")) noteFailure();
    return null;
  }
}

/** For tests. */
export function resetTickerSports(): void {
  backoffMs = 0;
  backoffUntil = 0;
  cache.clear();
  inFlight.clear();
  teamLists.clear();
}

async function getJson(url: string, maxBytes: number): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "HomeHub wall screen" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new TickerEspnError("failed");
  }
  const status = response.status;
  if (status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new TickerEspnError("not_found");
  }
  if (status !== 200) {
    await response.body?.cancel().catch(() => {});
    // 403/429 or a redirect is ESPN saying no: back off, never work around it.
    throw new TickerEspnError(status === 403 || status === 429 || (status >= 300 && status < 400) ? "blocked" : "failed");
  }
  if (!(response.headers.get("content-type") ?? "").includes("json")) {
    await response.body?.cancel().catch(() => {});
    throw new TickerEspnError("blocked");
  }
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new TickerEspnError("failed");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new TickerEspnError("failed");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let part: Awaited<ReturnType<typeof reader.read>>;
    try {
      part = await reader.read();
    } catch {
      throw new TickerEspnError("failed");
    }
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new TickerEspnError("failed");
    }
    chunks.push(part.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new TickerEspnError("failed");
  }
}

function scoreOf(value: unknown): string | null {
  if (typeof value === "string" && /^\d{1,3}$/.test(value)) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.round(value));
  if (value && typeof value === "object") {
    const display = (value as { displayValue?: unknown }).displayValue;
    if (typeof display === "string" && /^\d{1,3}$/.test(display)) return display;
    const raw = (value as { value?: unknown }).value;
    if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.round(raw));
  }
  return null;
}

function isCollege(league: TickerLeague): boolean {
  return league.includes("college");
}

/** What the family calls their own team: "Vikings"; for college teams the nickname ("Golden Gophers"), "women" added for women's basketball. */
export function ourName(league: TickerLeague, root: Record<string, unknown>, side: Record<string, unknown>): string {
  const pick = (...values: unknown[]) => values.map(value => cleanLine(value, 30)).find(Boolean) ?? "";
  const base = isCollege(league)
    ? pick(root.name, root.nickname, side.shortDisplayName, side.displayName)
    : pick(side.shortDisplayName, root.shortDisplayName, side.nickname, side.displayName);
  return league === "womens-college-basketball" && base ? `${base} women` : base;
}

/** The team endpoint's answer as the game that matters, or null when there's none. */
export function parseTeamGame(raw: unknown, team: Pick<TickerTeam, "league" | "id">): TeamGame | null {
  const root = (raw as { team?: Record<string, unknown> } | null)?.team;
  if (!root || typeof root !== "object") return null;
  const event = Array.isArray(root.nextEvent) ? root.nextEvent[0] as Record<string, unknown> | undefined : undefined;
  const competition = Array.isArray(event?.competitions) ? (event!.competitions as Array<Record<string, unknown>>)[0] : undefined;
  if (!competition) return null;
  const start = Date.parse(String(competition.date ?? event?.date ?? ""));
  const type = ((competition.status as { type?: Record<string, unknown> } | undefined)?.type) ?? {};
  const state = type.state;
  if (!Number.isFinite(start) || (state !== "pre" && state !== "in" && state !== "post")) return null;
  const competitors = Array.isArray(competition.competitors) ? competition.competitors as Array<Record<string, unknown>> : [];
  if (competitors.length !== 2) return null;
  const usIndex = competitors.findIndex(entry => String((entry.team as Record<string, unknown> | undefined)?.id ?? entry.id ?? "") === team.id);
  if (usIndex < 0) return null;
  const side = (entry: Record<string, unknown>, mine: boolean): GameSide => {
    const info = (entry.team ?? {}) as Record<string, unknown>;
    const name = mine
      ? ourName(team.league as TickerLeague, root, info)
      : cleanLine(info.shortDisplayName ?? info.nickname ?? info.displayName, 30);
    return { id: String(info.id ?? ""), name, score: scoreOf(entry.score), home: entry.homeAway === "home" };
  };
  const us = side(competitors[usIndex], true);
  const them = side(competitors[1 - usIndex], false);
  if (!us.name || !them.name) return null;
  return {
    start,
    state,
    completed: type.completed === true,
    status: cleanLine(type.shortDetail ?? type.detail ?? "", 30),
    us,
    them,
  };
}

/** Time to keep a team's answer: a minute while a game is on (or about to be), else 15 minutes. */
export function ttlFor(game: TeamGame | null, now: number): number {
  if (!game) return QUIET_TTL_MS;
  if (game.state === "in") return LIVE_TTL_MS;
  if (game.state === "pre" && game.start - now < QUIET_TTL_MS) return Math.max(LIVE_TTL_MS, game.start - now);
  return QUIET_TTL_MS;
}

const cache = new Map<string, { at: number; ttl: number; game: TeamGame | null }>();
const inFlight = new Map<string, Promise<TeamGame | null>>();

async function teamGame(team: TickerTeam, now: number): Promise<TeamGame | null> {
  const key = `${team.league}:${team.id}`;
  const cached = cache.get(key);
  if (cached && now - cached.at < cached.ttl) return cached.game;
  // While ESPN is saying no, show nothing rather than an old score that might be wrong.
  if (Date.now() < backoffUntil) return cached && cached.game?.state !== "in" && now - cached.at < QUIET_TTL_MS * 2 ? cached.game : null;
  const running = inFlight.get(key);
  if (running) return running;
  const league = TICKER_LEAGUES[team.league as TickerLeague];
  if (!league) return null;
  const work = getJson(`${tickerEspnBase()}/${league.path}/teams/${encodeURIComponent(team.id)}`, MAX_BYTES)
    .then(raw => {
      noteSuccess();
      const game = parseTeamGame(raw, team);
      cache.set(key, { at: Date.now(), ttl: ttlFor(game, Date.now()), game });
      return game;
    })
    .catch(err => {
      if (err instanceof TickerEspnError && err.kind === "not_found") {
        cache.set(key, { at: Date.now(), ttl: NOT_FOUND_TTL_MS, game: null });
        return null;
      }
      noteFailure();
      return null;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

function timeIn(ms: number, timeZone: string): string {
  return new Date(ms).toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).replace(":00 ", " ");
}

function iconFor(league: string): RankedItem["icon"] {
  return TICKER_LEAGUES[league as TickerLeague]?.icon ?? "football";
}

/** One team's game as a ticker line, or null when it isn't news (too far off, an old final). */
export function gameItem(team: TickerTeam, game: TeamGame, now: number, timeZone: string): RankedItem | null {
  const { us, them } = game;
  const versus = us.home ? "vs" : "at";
  const id = `sports:${team.league}:${team.id}:${game.start}`;
  const icon = iconFor(team.league);
  const leagueLabel = TICKER_LEAGUES[team.league as TickerLeague]?.label ?? "";
  if (game.state === "in") {
    const score = us.score !== null && them.score !== null ? `${us.name} ${us.score}, ${them.name} ${them.score}` : `${us.name} ${versus} ${them.name}`;
    return {
      id: `${id}:live`, kind: "sports", icon,
      text: `${score}${game.status ? ` · ${game.status}` : ""}`,
      detail: `${leagueLabel}: live now. ${us.name} ${versus} ${them.name}.`,
      rank: RANK.live, at: game.start,
    };
  }
  if (game.state === "post") {
    if (now - game.start > FINAL_FOR_MS || now < game.start) return null;
    if (!game.completed || us.score === null || them.score === null) {
      return game.status
        ? { id: `${id}:off`, kind: "sports", icon, text: `${us.name} ${versus} ${them.name}: ${game.status}`, detail: null, rank: RANK.final, at: game.start }
        : null;
    }
    const mine = Number(us.score), theirs = Number(them.score);
    const result = mine > theirs ? `${us.name} won` : mine < theirs ? `${us.name} lost` : "A tie";
    return {
      id: `${id}:final`, kind: "sports", icon,
      text: `Final: ${us.name} ${us.score}, ${them.name} ${them.score}`,
      detail: `${result}, ${us.score}–${them.score}${us.home ? " at home" : ""}. ${leagueLabel}.`,
      rank: RANK.final, at: game.start,
    };
  }
  // Upcoming.
  if (game.start < now - 15 * 60_000) return null;
  const today = localNow(timeZone, new Date(now)).date;
  const day = localNow(timeZone, new Date(game.start)).date;
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (days > UPCOMING_DAYS) return null;
  const when = days === 0 ? (localNow(timeZone, new Date(game.start)).hour >= 17 ? "tonight" : "today") : dayWord(today, day);
  return {
    id: `${id}:pre`, kind: "sports", icon,
    text: `${us.name} ${versus} ${them.name} ${when} at ${timeIn(game.start, timeZone)}`,
    detail: `${leagueLabel}.`,
    rank: days === 0 ? RANK.gameToday : RANK.gameLater, at: -game.start,
  };
}

/** Before this hour the ticker gives last night's results; from it, today's games. */
export const MORNING_ENDS_HOUR = 12;

/**
 * Whether a game belongs on the calm ticker (owner, 2026-12-14): a game on
 * now always; in the morning, finals from last night (or earlier today);
 * from noon, today's games and today's finals. Nothing days away.
 */
export function inTickerWindow(game: TeamGame, now: number, timeZone: string): boolean {
  if (game.state === "in") return true;
  const today = localNow(timeZone, new Date(now));
  const day = localNow(timeZone, new Date(game.start)).date;
  if (today.hour < MORNING_ENDS_HOUR) return game.state === "post" && (day === today.date || day === addDays(today.date, -1));
  return day === today.date;
}

/** Lines for the teams a household follows. Never throws; an ESPN problem means no sports lines. */
export async function sportsItems(teams: TickerTeam[], timeZone: string, now = Date.now()): Promise<RankedItem[]> {
  const games = await Promise.all(teams.map(team => teamGame(team, now).catch(() => null)));
  const items: RankedItem[] = [];
  teams.forEach((team, index) => {
    const game = games[index];
    const item = game && inTickerWindow(game, now, timeZone) ? gameItem(team, game, now, timeZone) : null;
    if (item) items.push(item);
  });
  return items;
}

/** The games a household's teams have now, for Homie ("what's the Vikings score?"). Cached data only. */
export async function followedGames(teams: TickerTeam[] = DEFAULT_TEAMS, now = Date.now()): Promise<Array<{ team: TickerTeam; game: TeamGame }>> {
  const games = await Promise.all(teams.map(team => teamGame(team, now).catch(() => null)));
  return teams.flatMap((team, index) => games[index] ? [{ team, game: games[index]! }] : []);
}

// ---------------------------------------------------------------------------
// Settings: the teams in a league, so a parent can pick

const teamLists = new Map<string, { at: number; teams: Array<{ id: string; name: string }> }>();
const TEAM_LIST_TTL_MS = 24 * 60 * 60_000;

export async function leagueTeams(league: TickerLeague): Promise<Array<{ id: string; name: string }> | null> {
  const cached = teamLists.get(league);
  if (cached && Date.now() - cached.at < TEAM_LIST_TTL_MS) return cached.teams;
  if (Date.now() < backoffUntil) return cached?.teams ?? null;
  try {
    const raw = await getJson(`${tickerEspnBase()}/${TICKER_LEAGUES[league].path}/teams?limit=1000`, TEAM_LIST_MAX_BYTES);
    noteSuccess();
    const entries = (raw as { sports?: Array<{ leagues?: Array<{ teams?: Array<{ team?: Record<string, unknown> }> }> }> })
      ?.sports?.[0]?.leagues?.[0]?.teams ?? [];
    const teams = entries
      .map(entry => ({ id: String(entry.team?.id ?? ""), name: cleanLine(entry.team?.displayName, 60) }))
      .filter(team => /^\d{1,6}$/.test(team.id) && team.name)
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 1000);
    teamLists.set(league, { at: Date.now(), teams });
    return teams;
  } catch (err) {
    if (!(err instanceof TickerEspnError) || err.kind !== "not_found") noteFailure();
    return cached?.teams ?? null;
  }
}

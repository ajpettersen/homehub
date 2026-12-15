// Read-only client for ESPN's (unofficial) fantasy API, for the kids' teams on
// the wall screen. Nothing here can change a lineup or a league: it only ever
// sends GET requests to ESPN's read host.
//
// ESPN has no documented API, so everything is parsed defensively, failures
// become a plain-language `problem`, results are cached (about a minute while
// games are live, ten minutes otherwise), failures back off, and the last good
// data is kept for a day. An ESPN outage must never take the wall screen down.
//
// Private leagues need two cookies from a signed-in ESPN browser (`espn_s2`
// and `SWID`). They are a full ESPN login, so callers store them encrypted
// and only hand them to `getLeagueSnapshot`; this module never logs them, and
// they only ever go to ESPN's own host.

import { createHash } from "node:crypto";

export type FantasySport = "ffl" | "fba" | "flb";

/** Sports the wall screen can show today. The rest parse, and are refused politely. */
export const SUPPORTED_SPORTS: readonly FantasySport[] = ["ffl", "flb"];

/** Sports scored day by day inside a weekly (or longer) matchup. Football scores once a week. */
export const isDailySport = (sport: FantasySport): boolean => sport !== "ffl";

const SPORT_BY_PATH: Record<string, FantasySport> = { football: "ffl", basketball: "fba", baseball: "flb" };
export const SPORT_NAMES: Record<FantasySport, string> = { ffl: "football", fba: "basketball", flb: "baseball" };

const DEFAULT_API_URL = "https://lm-api-reads.fantasy.espn.com";
/**
 * ESPN's read path for leagues and seasons, as the community espn-api library
 * uses it. Not /apps/fantasy/…: that answers every request with an HTML 403,
 * which looked like ESPN blocking HomeHub.
 */
const LEAGUE_PATH = "/apis/v3/games";
const REQUEST_TIMEOUT_MS = 12_000;
/** A real league's matchup with box scores can run a few MB (baseball's stat lines are long); anything bigger is refused, not parsed. */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const LIVE_TTL_MS = 60_000;
const IDLE_TTL_MS = 10 * 60_000;
const MIN_TTL_MS = 60_000;
/** Keep showing the last good data through an outage for this long. */
const STALE_LIMIT_MS = 24 * 60 * 60_000;
const FIRST_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const PRO_SCHEDULE_TTL_MS = 6 * 60 * 60_000;
/** How long after kickoff a game counts as still being played. */
const GAME_LENGTH_MS: Record<FantasySport, number> = { ffl: 4 * 60 * 60_000, fba: 3 * 60 * 60_000, flb: 4 * 60 * 60_000 };
const MAX_CACHE_ENTRIES = 50;

/**
 * ESPN_FANTASY_API_URL points the client at a fake ESPN for local testing
 * (see test/fakeEspn.mjs); production always uses ESPN's own host.
 */
export function espnApiBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.ESPN_FANTASY_API_URL?.trim() : "";
  return (override || DEFAULT_API_URL).replace(/\/+$/, "");
}

// ── league links and seasons ──────────────────────────────────────────────────

export interface ParsedLeagueLink {
  sport: FantasySport;
  leagueId: string;
  /** The season in the link, if it had one. The wall screen always shows the current season. */
  season: number | null;
  /** The team in the link (`teamId=`), a handy default when picking. */
  teamId: number | null;
}

/**
 * Accepts the links ESPN shows in the browser and the app's share links, e.g.
 * https://fantasy.espn.com/football/league?leagueId=123456&seasonId=2026 or
 * …/football/team?leagueId=123456&teamId=3. Only ESPN hosts are accepted.
 */
export function parseLeagueLink(input: unknown): ParsedLeagueLink | { error: string } {
  if (typeof input !== "string" || !input.trim() || input.length > 2000) {
    return { error: "Paste the link to the league from ESPN's website." };
  }
  let url: URL;
  try {
    url = new URL(input.trim().replace(/^(?!https?:\/\/)/i, "https://"));
  } catch {
    return { error: "That doesn't look like a link. Copy it from the address bar on ESPN's fantasy site." };
  }
  const host = url.hostname.toLowerCase();
  if (host !== "espn.com" && !host.endsWith(".espn.com")) {
    return { error: "That isn't an ESPN link. Open the league on fantasy.espn.com and copy the address." };
  }
  const leagueId = url.searchParams.get("leagueId")?.trim() ?? "";
  if (!/^\d{1,12}$/.test(leagueId)) {
    return { error: "That link doesn't name a league. Open the league's page on ESPN (it has leagueId= in the address) and copy that." };
  }
  // fantasy.espn.com/football/…, or www.espn.com/fantasy/football/… (some share links).
  const parts = url.pathname.split("/").filter(Boolean).map(part => part.toLowerCase());
  const sportPath = parts[0] === "fantasy" ? parts[1] ?? "" : parts[0] ?? "";
  const sport = SPORT_BY_PATH[sportPath] ?? null;
  if (!sport) {
    return { error: "That link isn't for a football, basketball or baseball league." };
  }
  const seasonText = url.searchParams.get("seasonId") ?? "";
  const season = /^\d{4}$/.test(seasonText) ? Number(seasonText) : null;
  const teamText = url.searchParams.get("teamId") ?? "";
  const teamId = /^\d{1,3}$/.test(teamText) ? Number(teamText) : null;
  return { sport, leagueId, season, teamId };
}

/**
 * The season ESPN files games under right now. Football seasons are named for
 * the fall they start in (the 2026 season ends in January 2027), basketball
 * for the spring it ends in, baseball for the calendar year (but January and
 * February still show last year's, since leagues renew for spring training).
 */
export function currentSeason(sport: FantasySport, now = new Date()): number {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  if (sport === "ffl") return month <= 7 ? year - 1 : year;
  if (sport === "fba") return month >= 9 ? year + 1 : year;
  return month <= 2 ? year - 1 : year;
}

// ── the private-league login (two cookies) ────────────────────────────────────

export interface EspnLogin {
  espnS2: string;
  swid: string;
}

/**
 * Cleans what a parent pasted. Both values go into a Cookie header, so only
 * the characters ESPN actually uses are allowed (no `;`, spaces or line breaks).
 */
export function normalizeEspnLogin(espnS2: unknown, swid: unknown): EspnLogin | { error: string } {
  const s2 = typeof espnS2 === "string" ? espnS2.trim().replace(/^espn_s2=/i, "").replace(/^"|"$/g, "") : "";
  const rawSwid = typeof swid === "string" ? swid.trim().replace(/^swid=/i, "").replace(/^"|"$/g, "") : "";
  if (!/^[A-Za-z0-9%+/=_.-]{40,2000}$/.test(s2)) {
    return { error: "That espn_s2 value doesn't look right. It's a long string of letters, numbers and % signs." };
  }
  const guid = /^\{?([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})\}?$/.exec(rawSwid);
  if (!guid) {
    return { error: "That SWID doesn't look right. It looks like {1A2B3C4D-…} with the curly braces." };
  }
  return { espnS2: s2, swid: `{${guid[1].toUpperCase()}}` };
}

// ── errors ────────────────────────────────────────────────────────────────────

export type EspnProblem =
  | "private" // the league isn't public and we have no login for it
  | "login_rejected" // we sent the cookies and ESPN still said no (signed out, expired)
  | "not_found" // no such league, or it has no season this year yet
  | "unsupported" // a sport the wall screen can't show yet
  | "refused" // ESPN answered, but turned this request down (a 4xx other than 401/403/404, or a redirect)
  | "unavailable"; // ESPN is down, slow, or sent something we can't read

/** Why a request to ESPN failed, for the server log: never a cookie, a body or league data. */
export type EspnFailReason =
  | "timeout" | "network" | "redirect" | "http_error" | "refused_login" | "blocked_page" | "not_found"
  | "too_large" | "not_json" | "empty_league";

export interface EspnFailure {
  reason: EspnFailReason;
  /** ESPN's HTTP status, when it answered. */
  status: number | null;
  /** Which request: the league itself, its matchups, the account's leagues… */
  step: string;
}

export class EspnError extends Error {
  public failure: EspnFailure;
  constructor(public readonly problem: EspnProblem, message?: string, failure?: Partial<EspnFailure>) {
    super(message ?? problem);
    this.name = "EspnError";
    this.failure = { reason: failure?.reason ?? "http_error", status: failure?.status ?? null, step: failure?.step ?? "" };
  }
}

/** What the wall screen (and voice) say for each problem: short and calm. Never includes a cookie or league data. */
export function problemMessage(problem: EspnProblem): string {
  switch (problem) {
    case "private": return "Ask a parent to connect ESPN in HomeHub Settings.";
    case "login_rejected": return "Fantasy scores need a parent to reconnect them in HomeHub.";
    case "not_found": return "ESPN can't find this league for this season.";
    case "unsupported": return "Only football and baseball leagues can be shown so far.";
    case "refused": return "ESPN won't send this league right now.";
    default: return "ESPN isn't answering right now. Showing the last scores we had.";
  }
}

/** Settings' longer wording, for the parent who can fix it. With `failure`, says what ESPN actually answered. */
export function settingsProblemMessage(problem: EspnProblem, failure?: EspnFailure | null): string {
  const said = failure?.status ? ` (it answered ${failure.status})` : "";
  switch (problem) {
    case "private": return "ESPN says this league is private, and the connected ESPN account isn't in it (or none is connected). Connect the account that has the team, or have the league manager make the league viewable to the public.";
    case "login_rejected": return "ESPN stopped accepting the saved account (it expires after about a year, or when the ESPN password changes). Sign in again above.";
    case "not_found": return "ESPN can't find this league for this season.";
    case "unsupported": return "Only football and baseball leagues can be shown so far.";
    case "refused": return `ESPN turned down the request for this league${said}. That isn't an outage: trying again won't help until something changes. The HomeHub log has the details.`;
    default:
      if (failure?.reason === "blocked_page") return "ESPN's website blocked HomeHub's request (it sent a web page instead of data). Try again later.";
      if (failure?.reason === "timeout") return "ESPN took too long to answer. Try again in a few minutes.";
      if (failure?.reason === "too_large") return "ESPN sent more data than HomeHub reads for one league. The HomeHub log has the details.";
      return `ESPN isn't answering right now${said}. Try again in a few minutes.`;
  }
}

// ── fetching ──────────────────────────────────────────────────────────────────

interface FetchOptions {
  login?: EspnLogin | null;
  /** Another ESPN host (the fan API), same override rules. */
  base?: string;
  /** ESPN's X-Fantasy-Filter header (narrows big lists like the schedule). */
  filter?: unknown;
  env?: NodeJS.ProcessEnv;
  /** Names the request in failures ("league", "matchups", "fan profile"…). */
  step?: string;
}

async function readCapped(response: Response, limit: number, step: string): Promise<string> {
  const tooLarge = () => new EspnError("unavailable", "ESPN response too large", { reason: "too_large", status: response.status, step });
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw tooLarge();
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let part: Awaited<ReturnType<typeof reader.read>>;
    try {
      part = await reader.read();
    } catch (err) {
      // The timeout covers reading the body too.
      const timedOut = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
      throw new EspnError("unavailable", "ESPN response cut off", { reason: timedOut ? "timeout" : "network", status: response.status, step });
    }
    if (part.done) break;
    total += part.value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** One GET to ESPN. Redirects aren't followed, so cookies can never be sent anywhere but ESPN's read host. */
export async function espnGet(path: string, params: Array<[string, string]>, options: FetchOptions = {}): Promise<unknown> {
  const step = options.step ?? "";
  const url = new URL(`${options.base ?? espnApiBase(options.env)}${path}`);
  for (const [key, value] of params) url.searchParams.append(key, value);
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.login) headers.Cookie = `espn_s2=${options.login.espnS2}; SWID=${options.login.swid}`;
  if (options.filter !== undefined) headers["X-Fantasy-Filter"] = JSON.stringify(options.filter);
  let response: Response;
  try {
    response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = (err as Error)?.name === "TimeoutError" || (err as Error)?.name === "AbortError";
    throw new EspnError("unavailable", "ESPN request failed", { reason: timedOut ? "timeout" : "network", step });
  }
  const status = response.status;
  if (status === 401 || status === 403) {
    await response.body?.cancel().catch(() => {});
    // ESPN's edge answers bot and rate filtering with an HTML 403: that's an outage, not a refusal.
    if (status === 403 && !(response.headers.get("content-type") ?? "").includes("json")) {
      throw new EspnError("unavailable", "ESPN answered 403 without JSON", { reason: "blocked_page", status, step });
    }
    throw new EspnError(options.login ? "login_rejected" : "private", undefined, { reason: "refused_login", status, step });
  }
  if (status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new EspnError("not_found", undefined, { reason: "not_found", status, step });
  }
  if (status >= 300 && status < 400) {
    await response.body?.cancel().catch(() => {});
    throw new EspnError("refused", `ESPN redirected (${status})`, { reason: "redirect", status, step });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    // 429 and 5xx are ESPN being busy or down; any other 4xx is ESPN saying no to this request.
    const busy = status === 429 || status >= 500;
    throw new EspnError(busy ? "unavailable" : "refused", `ESPN answered ${status}`, { reason: "http_error", status, step });
  }
  const text = await readCapped(response, MAX_RESPONSE_BYTES, step);
  try {
    return JSON.parse(text);
  } catch {
    const page = (response.headers.get("content-type") ?? "").includes("html");
    throw new EspnError("unavailable", "ESPN sent something that isn't JSON", { reason: page ? "blocked_page" : "not_json", status, step });
  }
}

// ── the parsed league ─────────────────────────────────────────────────────────

export type GameState = "to_play" | "playing" | "done" | "bye" | "unknown";

export interface FantasyPlayer {
  name: string;
  /** Lineup slot as ESPN shows it: QB, RB, FLEX, D/ST… */
  slot: string;
  points: number;
  projected: number | null;
  game: GameState;
  /** Epoch ms of kickoff, when known. */
  kickoff: number | null;
  /** ESPN's short status (Q, O, IR…), or null when healthy. */
  injury: string | null;
}

export interface FantasySide {
  teamId: number;
  /** Fantasy points, or in a categories league the categories won so far. */
  points: number;
  /** Categories leagues: categories won, lost and tied this matchup. */
  categories: { wins: number; losses: number; ties: number } | null;
  projected: number | null;
  starters: FantasyPlayer[];
}

export interface FantasyMatchup {
  matchupPeriod: number;
  home: FantasySide;
  /** Null for a playoff bye. */
  away: FantasySide | null;
  winner: "home" | "away" | "tie" | null;
  /** The real playoff bracket only; a consolation game is `round: "consolation"`. */
  playoff: boolean;
  round: "regular" | "playoffs" | "consolation";
}

export interface FantasyTeam {
  id: number;
  name: string;
  abbrev: string;
  /** League members who own the team, display names only (Settings uses them to pick). */
  owners: string[];
  wins: number;
  losses: number;
  ties: number;
  pointsFor: number;
  /** 1 = first place. */
  standing: number;
}

/** How the league is scored: head-to-head points, head-to-head categories, or rotisserie (no matchups, a standings table). */
export type LeagueScoring = "points" | "categories" | "roto";

export interface LeagueSnapshot {
  sport: FantasySport;
  scoring: LeagueScoring;
  season: number;
  leagueId: string;
  leagueName: string;
  matchupPeriod: number;
  scoringPeriod: number;
  seasonOver: boolean;
  /** Past the regular season's last matchup: a team with no game is out, not on a bye. */
  inPlayoffs: boolean;
  teams: FantasyTeam[];
  /** This week's matchups only. */
  matchups: FantasyMatchup[];
  /** Whether any starter's game is being played right now. */
  live: boolean;
  /** When the next starter's game starts (epoch ms), if any. */
  nextKickoff: number | null;
  fetchedAt: number;
  /**
   * The league itself came back but its matchups didn't (ESPN refused or
   * timed out on that second request): teams and standings are right, this
   * week's games are unknown. Cached only briefly.
   */
  matchupsMissing?: EspnFailure;
}

// Lineup slots per sport (ESPN's ids, as the community espn-api library maps
// them), the order ESPN lists starters in, and the slots that aren't starting
// (bench, injured). Baseball and basketball ids are unverified against a real
// league; an unknown slot still shows, just without a label.
interface SlotMap { labels: Record<number, string>; order: number[]; notStarting: Set<number>; }
const SLOTS: Record<FantasySport, SlotMap> = {
  ffl: {
    labels: {
      0: "QB", 1: "TQB", 2: "RB", 3: "RB/WR", 4: "WR", 5: "WR/TE", 6: "TE", 7: "OP", 8: "DT", 9: "DE", 10: "LB", 11: "DL",
      12: "CB", 13: "S", 14: "DB", 15: "DP", 16: "D/ST", 17: "K", 18: "P", 19: "HC", 20: "BE", 21: "IR", 23: "FLEX", 24: "ER",
    },
    order: [0, 1, 2, 3, 4, 5, 6, 23, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    notStarting: new Set([20, 21]),
  },
  fba: {
    labels: { 0: "PG", 1: "SG", 2: "SF", 3: "PF", 4: "C", 5: "G", 6: "F", 7: "SG/SF", 8: "G/F", 9: "PF/C", 10: "F/C", 11: "UTIL", 12: "BE", 13: "IR" },
    order: [0, 1, 5, 2, 3, 6, 4, 7, 8, 9, 10, 11],
    notStarting: new Set([12, 13]),
  },
  flb: {
    labels: {
      0: "C", 1: "1B", 2: "2B", 3: "3B", 4: "SS", 5: "OF", 6: "2B/SS", 7: "1B/3B", 8: "LF", 9: "CF", 10: "RF", 11: "DH", 12: "UTIL",
      13: "P", 14: "SP", 15: "RP", 16: "BE", 17: "IL",
    },
    order: [0, 1, 2, 3, 4, 6, 7, 5, 8, 9, 10, 11, 12, 13, 14, 15],
    notStarting: new Set([16, 17]),
  },
};

const INJURY_SHORT: Record<string, string> = {
  QUESTIONABLE: "Q", DOUBTFUL: "D", OUT: "O", INJURY_RESERVE: "IR", SUSPENSION: "SSPD", DAY_TO_DAY: "DTD",
};

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const num = (value: unknown, fallback = 0): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const optNum = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** League members name their own teams; keep the names short and printable. */
export function cleanName(value: unknown, max = 40): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, "").replace(/\s+/g, " ").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
}

const round = (value: number): number => Math.round(value * 100) / 100;

export interface ProGame { kickoff: number; }
/** proTeamId → scoring period → kickoff. */
export type ProSchedule = Map<number, Map<number, ProGame>>;

export function parseProSchedule(raw: unknown): ProSchedule {
  const schedule: ProSchedule = new Map();
  for (const team of arr(obj(obj(raw).settings).proTeams)) {
    const id = optNum(obj(team).id);
    if (id === null) continue;
    const byPeriod = new Map<number, ProGame>();
    for (const [period, games] of Object.entries(obj(obj(team).proGamesByScoringPeriod))) {
      const first = obj(arr(games)[0]);
      const kickoff = optNum(first.date);
      if (kickoff !== null && /^\d+$/.test(period)) byPeriod.set(Number(period), { kickoff });
    }
    schedule.set(id, byPeriod);
  }
  return schedule;
}

export function gameState(kickoff: number | null, sport: FantasySport, now: number): GameState {
  if (kickoff === null) return "unknown";
  if (now < kickoff) return "to_play";
  if (now < kickoff + GAME_LENGTH_MS[sport]) return "playing";
  return "done";
}

function parsePlayer(entry: unknown, scoringPeriod: number, sport: FantasySport, pro: ProSchedule | null, now: number): (FantasyPlayer & { slotId: number }) | null {
  const e = obj(entry);
  const slotId = num(e.lineupSlotId, -1);
  const pool = obj(e.playerPoolEntry);
  const player = obj(pool.player);
  const name = cleanName(player.fullName, 32);
  if (!name) return null;
  let points: number | null = null;
  let projected: number | null = null;
  for (const stat of arr(player.stats)) {
    const s = obj(stat);
    if (num(s.scoringPeriodId, -1) !== scoringPeriod) continue;
    if (s.statSourceId === 0) points = optNum(s.appliedTotal);
    if (s.statSourceId === 1) projected = optNum(s.appliedTotal);
  }
  points ??= optNum(pool.appliedStatTotal) ?? 0;
  const proTeamId = optNum(player.proTeamId);
  let kickoff: number | null = null;
  let game: GameState = "unknown";
  if (pro && proTeamId !== null) {
    const teamGames = pro.get(proTeamId);
    if (teamGames) {
      kickoff = teamGames.get(scoringPeriod)?.kickoff ?? null;
      game = kickoff === null ? "bye" : gameState(kickoff, sport, now);
    }
  }
  const injuryRaw = typeof player.injuryStatus === "string" ? player.injuryStatus : "ACTIVE";
  const injury = injuryRaw === "ACTIVE" || injuryRaw === "NORMAL" ? null : (INJURY_SHORT[injuryRaw] ?? null);
  return {
    slotId,
    name,
    slot: SLOTS[sport].labels[slotId] ?? "",
    points: round(points),
    projected: projected === null ? null : round(projected),
    game,
    kickoff,
    injury,
  };
}

function parseSide(raw: unknown, scoringPeriod: number, sport: FantasySport, pro: ProSchedule | null, now: number, categoryScoring = false): FantasySide | null {
  const side = obj(raw);
  const teamId = optNum(side.teamId);
  if (teamId === null) return null;
  const starters = arr(obj(side.rosterForCurrentScoringPeriod).entries)
    .map(entry => parsePlayer(entry, scoringPeriod, sport, pro, now))
    .filter((player): player is FantasyPlayer & { slotId: number } => player !== null && !SLOTS[sport].notStarting.has(player.slotId))
    .sort((a, b) => {
      const ai = SLOTS[sport].order.indexOf(a.slotId);
      const bi = SLOTS[sport].order.indexOf(b.slotId);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    })
    .slice(0, 20)
    .map(({ slotId: _slotId, ...player }) => player);
  const live = optNum(side.totalPointsLive);
  const cumulative = obj(side.cumulativeScore);
  const categories = categoryScoring && (optNum(cumulative.wins) !== null || optNum(cumulative.losses) !== null)
    ? { wins: num(cumulative.wins), losses: num(cumulative.losses), ties: num(cumulative.ties) } : null;
  return {
    teamId,
    points: categories ? categories.wins : round(live ?? num(side.totalPoints)),
    categories,
    projected: categories || optNum(side.totalProjectedPointsLive) === null ? null : round(num(side.totalProjectedPointsLive)),
    starters,
  };
}

function teamName(team: Json): string {
  const full = cleanName(team.name);
  if (full) return full;
  const joined = cleanName([team.location, team.nickname].filter(part => typeof part === "string").join(" "));
  return joined || `Team ${num(team.id)}`;
}

/** Turns ESPN's league + matchup responses into what the wall screen shows. */
export function parseLeague(
  leagueRaw: unknown,
  matchupRaw: unknown,
  pro: ProSchedule | null,
  details: { sport: FantasySport; season: number; leagueId: string },
  now = Date.now(),
): LeagueSnapshot {
  const league = obj(leagueRaw);
  const status = obj(league.status);
  const settings = obj(league.settings);
  const scoringPeriod = num(league.scoringPeriodId, num(status.latestScoringPeriod, 1));
  // ESPN's scoringType: H2H_POINTS, H2H_CATEGORY, H2H_MOST_CATEGORIES, ROTO (or TOTAL_POINTS: a table, like roto).
  const scoringType = String(obj(settings.scoringSettings).scoringType ?? "H2H_POINTS");
  const scoring: LeagueScoring = scoringType.includes("CATEGOR") ? "categories"
    : scoringType === "ROTO" || scoringType === "TOTAL_POINTS" ? "roto" : "points";
  const matchupPeriod = num(status.currentMatchupPeriod, scoringPeriod);

  const owners = new Map<string, string>();
  for (const member of arr(league.members)) {
    const m = obj(member);
    if (typeof m.id === "string") owners.set(m.id, cleanName(m.displayName, 30) || cleanName(`${m.firstName ?? ""} ${m.lastName ?? ""}`, 30));
  }

  const teams: FantasyTeam[] = arr(league.teams).slice(0, 40).map(raw => {
    const team = obj(raw);
    const overall = obj(obj(team.record).overall);
    return {
      id: num(team.id),
      name: teamName(team),
      abbrev: cleanName(team.abbrev, 5).toUpperCase(),
      owners: arr(team.owners).filter((id): id is string => typeof id === "string").map(id => owners.get(id) ?? "").filter(Boolean).slice(0, 3),
      wins: num(overall.wins),
      losses: num(overall.losses),
      ties: num(overall.ties),
      pointsFor: round(num(overall.pointsFor)),
      standing: num(team.rankCalculatedFinal) || num(team.playoffSeed),
    };
  });
  // When ESPN gives no seed, rank by wins, then points.
  if (teams.some(team => team.standing <= 0) || new Set(teams.map(team => team.standing)).size !== teams.length) {
    [...teams]
      .sort((a, b) => (b.wins + b.ties / 2) - (a.wins + a.ties / 2) || b.pointsFor - a.pointsFor)
      .forEach((team, index) => { team.standing = index + 1; });
  }
  teams.sort((a, b) => a.standing - b.standing);

  const matchups: FantasyMatchup[] = [];
  for (const raw of scoring === "roto" ? [] : arr(obj(matchupRaw).schedule)) {
    const m = obj(raw);
    if (num(m.matchupPeriodId, -1) !== matchupPeriod) continue;
    const home = parseSide(m.home, scoringPeriod, details.sport, pro, now, scoring === "categories");
    if (!home) continue;
    const away = parseSide(m.away, scoringPeriod, details.sport, pro, now, scoring === "categories");
    const winner = m.winner === "HOME" ? "home" : m.winner === "AWAY" ? "away" : m.winner === "TIE" ? "tie" : null;
    const tier = typeof m.playoffTierType === "string" ? m.playoffTierType : "NONE";
    // ESPN's tiers: NONE (regular season), WINNERS_BRACKET, and consolation ladders
    // (LOSERS_CONSOLATION_LADDER, WINNERS_CONSOLATION_LADDER) for teams already out.
    const round = tier === "NONE" ? "regular" : tier === "WINNERS_BRACKET" ? "playoffs" : "consolation";
    matchups.push({ matchupPeriod, home, away, winner, playoff: round === "playoffs", round });
  }

  const starters = matchups.flatMap(m => [...m.home.starters, ...(m.away?.starters ?? [])]);
  const live = starters.some(player => player.game === "playing");
  const upcoming = starters.map(player => player.kickoff).filter((kickoff): kickoff is number => kickoff !== null && kickoff > now);
  // ESPN marks a finished season inactive; until then, a team with no game is on a bye or out of the playoffs.
  const seasonOver = status.isActive === false;
  const regularPeriods = num(obj(settings.scheduleSettings).matchupPeriodCount);
  const inPlayoffs = regularPeriods > 0 && matchupPeriod > regularPeriods;

  return {
    sport: details.sport,
    scoring,
    season: details.season,
    leagueId: details.leagueId,
    leagueName: cleanName(settings.name, 50) || "Fantasy league",
    matchupPeriod,
    scoringPeriod,
    seasonOver,
    inPlayoffs,
    teams,
    matchups,
    live,
    nextKickoff: upcoming.length ? Math.min(...upcoming) : null,
    fetchedAt: now,
  };
}

/** How long a snapshot is good for: a minute while games are on, otherwise until the next kickoff (at most 10 minutes). */
export function snapshotTtl(snapshot: LeagueSnapshot, now = Date.now()): number {
  if (snapshot.live) return LIVE_TTL_MS;
  if (snapshot.nextKickoff !== null) return Math.max(MIN_TTL_MS, Math.min(IDLE_TTL_MS, snapshot.nextKickoff - now + 5_000));
  return IDLE_TTL_MS;
}

// ── caching and backoff ───────────────────────────────────────────────────────

interface CacheEntry {
  snapshot: LeagueSnapshot | null;
  goodAt: number;
  freshUntil: number;
  failures: number;
  retryAt: number;
  lastProblem: EspnProblem | null;
  lastFailure: EspnFailure | null;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<LeagueResult>>();
const proCache = new Map<string, { at: number; schedule: ProSchedule }>();

export interface LeagueResult {
  snapshot: LeagueSnapshot | null;
  /** Set when the latest try failed; `snapshot` may still hold older data. */
  problem: EspnProblem | null;
  /** True when `snapshot` is older data kept through a failure. */
  stale: boolean;
  /** What ESPN answered when the latest try failed, for the server log (never a cookie or body). */
  failure?: EspnFailure | null;
}

/** Tests and Settings (after a new login or league is saved) start fresh. */
export function forgetEspnCache(): void {
  cache.clear();
  inFlight.clear();
  proCache.clear();
}

function cacheKey(sport: FantasySport, season: number, leagueId: string, login: EspnLogin | null): string {
  // The login is part of the key (hashed) so one household's private access is never served to another.
  const who = login ? createHash("sha256").update(`${login.espnS2}|${login.swid}`).digest("base64url").slice(0, 16) : "public";
  return `${sport}:${season}:${leagueId}:${who}`;
}

async function getProSchedule(sport: FantasySport, season: number, env: NodeJS.ProcessEnv | undefined, now: number): Promise<ProSchedule | null> {
  const key = `${sport}:${season}`;
  const cached = proCache.get(key);
  if (cached && now - cached.at < PRO_SCHEDULE_TTL_MS) return cached.schedule;
  try {
    const raw = await espnGet(`${LEAGUE_PATH}/${sport}/seasons/${season}`, [["view", "proTeamSchedules_wl"]], { env, step: "pro schedule" });
    const schedule = parseProSchedule(raw);
    proCache.set(key, { at: now, schedule });
    return schedule;
  } catch {
    // Without the NFL schedule, players just show no "to play" status.
    return cached?.schedule ?? null;
  }
}

async function fetchSnapshot(sport: FantasySport, season: number, leagueId: string, login: EspnLogin | null, env: NodeJS.ProcessEnv | undefined, now: number): Promise<LeagueSnapshot> {
  const path = `${LEAGUE_PATH}/${sport}/seasons/${season}/segments/0/leagues/${leagueId}`;
  const leagueRaw = await espnGet(path, [["view", "mSettings"], ["view", "mTeam"], ["view", "mStatus"]], { login, env, step: "league" });
  const league = obj(leagueRaw);
  // ESPN sometimes answers an expired login with an empty league instead of a 401.
  if (login && arr(league.teams).length === 0) {
    throw new EspnError("login_rejected", "ESPN sent a league with no teams", { reason: "empty_league", status: 200, step: "league" });
  }
  const scoringPeriod = num(league.scoringPeriodId, 1);
  const matchupPeriod = num(obj(league.status).currentMatchupPeriod, scoringPeriod);
  const details = { sport, season, leagueId };
  // A finished season (baseball all winter) shows the final standing, so its matchups aren't needed.
  if (obj(league.status).isActive === false) return parseLeague(leagueRaw, { schedule: [] }, null, details, now);
  const [matchups, pro] = await Promise.all([
    // The same views the community espn-api library uses for box scores.
    espnGet(path, [["view", "mMatchupScore"], ["view", "mScoreboard"], ["scoringPeriodId", String(scoringPeriod)]], {
      login,
      env,
      step: "matchups",
      filter: { schedule: { filterMatchupPeriodIds: { value: [matchupPeriod] } } },
    }).then(raw => ({ raw, failure: null as EspnFailure | null }), (err: unknown) => {
      // A refused login is about the account, not the matchups: let it count.
      if (err instanceof EspnError && (err.problem === "login_rejected" || err.problem === "private")) throw err;
      return { raw: { schedule: [] } as unknown, failure: err instanceof EspnError ? err.failure : { reason: "network" as const, status: null, step: "matchups" } };
    }),
    getProSchedule(sport, season, env, now),
  ]);
  const snapshot = parseLeague(leagueRaw, matchups.raw, pro, details, now);
  if (matchups.failure) snapshot.matchupsMissing = matchups.failure;
  return snapshot;
}

export interface LeagueRequest {
  sport: FantasySport;
  leagueId: string;
  season?: number;
  login?: EspnLogin | null;
  env?: NodeJS.ProcessEnv;
  now?: number;
  /** Skip the cache (Settings, right after a parent saves). Still counts toward backoff. */
  fresh?: boolean;
}

/**
 * The league as the wall screen shows it. Never throws: failures come back as
 * a `problem`, with the last good snapshot (up to a day old) when there is one.
 */
export async function getLeagueSnapshot(request: LeagueRequest): Promise<LeagueResult> {
  const now = request.now ?? Date.now();
  if (!SUPPORTED_SPORTS.includes(request.sport)) return { snapshot: null, problem: "unsupported", stale: false };
  if (!/^\d{1,12}$/.test(request.leagueId)) return { snapshot: null, problem: "not_found", stale: false };
  const season = request.season ?? currentSeason(request.sport, new Date(now));
  const login = request.login ?? null;
  const key = cacheKey(request.sport, season, request.leagueId, login);
  const entry = cache.get(key);

  const keep = (): LeagueResult => {
    const usable = entry?.snapshot && now - entry.goodAt < STALE_LIMIT_MS ? entry.snapshot : null;
    return { snapshot: usable, problem: entry?.lastProblem ?? null, stale: usable !== null && entry?.lastProblem !== null, failure: entry?.lastFailure ?? null };
  };
  if (entry && !request.fresh && now < entry.freshUntil && entry.lastProblem === null) return { snapshot: entry.snapshot, problem: null, stale: false };
  if (entry && now < entry.retryAt) return keep();

  const running = inFlight.get(key);
  if (running) return running;

  const attempt = (async (): Promise<LeagueResult> => {
    try {
      let snapshot: LeagueSnapshot;
      try {
        snapshot = await fetchSnapshot(request.sport, season, request.leagueId, login, request.env, now);
      } catch (err) {
        // Baseball leagues renew for spring at different times: until this year's
        // exists, show last season's final standings.
        if (request.season !== undefined || request.sport !== "flb" || !(err instanceof EspnError && err.problem === "not_found")) throw err;
        snapshot = await fetchSnapshot(request.sport, season - 1, request.leagueId, login, request.env, now);
      }
      if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) cache.delete(cache.keys().next().value!);
      // Without its matchups, try again in a minute rather than keeping the gap for ten.
      const ttl = snapshot.matchupsMissing ? MIN_TTL_MS : snapshotTtl(snapshot, now);
      cache.set(key, { snapshot, goodAt: now, freshUntil: now + ttl, failures: 0, retryAt: 0, lastProblem: null, lastFailure: null });
      return { snapshot, problem: null, stale: false, failure: snapshot.matchupsMissing ?? null };
    } catch (err) {
      const problem: EspnProblem = err instanceof EspnError ? err.problem : "unavailable";
      const failure: EspnFailure = err instanceof EspnError ? err.failure : { reason: "network", status: null, step: "" };
      const failures = (entry?.failures ?? 0) + 1;
      // A private league or a missing one won't fix itself in 30 seconds; wait the full backoff.
      const backoff = problem === "unavailable" ? Math.min(MAX_BACKOFF_MS, FIRST_BACKOFF_MS * 2 ** (failures - 1)) : MAX_BACKOFF_MS;
      const next: CacheEntry = {
        snapshot: entry?.snapshot ?? null,
        goodAt: entry?.goodAt ?? 0,
        freshUntil: 0,
        failures,
        retryAt: now + backoff,
        lastProblem: problem,
        lastFailure: failure,
      };
      if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) cache.delete(cache.keys().next().value!);
      cache.set(key, next);
      const usable = next.snapshot && now - next.goodAt < STALE_LIMIT_MS ? next.snapshot : null;
      return { snapshot: usable, problem, stale: usable !== null, failure };
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, attempt);
  return attempt;
}

// ── finding the account's leagues ─────────────────────────────────────────────

const DEFAULT_FAN_API_URL = "https://fan.api.espn.com";
/** ESPN's game ids in the fan profile. */
const SPORT_BY_GAME_ID: Record<number, FantasySport> = { 1: "ffl", 2: "flb", 3: "fba" };
const SPORT_BY_ABBREV: Record<string, FantasySport> = { FFL: "ffl", FBA: "fba", FLB: "flb" };

/** The fan API (lists an account's leagues). ESPN_FANTASY_API_URL stands in for it in tests, never in production. */
export function espnFanBase(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.NODE_ENV !== "production" ? env.ESPN_FANTASY_API_URL?.trim() : "";
  return (override || DEFAULT_FAN_API_URL).replace(/\/+$/, "");
}

export interface AccountLeague {
  sport: FantasySport;
  leagueId: string;
  season: number;
  leagueName: string;
  /** The account's own team in that league. */
  teamId: number | null;
  teamName: string;
}

/** Reads the fan profile's fantasy entries. Unknown shapes give an empty list, never a throw. */
export function parseFanLeagues(raw: unknown): AccountLeague[] {
  const found = new Map<string, AccountLeague>();
  for (const preference of arr(obj(raw).preferences).slice(0, 200)) {
    const entry = obj(obj(obj(preference).metaData).entry);
    const gameId = optNum(entry.gameId);
    const abbrev = typeof entry.abbrev === "string" ? entry.abbrev.toUpperCase() : "";
    const sport = SPORT_BY_ABBREV[abbrev] ?? (gameId !== null ? SPORT_BY_GAME_ID[gameId] : undefined);
    const season = optNum(entry.seasonId);
    if (!sport || season === null) continue;
    for (const group of arr(entry.groups)) {
      const g = obj(group);
      const leagueId = String(optNum(g.groupId) ?? (typeof g.groupId === "string" ? g.groupId : ""));
      if (!/^\d{1,12}$/.test(leagueId)) continue;
      const teamName = cleanName(obj(entry.entryMetadata).teamName)
        || cleanName([entry.entryLocation, entry.entryNickname].filter(part => typeof part === "string").join(" "));
      // One row per team, not per league: an account with two teams in one league
      // (two kids, or a co-managed team) lists both, so each can be given to a kid.
      const entryId = optNum(entry.entryId);
      const teamId = entryId !== null && Number.isInteger(entryId) && entryId >= 1 && entryId <= 999 ? entryId : null;
      const key = `${sport}:${leagueId}:${season}:${teamId ?? ""}`;
      if (!found.has(key)) {
        found.set(key, { sport, leagueId, season, leagueName: cleanName(g.groupName, 50), teamId, teamName });
      }
    }
  }
  return [...found.values()].sort((a, b) => b.season - a.season || a.leagueName.localeCompare(b.leagueName));
}

/**
 * The leagues the household's ESPN account is in, this season, from ESPN's fan
 * API. Throws EspnError ("login_rejected" when ESPN refuses the account).
 */
export async function findAccountLeagues(login: EspnLogin, options: { env?: NodeJS.ProcessEnv; now?: number } = {}): Promise<AccountLeague[]> {
  const raw = await espnGet(`/apis/v2/fans/${encodeURIComponent(login.swid)}`, [
    ["displayHiddenPrefs", "true"], ["context", "fantasy"], ["useCookieAuth", "true"], ["source", "fantasyapp-ios"],
  ], { login, env: options.env, base: espnFanBase(options.env), step: "fan profile" });
  const now = new Date(options.now ?? Date.now());
  return parseFanLeagues(raw).filter(league => league.season >= currentSeason(league.sport, now));
}

// ── one kid's view ────────────────────────────────────────────────────────────

export interface TeamView {
  team: FantasyTeam;
  teamCount: number;
  scoring: LeagueScoring;
  /** The season these standings are from (last season's, in baseball's off-season). */
  season: number;
  /** Knocked out: the league is in its playoffs and this team has no game (not even consolation). */
  out: boolean;
  matchup: {
    week: number;
    /** What the screen says above the score: "Week 15 · Playoffs", "Matchup 9", "Week 16 · Consolation". */
    label: string;
    /** Categories leagues: the score is categories won ("6-3-1"), not points. */
    myCategories: string | null;
    playoff: boolean;
    consolation: boolean;
    bye: boolean;
    myPoints: number;
    myProjected: number | null;
    opponent: { name: string; abbrev: string; points: number; projected: number | null; record: string; categories: string | null } | null;
    /** Whether the week is over and who won it. */
    result: "won" | "lost" | "tied" | null;
    starters: FantasyPlayer[];
    /** Starters whose game hasn't finished yet (to play or playing). */
    leftToPlay: number;
    playingNow: number;
  } | null;
}

export const recordText = (team: Pick<FantasyTeam, "wins" | "losses" | "ties">): string =>
  team.ties > 0 ? `${team.wins}-${team.losses}-${team.ties}` : `${team.wins}-${team.losses}`;

/** One team's slice of the league: record, standing, and this week's game. */
export function teamView(snapshot: LeagueSnapshot, teamId: number): TeamView | null {
  const team = snapshot.teams.find(candidate => candidate.id === teamId);
  if (!team) return null;
  const matchup = snapshot.matchups.find(m => m.home.teamId === teamId || m.away?.teamId === teamId);
  const base = { team, teamCount: snapshot.teams.length, scoring: snapshot.scoring, season: snapshot.season };
  // After the season, ESPN still lists the final matchup; the screen shows the final standing instead.
  if (!matchup || snapshot.seasonOver) {
    return { ...base, out: !snapshot.seasonOver && snapshot.inPlayoffs && !snapshot.matchupsMissing, matchup: null };
  }
  const isHome = matchup.home.teamId === teamId;
  const mine = isHome ? matchup.home : matchup.away!;
  const theirs = isHome ? matchup.away : matchup.home;
  const opponentTeam = theirs ? snapshot.teams.find(candidate => candidate.id === theirs.teamId) : undefined;
  const result = matchup.winner === null ? null
    : matchup.winner === "tie" ? "tied"
      : (matchup.winner === "home") === isHome ? "won" : "lost";
  // Football's scoring period is the NFL week, which stays right through two-week
  // playoff rounds; daily sports count matchups instead.
  const period = isDailySport(snapshot.sport) ? `Matchup ${matchup.matchupPeriod}` : `Week ${snapshot.scoringPeriod}`;
  const round = matchup.round === "playoffs" ? " · Playoffs" : matchup.round === "consolation" ? " · Consolation" : "";
  const catText = (side: FantasySide | null) => side?.categories ? recordText(side.categories) : null;
  return {
    ...base,
    out: false,
    matchup: {
      myCategories: catText(mine),
      week: isDailySport(snapshot.sport) ? matchup.matchupPeriod : snapshot.scoringPeriod,
      label: `${period}${round}`,
      playoff: matchup.playoff,
      consolation: matchup.round === "consolation",
      bye: theirs === null,
      myPoints: mine.points,
      myProjected: mine.projected,
      opponent: theirs ? {
        name: opponentTeam?.name ?? `Team ${theirs.teamId}`,
        abbrev: opponentTeam?.abbrev ?? "",
        points: theirs.points,
        projected: theirs.projected,
        record: opponentTeam ? recordText(opponentTeam) : "",
        categories: catText(theirs),
      } : null,
      result,
      starters: mine.starters,
      leftToPlay: mine.starters.filter(player => player.game === "to_play" || player.game === "playing").length,
      playingNow: mine.starters.filter(player => player.game === "playing").length,
    },
  };
}

// ── what voice says ───────────────────────────────────────────────────────────

export interface KioskFantasyTeam {
  key: string;
  memberId: number;
  memberName: string;
  color: string;
  initials: string;
  sport: FantasySport;
  leagueName: string;
  /** A plain-language problem (private league, ESPN down…), or null. */
  problem: string | null;
  /** The scores shown are older data kept through an ESPN problem. */
  stale: boolean;
  seasonOver: boolean;
  updatedAt: number | null;
  view: TeamView | null;
}

const pts = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(1));

/**
 * A few plain lines per kid for the voice assistant's context. It goes in as
 * quoted user data (team names are chosen by strangers in the league).
 */
export function fantasyVoiceLines(teams: KioskFantasyTeam[]): string[] {
  return teams.map(entry => {
    const head = `${entry.memberName}'s ESPN fantasy ${SPORT_NAMES[entry.sport]} team`;
    if (!entry.view) return `${head} (${entry.leagueName}): ${entry.problem ?? "no data"}`;
    const { team, teamCount, matchup } = entry.view;
    const parts = [`${head} "${team.name}" in "${entry.leagueName}": record ${recordText(team)}, ${ordinal(team.standing)} of ${teamCount}.`];
    if (!matchup) {
      parts.push(entry.seasonOver
        ? (entry.sport === "flb" ? `The ${entry.view.season} season is over; baseball starts again in the spring.` : "The season is over.")
        : entry.view.out ? "Out of the playoffs."
          : entry.view.scoring === "roto" ? "A rotisserie league: no weekly games, just the standings."
            : "No game this week.");
    } else if (!matchup.opponent) {
      parts.push(`${matchup.label}: a bye, ${pts(matchup.myPoints)} points.`);
    } else {
      const state = matchup.result ? `final, ${matchup.result}` : `${matchup.leftToPlay} starters still to play or playing${isDailySport(entry.sport) ? " today" : ""}`;
      const score = matchup.myCategories && matchup.opponent.categories
        ? `${matchup.myCategories} in categories` : `${pts(matchup.myPoints)} to ${pts(matchup.opponent.points)}`;
      parts.push(`${matchup.label} vs "${matchup.opponent.name}": ${score} (${state}).`);
      const projected = matchup.myProjected !== null && matchup.opponent.projected !== null
        ? ` Projected ${pts(matchup.myProjected)} to ${pts(matchup.opponent.projected)}.` : "";
      if (projected) parts.push(projected.trim());
      const top = [...matchup.starters].sort((a, b) => b.points - a.points)[0];
      if (entry.view.scoring === "points" && top && top.points > 0) parts.push(`Top scorer: ${top.name} (${pts(top.points)}).`);
    }
    if (entry.stale) parts.push("(ESPN isn't answering; these are the last scores we had.)");
    return parts.join(" ");
  });
}

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

const spokenPoints = (value: number): string => String(Math.round(value));
const firstName = (name: string): string => name.replace(/^\[[^\]]*\]\s*/, "").split(/\s+/)[0] || name;

function spokenTeam(entry: KioskFantasyTeam, withRecord: boolean, other = false): string {
  const who = `${firstName(entry.memberName)}'s ${other ? "other " : ""}team`;
  if (!entry.view) return `I can't get ${who} from ESPN right now.`;
  const { team, teamCount, matchup } = entry.view;
  const standing = `${team.wins} and ${team.losses}${team.ties ? ` and ${team.ties}` : ""}, in ${ordinal(team.standing)} place of ${teamCount}`;
  if (!matchup) {
    if (entry.seasonOver && entry.sport === "flb") return `Baseball starts again in the spring. Last season, ${who} finished ${standing}.`;
    if (entry.seasonOver) return `${who} is done for the season. They finished ${standing}.`;
    if (entry.view.scoring === "roto") return `${who} is in ${ordinal(team.standing)} place of ${teamCount}.`;
    if (entry.view.out) return `${who} is out of the playoffs. They finished the regular season ${standing}.`;
    return `${who} has no game this week. They're ${standing}.`;
  }
  const cats = matchup.myCategories !== null;
  const unit = cats ? " categories" : "";
  const mine = spokenPoints(matchup.myPoints);
  const record = withRecord ? ` They're ${standing}.` : "";
  if (!matchup.opponent) return `${who} has a bye this week, with ${mine} points.${record}`;
  const theirs = spokenPoints(matchup.opponent.points);
  if (matchup.result === "won") return `${who} won this week, ${mine}${unit} to ${theirs}!${record}`;
  if (matchup.result === "lost") return `${who} lost this week, ${mine}${unit} to ${theirs}.${record}`;
  if (matchup.result === "tied") return `${who} tied this week, ${mine}${unit} to ${theirs}.${record}`;
  const diff = matchup.myPoints - matchup.opponent.points;
  const state = Math.abs(diff) < 0.05 ? "is tied" : diff > 0 ? "is winning" : "is behind";
  const today = isDailySport(entry.sport);
  const left = matchup.leftToPlay === 0 ? (today ? "and today's games are done" : "and all their players are done")
    : `with ${matchup.leftToPlay} ${matchup.leftToPlay === 1 ? "player" : "players"} still to play${today ? " today" : ""}`;
  return `${who} ${state}, ${mine}${unit} to ${theirs}, ${left}.${record}`;
}

/**
 * The free, fixed answer to "how's Liam's team doing?". It never says team
 * names out loud (strangers in the league choose those), only scores and
 * the kid's own name.
 */
export function fantasySpokenReply(teams: KioskFantasyTeam[] | null, person: string | null): string {
  if (teams === null) return "I can't get the fantasy scores right now.";
  if (teams.length === 0) return "No fantasy teams are set up yet. A parent can add them in HomeHub's settings.";
  const named = person
    ? teams.filter(entry => entry.memberName.toLowerCase().split(/[^a-z']+/).includes(person.toLowerCase()))
    : [];
  if (named.length > 0) return named.map((entry, index) => spokenTeam(entry, named.length === 1, index > 0)).join(" ");
  if (teams.length === 1) return spokenTeam(teams[0], true);
  const intro = person ? `I don't know ${person}'s team. ` : "";
  const shown = teams.slice(0, 4);
  return intro + shown.map((entry, index) => spokenTeam(entry, false, shown.slice(0, index).some(earlier => earlier.memberId === entry.memberId))).join(" ");
}

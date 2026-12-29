// The game-time chant (wall screen; AJ, 2026-12-23: "When games are about to start and we are
// going to be home for it you could do a chant"). Five minutes before one of the household's
// teams plays, the screen pops up "Wolves · tip-off at 7:00" and Homie does a short chant
// (components/kiosk/useKioskGameChant.ts on the web). This file finds the game.
//
// Calendar-first, with no sports-data service and no AI. A game is a timed event today whose
// title names one of the household's Sports teams (Settings → Wall screen → Verse of the day →
// Teams; on while the Sports switch is), from:
//   - the family's own calendars (only events sorted family, never work ones), or
//   - a Game schedule calendar (Settings → Calendar & weather, e.g. a Calendar Labs team
//     schedule), which is never shown anywhere and is read only for this.
// Only when home: a game is skipped when another family event covers its start (a timed event,
// not work, not itself a game). All-day events never count as being out: a birthday, a holiday
// or "No school" isn't being away, and a trip usually has its own times.
//
// The screen gets { teamShort, sport, startsAt } for today's next game (and, for a late one, when
// its show opens: openWindows below): never a title, an
// opponent, a calendar or a link (plus `skol: true` for a Vikings football game in the NFL's
// months, for the game hype's last word). A game supplied with a pregame show (lib/gameShows.ts)
// counts too, calendar or not, and routes/kiosk.ts then adds its lines. Never log titles or which team matched.
//
// Pure: no database, no fetching (routes/kiosk.ts passes the events in), so tests run it as is.
import { dateInMaintenanceTimeZone } from "./maintenanceDates";
import { leaguesInSeasonInMonth } from "./sportsSeasons";

export type GameSport = "basketball" | "football" | "hockey" | "baseball" | "soccer" | "other";

/** What the wall screen gets: the next game today that the family will be home for. */
export interface GameToday {
  /** What the chant calls the team: "Wolves", "Vikings". */
  teamShort: string;
  sport: GameSport;
  /** ISO time of the real start. */
  startsAt: string;
  /**
   * Only for a game whose show opens early (openWindows): when its button and pop-up come, and when
   * they go. Such a game has nothing at its start. Missing otherwise: the usual fifteen minutes
   * before the start, and the chant.
   */
  showAt?: string;
  showUntil?: string;
  /**
   * Only for a Vikings football game while the NFL is in season by the household's month (the
   * hype cheers' "Skol!" rule, lib/voiceCheerSeason.ts): the game hype (lib/kioskGameHype.ts on
   * the web) may then end "Skol!". Missing otherwise.
   */
  skol?: true;
}

/** The Minnesota Vikings, by ESPN's team id (the same test as lib/voiceCheerSeason.ts's). */
function isVikings(team: { league: string; id?: string }): boolean {
  return team.league === "nfl" && team.id === "16";
}

/**
 * The chant is on while Settings → Wall screen's Sports switch is (`kinds.sports`, on unless
 * switched off) and at least one team is set. No setting of its own.
 */
export function gameChantOn<S extends { kinds: Partial<Record<string, boolean>>; teams: unknown[] }>(settings: S | null | undefined): settings is S {
  return !!settings && settings.kinds.sports !== false && settings.teams.length > 0;
}

/** Sport by the team's league (lib/kioskTicker.ts's TICKER_LEAGUES, plus soccer for later). */
export const LEAGUE_SPORT: Readonly<Record<string, GameSport>> = {
  "nfl": "football",
  "college-football": "football",
  "nhl": "hockey",
  "nba": "basketball",
  "wnba": "basketball",
  "mens-college-basketball": "basketball",
  "womens-college-basketball": "basketball",
  "mlb": "baseball",
  "mls": "soccer",
  "nwsl": "soccer",
};

export interface TeamAliases {
  /** What the chant says. */
  short: string;
  /** Names that mean this team wherever they are in a title, as whole words. The first is ESPN's. */
  names: string[];
  /** Nicknames that are also everyday words ("Wild", "Twins"): they count only where the title is plainly a game. */
  common?: string[];
}

/**
 * Every team's names and nicknames, in one place (test:game-chant checks each). A team not listed
 * here still works: its whole name anywhere, its nickname ("Packers", "Red Sox") only where the
 * title is plainly a game.
 */
export const TEAM_ALIASES: readonly TeamAliases[] = [
  { short: "Wolves", names: ["Minnesota Timberwolves", "Timberwolves", "T-Wolves", "TWolves"], common: ["Wolves"] },
  { short: "Vikings", names: ["Minnesota Vikings", "Vikings", "Vikes"] },
  { short: "Wild", names: ["Minnesota Wild"], common: ["Wild"] },
  { short: "Twins", names: ["Minnesota Twins"], common: ["Twins"] },
  { short: "Lynx", names: ["Minnesota Lynx", "Lynx"] },
  { short: "Gophers", names: ["Minnesota Golden Gophers", "Golden Gophers", "Gophers"] },
  // Not in the Settings leagues yet (no MLS there), so this one waits for that.
  { short: "Loons", names: ["Minnesota United FC", "Minnesota United", "MNUFC"], common: ["Loons"] },
];

/** A title that's about the sport but not a game to watch: kids' teams, practice, the draft. */
const NOT_A_GAME = /(?:^| )(?:practices?|tryouts?|camps?|clinics?|lessons?|scrimmages?|squirts?|peewees?|bantams?|mites?|youth|draft|parade|\d{1,2}u|u\d{1,2})(?= |$)/;

/** Everyday phrases with a nickname in them, taken out before looking for a nickname. */
const COMMON_PHRASES = /(?:^| )(?:wild (?:card|cards|rice|west|kratts|wings|flower|flowers|game (?:dinner|feed|supper|banquet|meat|cookout|fry|feast))|buffalo wild|twin cities)(?= |$)/g;

/** Words that make "Red Sox", "Trail Blazers" a two-word nickname (teams not in TEAM_ALIASES). */
const TWO_WORD_NICKNAMES = new Set(["red", "white", "blue", "golden", "maple", "trail", "tar", "fighting", "nittany", "crimson", "black", "green", "scarlet", "sun", "horned", "yellow", "mean", "demon", "rainbow", "ragin", "big"]);

const SPORT_WORDS: Array<[GameSport, RegExp]> = [
  ["football", /(?:^| )football(?= |$)/],
  ["basketball", /(?:^| )(?:basketball|hoops|bball)(?= |$)/],
  ["hockey", /(?:^| )hockey(?= |$)/],
  ["baseball", /(?:^| )baseball(?= |$)/],
  ["soccer", /(?:^| )soccer(?= |$)/],
];

/**
 * Lowercase words and "@", single spaces: accents, emoji and punctuation gone, a spaced dash
 * read as "vs" ("Vikings - Packers"), "'s" dropped ("Wild's game" is "wild game").
 */
export function normalizeTitle(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\s[-–—]+\s/g, " vs ")
    .replace(/@/g, " @ ")
    .replace(/'s(?![\p{L}\p{N}])/gu, "")
    .replace(/'/g, "")
    .replace(/[^\p{L}\p{N}@]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A whole-word (whole-phrase) test on a normalized title. */
function wordsIn(text: string, phrase: string): boolean {
  return new RegExp(`(?:^| )${escape(phrase)}(?= |$)`).test(text);
}

/**
 * Whether a normalized title is plainly a game for this nickname: the nickname alone ("Wild",
 * "Go Twins", "Wild game tonight"), facing someone ("Wild vs Kings", "Wild at Kings", "Kings @
 * Wild"), with a game or sport word ("Wolves basketball"), or "watch the Wild".
 */
export function gameShaped(text: string, nickname: string): boolean {
  const name = escape(nickname);
  const versus = "(?:vs|v|versus|@)";
  return new RegExp(`^(?:(?:go|watch|watching|the) )*${name}(?: (?:game|games|tonight|today|playoffs?|home opener|opener|watch party))*$`).test(text)
    || new RegExp(`(?:^| )${name} (?:${versus}|at) \\S`).test(text)
    || new RegExp(`\\S ${versus} ${name}(?= |$)`).test(text)
    || new RegExp(`(?:^| )${name} (?:game|games|hockey|basketball|baseball|football|soccer|playoff|playoffs|home opener|opener)(?= |$)`).test(text)
    || new RegExp(`(?:^| )(?:watch|watching) (?:the )?${name}(?= |$)`).test(text);
}

/** The words a short name may have on the screen and in the chant (a team named oddly in Settings). */
function cleanShort(text: string): string {
  return text.replace(/[^\p{L}\p{N} .&'-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24).trim();
}

interface TeamWords { short: string; strong: string[]; weak: string[] }

/** How to find one team (by its name from Settings) in a title. */
export function teamWords(teamName: string): TeamWords | null {
  const key = normalizeTitle(teamName);
  if (!key) return null;
  const known = TEAM_ALIASES.find(entry => entry.names.some(name => normalizeTitle(name) === key));
  if (known) {
    return { short: known.short, strong: known.names.map(normalizeTitle), weak: (known.common ?? []).map(normalizeTitle) };
  }
  const words = teamName.trim().split(/\s+/);
  if (words.length === 1) {
    const short = cleanShort(words[0]);
    return short ? { short, strong: [], weak: [key] } : null;
  }
  const lastTwo = words.length >= 3 && (TWO_WORD_NICKNAMES.has(words[words.length - 2].toLowerCase()) || words[words.length - 1].length <= 3);
  const short = cleanShort(lastTwo ? words.slice(-2).join(" ") : words[words.length - 1]);
  if (!short) return null;
  return { short, strong: [key], weak: [normalizeTitle(short)] };
}

interface TeamGroup extends TeamWords { sports: GameSport[]; order: number; vikings: boolean }

export interface TeamMatch {
  short: string;
  sport: GameSport;
  order: number;
  /** The Vikings, playing football (only then present). */
  vikings?: true;
}

/** The household's teams in Settings' order; one team in several leagues (the Gophers) is one group. */
function teamGroups(teams: Array<{ league: string; name: string; id?: string }>): TeamGroup[] {
  const groups: TeamGroup[] = [];
  for (const team of teams) {
    const words = teamWords(team.name);
    if (!words) continue;
    const sport = LEAGUE_SPORT[team.league];
    // One team in several leagues (the Gophers: football and both basketballs) is one group.
    const same = groups.find(group => group.short === words.short && group.strong.join("|") === words.strong.join("|"));
    if (same) {
      if (sport && !same.sports.includes(sport)) same.sports.push(sport);
      same.vikings ||= isVikings(team);
      continue;
    }
    groups.push({ ...words, sports: sport ? [sport] : [], order: groups.length, vikings: isVikings(team) });
  }
  return groups;
}

/** The short names of the household's teams, in Settings' order. */
export function teamShorts(teams: Array<{ league: string; name: string; id?: string }>): string[] {
  return teamGroups(teams).map(group => group.short);
}

/**
 * One of the household's teams by name ("Vikings", "Minnesota Vikings"), for a supplied pregame
 * show (lib/gameShows.ts): its short name and the sports it plays. Null when it isn't theirs.
 */
export function householdTeam(teams: Array<{ league: string; name: string; id?: string }>, name: string): { short: string; sports: GameSport[] } | null {
  const key = normalizeTitle(name);
  if (!key) return null;
  const group = teamGroups(teams).find(entry => normalizeTitle(entry.short) === key || entry.strong.includes(key) || entry.weak.includes(key));
  return group ? { short: group.short, sports: [...group.sports] } : null;
}

/**
 * A matcher for the household's teams (in Settings' order), or null with none. It names the
 * household's team in a title, never the opponent: only the household's own teams are looked for.
 * A full name or a nickname that's only a team ("Timberwolves") beats an everyday-word nickname
 * ("Wild"); then the team listed first wins.
 */
export function teamMatcher(teams: Array<{ league: string; name: string; id?: string }>): ((title: string) => TeamMatch | null) | null {
  const groups = teamGroups(teams);
  if (groups.length === 0) return null;
  return (title: string) => {
    const text = normalizeTitle(title);
    if (!text || NOT_A_GAME.test(text)) return null;
    const plain = text.replace(COMMON_PHRASES, " ").replace(/\s+/g, " ").trim();
    let best: { group: TeamGroup; strength: number } | null = null;
    for (const group of groups) {
      const strength = group.strong.some(name => wordsIn(text, name)) ? 2
        : group.weak.some(name => gameShaped(plain, name)) ? 1 : 0;
      if (strength > (best?.strength ?? 0)) best = { group, strength };
    }
    if (!best) return null;
    const sport = sportFor(best.group, text);
    return { short: best.group.short, sport, order: best.group.order, ...(best.group.vikings && sport === "football" ? { vikings: true as const } : {}) };
  };
}

/** The team's sport; for a team in several sports, the one the title names, else a plain "game". */
function sportFor(group: TeamGroup, text: string): GameSport {
  if (group.sports.length === 1) return group.sports[0];
  const said = SPORT_WORDS.find(([, words]) => words.test(text))?.[0];
  return said && group.sports.includes(said) ? said : "other";
}

export interface CalendarEventLike { title: string; start: string; end: string | null; allDay: boolean }
/** A wall-screen calendar event (lib/calendarSortingService.ts): family or work. */
export interface FamilyEventLike extends CalendarEventLike { kind?: "family" | "work" }

/** The same team within this long is the same game (a family calendar's copy and the schedule's). */
export const SAME_GAME_MS = 2 * 60 * 60_000;

/** A game a parent or the assistant supplied with a pregame show (lib/gameShows.ts): the team's short name, sport and start. */
export interface SuppliedGame {
  team: string; sport: GameSport; startsAt: string;
  /** When its show opens, if the writer chose (migration 0163); without it the rules below decide. */
  showAt?: string | null;
}

// ── When a game's show opens (the owner, 2026-12-29) ─────────────────────────
//
// "For games at 7 PM or later, we want the pregame show available at 6:45 PM." So the button and
// its pop-up open:
//   - at the time sent with the show (`showAt`), if there is one;
//   - else at 6:45 PM on the household's clock, for a game at 7:00 PM or later;
//   - else fifteen minutes before the start.
// Opening more than fifteen minutes before the start is an "early" show: it stays 45 minutes (long
// enough to finish dinner first, over well before a late game), never past the start, and then the
// game is done with: nothing pops up or claps at the real start. A 7:00 game's 6:45 is the usual
// fifteen minutes, so nothing about it changes. The start itself is never moved: copies of a game
// merge, and "is the family home" is asked, by the real start.

/** The usual opening before the start; the screen's own copy is HYPE_LEAD_MS (lib/kioskGameHype.ts on the web). */
export const USUAL_LEAD_MS = 15 * 60_000;
/** An early show stays on offer this long. */
export const EARLY_SHOW_MS = 45 * 60_000;
const LATE_GAME_MINUTE = 19 * 60;
const LATE_GAME_SHOW_MINUTE = 18 * 60 + 45;

/** Minutes past midnight on that clock. */
export function minuteOfDay(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
  const part = (type: string) => Number(parts.find(item => item.type === type)?.value);
  return part("hour") * 60 + part("minute");
}

/** When this game's show opens, if that's early; null for the usual fifteen minutes. */
export function earlyShowAt(at: number, showAt: string | null | undefined, timeZone: string): number | null {
  const day = dateInMaintenanceTimeZone(timeZone, new Date(at));
  const chosen = showAt ? Date.parse(showAt) : Number.NaN;
  // Another day's, or after the start: not a time for this game, so as if none was sent.
  if (Number.isFinite(chosen) && chosen <= at && dateInMaintenanceTimeZone(timeZone, new Date(chosen)) === day) {
    return chosen < at - USUAL_LEAD_MS ? chosen : null;
  }
  const minute = minuteOfDay(timeZone, at);
  if (minute < LATE_GAME_MINUTE) return null;
  // Back from the start by the clock's own minutes: no clock changes between 6:45 PM and midnight.
  const opens = Math.floor(at / 60_000) * 60_000 - (minute - LATE_GAME_SHOW_MINUTE) * 60_000;
  return opens < at - USUAL_LEAD_MS ? opens : null;
}

interface ShowWindow<T> { game: T; from: number; until: number; early: boolean }

/**
 * When each game's show is on offer. The screen has one game's button at a time, so early shows
 * take turns: two late games would both open at 6:45, and the one that starts first goes first,
 * then the other opens as that one's time ends.
 */
function openWindows<T extends { at: number; showAt?: string | null }>(games: readonly T[], timeZone: string): Array<ShowWindow<T>> {
  const windows = games.map(game => {
    const early = earlyShowAt(game.at, game.showAt, timeZone);
    return { game, from: early ?? game.at - USUAL_LEAD_MS, until: early === null ? game.at : Math.min(game.at, early + EARLY_SHOW_MS), early: early !== null };
  });
  let free = Number.NEGATIVE_INFINITY;
  for (const window of windows.filter(entry => entry.early).sort((a, b) => a.from - b.from || a.game.at - b.game.at)) {
    window.from = Math.min(Math.max(window.from, free), window.game.at);
    window.until = Math.min(window.game.at, window.from + EARLY_SHOW_MS);
    free = window.until;
  }
  return windows;
}

/**
 * Today's next game (household's day, `timeZone`) that hasn't started, for a team in `teams`,
 * that no other family event covers. Null when there's none. With several, the one whose show is
 * open now (a usual one before an early one, which has longer), else the one whose show opens next.
 *
 * A game that started in the last two hours still counts when merging copies of the same game,
 * so once it starts, a copy of it ("Wolves watch party" at 7:30, "Wolves game" at the TV's 7:10)
 * doesn't become the next game. The screen also keeps to one chant per team every two hours and
 * three a day (lib/kioskGameChant.ts chantedLately on the web), whatever this sends.
 */
export function gameToday(input: {
  teams: Array<{ league: string; name: string; id?: string }>;
  /** The wall screen's own calendar (family events only, or family and work: work is ignored). Never a game schedule. */
  family: FamilyEventLike[];
  /** Game schedule calendars' events (Settings → "Game schedule"). */
  schedules: CalendarEventLike[];
  /** Games supplied with a pregame show, for one of `teams`: a game even when no calendar has it. */
  supplied?: SuppliedGame[];
  now: Date;
  timeZone: string;
}): GameToday | null {
  const match = teamMatcher(input.teams);
  if (!match) return null;
  const today = dateInMaintenanceTimeZone(input.timeZone, input.now);
  const nowMs = input.now.getTime();
  /** Whose time wins for one game: a supplied show's (checked for this very game), a schedule's, the family's. */
  interface Found extends TeamMatch { at: number; source: 0 | 1 | 2; showAt?: string | null }
  const found: Found[] = [];
  // Today's, and kept up to two hours after the start, only so later copies of the same game merge into it.
  const counts = (at: number) => Number.isFinite(at) && at > nowMs - SAME_GAME_MS
    && dateInMaintenanceTimeZone(input.timeZone, new Date(at)) === today;
  const consider = (event: CalendarEventLike, source: 0 | 1) => {
    if (event.allDay) return;
    const at = Date.parse(event.start);
    if (!counts(at)) return;
    const team = match(event.title);
    if (team) found.push({ ...team, at, source });
  };
  for (const event of input.family) if (event.kind !== "work") consider(event, 0);
  for (const event of input.schedules) consider(event, 1);
  if (input.supplied?.length) {
    const groups = teamGroups(input.teams);
    for (const game of input.supplied) {
      const at = Date.parse(game.startsAt);
      const group = groups.find(entry => entry.short === game.team);
      // A team taken out of Settings since takes its supplied games with it.
      if (!group || !counts(at)) continue;
      found.push({ short: group.short, sport: game.sport, order: group.order, at, source: 2, showAt: game.showAt, ...(group.vikings && game.sport === "football" ? { vikings: true as const } : {}) });
    }
  }
  if (found.length === 0) return null;

  // One per game: the same team within two hours (a game that already started included). A supplied
  // show's time wins, then a game schedule's (the official one), then the family calendar's.
  found.sort((a, b) => a.at - b.at || a.order - b.order);
  const games: Found[] = [];
  for (const game of found) {
    const same = games.findIndex(kept => kept.short === game.short && Math.abs(kept.at - game.at) < SAME_GAME_MS);
    if (same === -1) games.push(game);
    else if (game.source > games[same].source) games[same] = game;
  }

  // Out at the start: another family event (timed, not work, not a game) covers it.
  const out = input.family
    .filter(event => event.kind !== "work" && !event.allDay && match(event.title) === null)
    .map(event => ({ start: Date.parse(event.start), end: event.end ? Date.parse(event.end) : Number.NaN }))
    .filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start);
  const home = (at: number) => !out.some(span => span.start <= at && at < span.end);

  // Only a game still ahead: one that started (with any copies merged into it) is over for the chant.
  const ahead = openWindows(games.filter(game => home(game.at)), input.timeZone).filter(entry => entry.game.at > nowMs)
    .sort((a, b) => a.game.at - b.game.at || a.game.order - b.game.order);
  const open = ahead.filter(entry => entry.from <= nowMs && nowMs < entry.until);
  const window = open.find(entry => !entry.early) ?? open[0]
    ?? ahead.filter(entry => entry.from > nowMs).sort((a, b) => a.from - b.from)[0] ?? ahead[0];
  if (!window) return null;
  const next = window.game;
  // "Skol!" only under the hype cheers' rule: the NFL's months (the household's), and only for the Vikings' own game.
  const skol = next.vikings === true && leaguesInSeasonInMonth(Number(today.slice(5, 7)) - 1).has("nfl");
  return { teamShort: next.short, sport: next.sport, startsAt: new Date(next.at).toISOString(),
    ...(window.early ? { showAt: new Date(window.from).toISOString(), showUntil: new Date(window.until).toISOString() } : {}),
    ...(skol ? { skol: true as const } : {}) };
}

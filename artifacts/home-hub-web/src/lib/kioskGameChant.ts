import { clockText } from "../components/kiosk/departureTimes.ts";
import type { PopupItem } from "./kioskPopups.ts";

// ── The game-time chant (AJ, 2026-12-23) ────────────────────────────────────
//
// "When games are about to start and we are going to be home for it you
// could do a chant." The server finds today's next game for one of the
// household's Sports teams in the calendars (api-server lib/gameChant.ts) and
// sends only `{ teamShort, sport, startsAt }` (summary.game). Five minutes
// before the start the screen pops up "Wolves · tip-off at 7:00", claps a
// rhythm and Homie says a short chant ("Let's go Wolves! Tip-off in five!"),
// once per game (remembered in localStorage, so a reload doesn't repeat it),
// never twice for a team within two hours and at most three times a day.
// The pop-up goes away at the start. components/kiosk/useKioskGameChant.ts
// waits for a quiet moment (never over Talk, a ringing timer, cooking, a
// camera, a PIN pad or the bus countdown, never 10 PM–6 AM, only when sound
// works). Our own lines, a few per sport, taking turns.
//
// A game whose show opens early (`early`; a game at 7 PM or later, or a time sent
// with its show; api-server lib/gameChant.ts openWindows) has its pop-up and
// button then, and nothing at all at its start: no pop-up, claps or chant.
//
// Pure (no React or browser), so test/kiosk-game-chant.test.mjs runs it as is.

export type ChantSport = "basketball" | "football" | "hockey" | "baseball" | "soccer" | "other";
const SPORTS: readonly ChantSport[] = ["basketball", "football", "hockey", "baseball", "soccer", "other"];

export interface ChantGame {
  teamShort: string; sport: ChantSport; startsAt: string; /** startsAt in ms */ at: number;
  /** Its show opens early: on offer between these (ms), and nothing at the start. Only present then. */
  early?: { from: number; until: number };
  /** A Vikings football game in the NFL's months (the server's rule): the game hype may end "Skol!". Only present when true. */
  skol?: true;
  /** A pregame show supplied for this game: the host's, the co-host's and the made-up rookie's lines. Only present when it's whole. */
  show?: ShowLine[];
  /** Not a game: the one-day sample (lib/kioskHypeSample.ts). Only that file sets it; nothing from the summary can. */
  sample?: true;
  /** Not a game: the family news for this day (lib/kioskNewsShow.ts), `show` its lines and `at` the end of its window. Only that file sets it. */
  news?: string;
  /** The news only: where its lists of bits are up to once this show has played (kioskNewsShow.ts). */
  newsNext?: Readonly<Record<"joke" | "trivia" | "forecast" | "interview" | "tale" | "challenge", number>>;
}

export type ShowRole = "host" | "cohost" | "rookie";
const isShowRole = (value: unknown): value is ShowRole => value === "host" || value === "cohost" || value === "rookie";
/**
 * `pauseMs`: a quiet moment before it; `holdMs`: its words stay up at least this long before the next line, however
 * short it is (the news's own jokes and trivia only; nothing supplied has either).
 */
export interface ShowLine { role: ShowRole; text: string; pauseMs?: number; holdMs?: number }

/** The server's limits (lib/gameShowRules.ts), checked again: a show that isn't quite right is no show. */
function showLines(value: unknown): ShowLine[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 24) return null;
  const lines: ShowLine[] = [];
  for (const line of value as Array<{ role?: unknown; text?: unknown } | null>) {
    if (!line || !isShowRole(line.role) || typeof line.text !== "string" || !line.text.trim() || line.text.length > 200) return null;
    lines.push({ role: line.role, text: line.text });
  }
  return lines;
}

/** The chant starts this long before the game, and its pop-up stays until the start. */
export const CHANT_LEAD_MS = 5 * 60_000;
/** localStorage: which games were chanted, and whose turn the next line is. */
export const GAME_CHANT_KEY = "homehub.kiosk.gameChant";
/** A game's entry is kept this long (a game is over long before). */
export const CHANT_KEEP_MS = 2 * 24 * 60 * 60_000;
/** No chant within this long of the same team's last one (a copy of a game, or a run of game-shaped events). */
export const CHANT_TEAM_GAP_MS = 2 * 60 * 60_000;
/** At most this many chants in any 24 hours, whatever the calendars hold. */
export const CHANTS_PER_DAY = 3;

/** summary.game, checked (it's the server's, but an odd one must never break the screen). */
export function chantGame(value: unknown): ChantGame | null {
  if (!value || typeof value !== "object") return null;
  const game = value as { teamShort?: unknown; sport?: unknown; startsAt?: unknown; showAt?: unknown; showUntil?: unknown; skol?: unknown; show?: unknown };
  const teamShort = typeof game.teamShort === "string" ? game.teamShort.replace(/\s+/g, " ").trim() : "";
  // No ":" (the server never sends one): chantedLately reads the team back out of "game:<team>:<start>".
  if (!teamShort || teamShort.length > 40 || teamShort.includes(":")) return null;
  const at = typeof game.startsAt === "string" ? Date.parse(game.startsAt) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const sport = SPORTS.includes(game.sport as ChantSport) ? game.sport as ChantSport : "other";
  const show = showLines(game.show);
  const from = typeof game.showAt === "string" ? Date.parse(game.showAt) : Number.NaN;
  const until = typeof game.showUntil === "string" ? Date.parse(game.showUntil) : Number.NaN;
  return {
    teamShort, sport, startsAt: game.startsAt as string, at,
    ...(from <= until && until <= at ? { early: { from, until } } : {}),
    ...(game.skol === true && sport === "football" ? { skol: true as const } : {}),
    ...(show ? { show } : {}),
  };
}

/** One per game: the team and its start. */
export function chantKey(game: ChantGame): string {
  if (game.news) return `news:${game.news}`;
  return game.sample ? "sample:pregame-show" : `game:${game.teamShort}:${game.startsAt}`;
}

/** When its pop-up, button and pill go: the start, or the end of an early show's time. */
export function showEnd(game: ChantGame): number {
  return game.early?.until ?? game.at;
}

/** Before the five minutes, in them, or over (the game has started). A game whose show opened early has none. */
export function chantWindow(game: ChantGame, now: number): "before" | "open" | "over" {
  if (game.early || now >= game.at) return "over";
  return now >= game.at - CHANT_LEAD_MS ? "open" : "before";
}

/** The pop-up's word for the start: "tip-off at 7:00". */
export const START_WORD: Record<ChantSport, string> = {
  basketball: "tip-off", football: "kickoff", hockey: "puck drop", baseball: "first pitch", soccer: "kickoff", other: "game",
};

/** The start on the screen's own clock: "7:00", "12:05". */
export function startClock(game: ChantGame): string {
  const start = new Date(game.at);
  return clockText(`${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`);
}

/** The real start, for a show hours ahead of it: "tonight at 9:30", "today at 3:00". */
export function startWhen(game: ChantGame): string {
  return `${new Date(game.at).getHours() >= 17 ? "tonight" : "today"} at ${startClock(game)}`;
}

/** "Wolves · tip-off at 7:00", or for an early show "Wolves · tonight at 9:30" */
export function gamePopupTitle(game: ChantGame): string {
  if (game.early) return `${game.teamShort} · ${startWhen(game)}`;
  return `${game.teamShort} · ${START_WORD[game.sport]} at ${startClock(game)}`;
}

/** The pop-up: no chime or line of its own (the chant is its sound), tap to close. */
export function gamePopup(game: ChantGame): PopupItem {
  return { key: chantKey(game), kind: "game", tone: "primary", title: gamePopupTitle(game), detail: `Let's go ${game.teamShort}!`, silent: true };
}

/** How soon, said: "in five", "in two", "in a minute", "any second now". */
export function soonWords(msLeft: number): string {
  const minutes = Math.max(0, Math.min(5, Math.round(msLeft / 60_000)));
  return ["any second now", "in a minute", "in two", "in three", "in four", "in five"][minutes];
}

/**
 * Our own lines, a few per sport, taking turns. {team} is the team's short
 * name, {soon} how soon ("in five"). No real person's catchphrases.
 */
export const CHANT_LINES: Readonly<Record<ChantSport, readonly string[]>> = {
  basketball: [
    "Let's go {team}! Tip-off {soon}!",
    "{team} time! Tip-off {soon}. Who's ready?",
    "Hoops time! Let's go {team}, tip-off {soon}!",
  ],
  football: [
    "Let's go {team}! Kickoff {soon}!",
    "{team} game day! Kickoff {soon}. Get loud!",
    "Helmets on! Let's go {team}, kickoff {soon}!",
  ],
  hockey: [
    "Let's go {team}! Puck drop {soon}!",
    "{team} hockey! Puck drop {soon}. Who's ready?",
    "Skates on! Let's go {team}, puck drop {soon}!",
  ],
  baseball: [
    "Let's go {team}! First pitch {soon}!",
    "Batter up! First pitch {soon}. Let's go {team}!",
    "{team} baseball! First pitch {soon}. Who's ready?",
  ],
  soccer: [
    "Let's go {team}! Kickoff {soon}!",
    "{team} match day! Kickoff {soon}. Get loud!",
  ],
  other: [
    "Let's go {team}! Game time {soon}!",
    "{team} game! It starts {soon}. Who's ready?",
  ],
};

/** The line for this game now; `turn` picks which (it goes up by one each chant). */
export function chantLine(game: ChantGame, now: number, turn: number): string {
  const lines = CHANT_LINES[game.sport];
  const line = lines[Math.abs(Math.trunc(turn)) % lines.length];
  return line.replace(/\{team\}/g, game.teamShort).replace(/\{soon\}/g, soonWords(game.at - now));
}

// ── What the screen remembers ───────────────────────────────────────────────

export interface ChantMemory { said: Record<string, number>; turn: number }

export function readChantMemory(raw: string | null | undefined): ChantMemory {
  try {
    const value = JSON.parse(raw ?? "null") as { said?: unknown; turn?: unknown } | null;
    const said: Record<string, number> = {};
    if (value && value.said && typeof value.said === "object" && !Array.isArray(value.said)) {
      for (const [key, at] of Object.entries(value.said as Record<string, unknown>)) if (typeof at === "number" && Number.isFinite(at)) said[key] = at;
    }
    const turn = typeof value?.turn === "number" && Number.isFinite(value.turn) ? Math.max(0, Math.trunc(value.turn)) : 0;
    return { said, turn };
  } catch {
    return { said: {}, turn: 0 };
  }
}

export function chantSaid(memory: ChantMemory, game: ChantGame): boolean {
  return chantKey(game) in memory.said;
}

/**
 * Once per game means once per team every two hours, and three chants a day at most: a game's
 * key is its team and start, so a copy of the game at another time (a watch party at 7:30, the
 * TV's 7:10) or anyone's run of "Wolves vs Lakers" invitations would otherwise be a new game
 * each time (security review of #295). Team names never hold ":", so the key's prefix is the team.
 */
export function chantedLately(memory: ChantMemory, game: ChantGame, now: number): boolean {
  const recent = Object.entries(memory.said).filter(([, at]) => now - at < 24 * 60 * 60_000);
  return recent.length >= CHANTS_PER_DAY
    || recent.some(([key, at]) => key.startsWith(`game:${game.teamShort}:`) && now - at < CHANT_TEAM_GAP_MS);
}

/** The memory once this game's chant starts: marked said, the next line's turn, old games dropped. */
export function chantMemoryAfter(memory: ChantMemory, game: ChantGame, now: number): ChantMemory {
  const said: Record<string, number> = {};
  for (const [key, at] of Object.entries(memory.said)) if (now - at < CHANT_KEEP_MS) said[key] = at;
  said[chantKey(game)] = now;
  return { said, turn: memory.turn + 1 };
}

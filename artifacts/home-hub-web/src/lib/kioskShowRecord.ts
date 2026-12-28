import type { ChantGame } from "./kioskGameChant.ts";
import type { StageWho } from "./kioskGameStage.ts";

// ── What a show did, for parents to watch again ─────────────────────────────
//
// While the news or a pregame show plays, the player (components/kiosk/
// kioskGameHypePlayer.ts) notes here who began to talk when, the drums and
// horns, and everybody's jumps. If it played to its end (or nearly), that goes
// to the server a few seconds after it's over (POST /api/kiosk/shows/played).
//
// The server doesn't take this screen's word for anything said: a line is only
// ever named, by the name the server gave it with its sound (X-Show-Line).
// Words, voices, the family's name all come from there (api-server
// lib/savedShows.ts). A line with no name (said by the tablet's own voice, or
// before shows are saved) is simply not in it.
//
// Nothing here waits, sounds, or changes the show.

interface Said { names: Array<string | null>; who: StageWho; lineup: boolean; at: number; ms: number | null }
interface Cue { name: string; at: number; ms: number }

export interface ShowRecord {
  /** A line began to be heard (at `heardAt`, on the same clock). `names` may still be filling in. */
  line(names: Array<string | null>, who: StageWho, lineup: boolean, heardAt?: number): { over(): void };
  cue(name: string, ms: number): { over(): void };
  jump(): void;
  /** The last line was heard: a stop after it still counts as played to its end. */
  lastLine(): void;
  /** The show is over. What to send, or null when it isn't one to keep. */
  finish(toItsEnd: boolean): PlayedBody | null;
}
export interface PlayedBody {
  kind: "news" | "game"; team?: string; startsAt?: string; ms: number;
  lines: Array<{ ids: string[]; who: StageWho; lineup?: true; at: number; ms: number }>;
  cues: Cue[]; jumps: number[];
}

export function createShowRecord(game: ChantGame, now: () => number = () => performance.now()): ShowRecord {
  const began = now();
  const at = () => Math.max(0, Math.round(now() - began));
  const lines: Said[] = [];
  const cues: Cue[] = [];
  const jumps: number[] = [];
  let ended = false;
  return {
    line(names, who, lineup, heardAt = now()) {
      const said: Said = { names, who, lineup, at: Math.max(0, Math.round(heardAt - began)), ms: null };
      lines.push(said);
      return { over: () => { said.ms ??= Math.max(0, at() - said.at); } };
    },
    cue(name, ms) {
      const cue: Cue = { name, at: at(), ms };
      cues.push(cue);
      return { over: () => { cue.ms = Math.min(cue.ms, at() - cue.at); } };
    },
    jump() { jumps.push(at()); },
    lastLine() { ended = true; },
    finish(toItsEnd) {
      // The one-day sample isn't the family's show.
      if (!(toItsEnd || ended) || game.sample) return null;
      const ms = at();
      const named = lines.flatMap(line => {
        const ids = line.names.filter((name): name is string => typeof name === "string" && name !== "");
        return ids.length === 0 || line.at > ms ? [] : [{ ids, who: line.who, ...(line.lineup ? { lineup: true as const } : {}), at: line.at, ms: line.ms ?? Math.max(0, ms - line.at) }];
      });
      if (named.length < 2) return null;
      return { ...(game.news ? { kind: "news" } : { kind: "game", team: game.teamShort, startsAt: new Date(game.at).toISOString() }), ms, lines: named, cues, jumps };
    },
  };
}

/** Tells the server. Resolves to the lines whose sound the tablet should drop, so they're asked for (and kept there) again. Never throws. */
export async function sendPlayedShow(body: PlayedBody): Promise<string[]> {
  for (let tries = 0; tries < 2; tries++) {
    try {
      const response = await fetch("/api/kiosk/shows/played", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return [];
      const { forget } = await response.json() as { forget?: unknown };
      return Array.isArray(forget) ? forget.filter((name): name is string => typeof name === "string") : [];
    } catch {
      // The Wi-Fi blinked: once more in a while, then never mind.
      if (tries === 0) await new Promise(resolve => setTimeout(resolve, 30_000));
    }
  }
  return [];
}

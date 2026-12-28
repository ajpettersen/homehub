// The gym screen's congratulations (AJ, 2026-12-24: "speak the kids
// congratulations on the m8"). When a kid finishes their workout at the gym
// screen, one short line in the kitchen's cheer shapes (lib/kioskCheers.ts:
// its openers, names and stars words, the only lines the gym's speech routes
// say; api-server routes/kioskGymSpeech.ts), in the gym's own voice and style
// (Settings → Wall screen → Screens; lib/kioskSpeechRoutes.ts). The kitchen's
// rules (components/kiosk/useKioskCheers.ts), except the gap:
// - kids finishing within CHEER_BATCH_MS of each other are one line
//   ("Nice job, Holden and Daphne! Two stars.");
// - never over other sound (the screen's own speech or a chime), never
//   10 PM–6 AM, only while the screen's sound works, at most CHEERS_A_DAY
//   (30) a day per screen;
// - at least GYM_CHEER_GAP_MS apart, and a cheer inside the gap waits for it
//   (with any that come meanwhile) instead of being dropped. The kitchen's
//   minute drops it: there a cheer is a small bonus for a chore, but in the
//   gym two or three kids doing their own workouts finish one after another,
//   and with a minute's gap the second would hear nothing.
// The server lets a household's gym screens make 12 fresh lines a minute and
// 60 a day on top of the usual speech caps; a 15 s gap is at most 4 lines
// (8 parts) a minute, and a line said before comes from the cache.

import {
  CHEERS_A_DAY, CHEER_BATCH_MS, CHEER_WAIT_MS, cheerLine, cheerName, cheerSaid, cheerTurn, readCheerLog,
  type CheerEvent, type CheerLog,
} from "@/lib/kioskCheers";

/** At least this long between two of the gym's cheers (the kitchen's is a minute). */
export const GYM_CHEER_GAP_MS = 15_000;
/** Where the gym screen counts its cheers (its own, so a browser that is both screens counts each). */
export const GYM_CHEER_LOG_KEY = "homehub.gym.cheers";

/**
 * When a batch whose first cheer came at `firstAt` may be said: after the
 * batch wait, and GYM_CHEER_GAP_MS after the last one said. Null when today's
 * CHEERS_A_DAY have been said.
 */
export function gymCheerDueAt(log: CheerLog | null, today: string, firstAt: number): number | null {
  const batchEnds = firstAt + CHEER_BATCH_MS;
  if (!log || log.day !== today) return batchEnds;
  if (log.count >= CHEERS_A_DAY) return null;
  return Math.max(batchEnds, log.lastAt + GYM_CHEER_GAP_MS);
}

export interface GymCheerDeps {
  now(): number;
  /** The screen's local date, YYYY-MM-DD. */
  today(): string;
  /** Nothing may be said now and none should wait: quiet hours, or the screen's sound still locked. */
  muted(): boolean;
  /** Wait a moment: the screen is making sound (or became muted). */
  busy(): boolean;
  /** Homie's style for this screen and today's hype sets (lib/kioskSpeechStyle.ts). */
  style(): string;
  sets(): readonly string[];
  readLog(): string | null;
  writeLog(value: string): void;
  say(line: string): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/** The gym's cheer queue: `add` a kid's finish (from the cheer bus); `stop` drops what's waiting. */
export function gymCheers(deps: GymCheerDeps): {
  add(event: CheerEvent): void;
  /**
   * A character's line (lib/gymCharacters.ts) in place of the cheer still waiting for `kid` ("all": every cheer
   * waiting): `say` is called at once and the line counts as one of the day's, with the same gap, quiet hours and
   * locked sound. False, and nothing changes, when it can't be said right now or that cheer isn't waiting any more,
   * so a finish is never said twice.
   */
  instead(kid: string | "all", say: () => void): boolean;
  stop(): void;
} {
  let batch: CheerEvent[] = [];
  let firstAt = 0;
  let timer: unknown = null;
  const readLog = (): CheerLog | null => {
    try { return readCheerLog(deps.readLog()); } catch { return null; }
  };
  const later = (ms: number) => { timer = deps.setTimer(flush, Math.max(0, ms)); };
  function flush() {
    timer = null;
    if (!batch.length) return;
    const now = deps.now();
    const day = deps.today();
    const log = readLog();
    const due = gymCheerDueAt(log, day, firstAt);
    // Today's 30 are said.
    if (due === null) { batch = []; return; }
    if (now < due) return later(due - now);
    if (deps.busy()) {
      // Wait for the other sound to finish; a cheer much later is just odd.
      if (now - due < CHEER_WAIT_MS) later(500);
      else batch = [];
      return;
    }
    const events = batch;
    batch = [];
    // Openers (and in hype, the season's sets) take turns through the day.
    const turn = log && log.day === day ? log.count : 0;
    const { words, pick } = cheerTurn(deps.style(), deps.sets(), turn);
    const line = cheerLine(events, pick, words);
    if (!line) return;
    try { deps.writeLog(JSON.stringify(cheerSaid(log, day, now))); } catch { /* private mode */ }
    deps.say(line);
  }
  return {
    add(event) {
      if (deps.muted()) return;
      if (!batch.length) firstAt = deps.now();
      batch.push(event);
      if (timer === null) later(CHEER_BATCH_MS);
    },
    instead(kid, say) {
      const rest = kid === "all" ? [] : batch.filter(event => event.name !== kid);
      if (rest.length === batch.length || deps.muted() || deps.busy()) return false;
      const now = deps.now();
      const day = deps.today();
      const log = readLog();
      const due = gymCheerDueAt(log, day, now - CHEER_BATCH_MS);
      if (due === null || due > now) return false;
      batch = rest;
      if (!batch.length && timer !== null) { deps.clearTimer(timer); timer = null; }
      try { deps.writeLog(JSON.stringify(cheerSaid(log, day, now))); } catch { /* private mode */ }
      say();
      return true;
    },
    stop() {
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
      batch = [];
    },
  };
}

/** One finish a day per kid and workout. */
export function gymFinishKey(day: string, name: string, workout: string): string {
  return `${day}|${name.trim().toLowerCase()}|${workout.trim().toLowerCase()}`;
}

/**
 * Turns lib/gymKids.ts's finishes into cheers, each kid and workout once a day (the server already pays
 * once, and a finished workout can't be undone; this keeps a repeated announcement from being said twice).
 * Only the first name goes on (cheerName): the server says cheers naming the household's children only.
 */
export function finishCheerer(today: () => string, say: (event: CheerEvent) => void) {
  const cheered = new Set<string>();
  return (finish: { name: string; stars: number; workout: string }) => {
    const first = cheerName(finish.name);
    if (!first) return;
    const key = gymFinishKey(today(), first, finish.workout);
    if (cheered.has(key)) return;
    cheered.add(key);
    say({ name: first, stars: finish.stars });
  };
}

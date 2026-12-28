// Penny Playbook, Big Walt and Bo Biscuit drop by the gym screen (the owner,
// 2026-12-28: "make some appearances from time to time, like after a workout's
// completed"). When a kid finishes, about one time in three one of them pops up
// beside "Great job!" with a line (lib/gymCharacterLines.ts); once a day, when
// every kid with a workout today has finished, all three do. It stays a
// surprise: chooseAppearance is the one place that decides, never the same
// character twice in a row, and what it decided is kept before anything shows,
// so a reload or a repeated finish can't bring one back. A kid who gets nobody
// still gets the congratulations as ever. Kids' finishes only (onKidFinished):
// nothing here knows about parents' workouts, exercises or scores.
//
// Drawn by components/kiosk/KioskGymCharacter.tsx, from KioskGymCongrats.tsx.
// Said by the gym's own voice rules (lib/gymCheers.ts `instead`), in place of
// that finish's cheer. Pure but for the small registry at the end.

import { cheerName } from "./kioskCheers.ts";
import { ALL_DONE_LINES, CHARACTER_LINES, GYM_CHARACTERS, characterLine, type GymCharacter } from "./gymCharacterLines.ts";

export interface Appearance {
  /** One of them, or all three. */
  who: GymCharacter | "all";
  /** Whose line it is. */
  speaker: GymCharacter;
  text: string;
  /** The kid who finished, as the cheers name them. */
  kid: string;
}

/** One finish in this many brings somebody. */
export const APPEAR_ONE_IN = 3;
/** They stay about this long, or until their line is over, but never past the second. */
export const APPEAR_MS = 5_000;
export const APPEAR_MAX_MS = 8_000;
/** localStorage: today's decisions and who came last. Finishes as short hashes, never a name or a line. */
export const GYM_CHARACTERS_KEY = "homehub.gym.characters";

interface CharacterMemory {
  day: string;
  /** Today's finishes already decided. */
  decided: string[];
  /** All three have been here today. */
  all: boolean;
  /** The last one to come alone, on any day. */
  last: GymCharacter | null;
  /** Each one's last line, so it isn't the next one too. */
  lines: Partial<Record<GymCharacter, number>>;
}

function readMemory(raw: string | null): CharacterMemory {
  const fresh: CharacterMemory = { day: "", decided: [], all: false, last: null, lines: {} };
  try {
    const stored = JSON.parse(raw ?? "null") as Partial<CharacterMemory> | null;
    if (!stored || typeof stored !== "object") return fresh;
    const lines = (stored.lines && typeof stored.lines === "object" ? stored.lines : {}) as Record<string, unknown>;
    return {
      day: typeof stored.day === "string" ? stored.day : "",
      decided: Array.isArray(stored.decided) ? stored.decided.filter((key): key is string => typeof key === "string") : [],
      all: stored.all === true,
      last: GYM_CHARACTERS.find(who => who === stored.last) ?? null,
      lines: Object.fromEntries(GYM_CHARACTERS.flatMap(who => (Number.isInteger(lines[who]) ? [[who, lines[who]]] : []))),
    };
  } catch {
    return fresh;
  }
}

/** A finish today, as it's remembered. */
export function finishKey(kid: string, workout: string): string {
  let hash = 0x811c9dc5;
  for (const char of `${kid.trim().toLowerCase()}|${workout.trim().toLowerCase()}`) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(36);
}

/** Whether every workout on the kids' cards is done, counting the finishes heard (`finished`, finishKeys) before the cards show them. */
export function everyKidDone(workouts: ReadonlyArray<{ kidName: string; name: string; finished: boolean }>, finished: ReadonlySet<string>): boolean {
  return workouts.length > 0 && workouts.every(workout => workout.finished || finished.has(finishKey(workout.kidName, workout.name)));
}

/**
 * Who comes for this finish, if anybody, and what to keep: store `memory`
 * before showing anything. `random` gives 0 up to 1, as Math.random.
 */
export function chooseAppearance(
  finish: { day: string; name: string; workout: string; everyoneDone: boolean }, raw: string | null, random: () => number,
): { appearance: Appearance | null; memory: string } {
  const before = readMemory(raw);
  const memory: CharacterMemory = before.day === finish.day ? before : { ...before, day: finish.day, decided: [], all: false };
  const key = finishKey(finish.name, finish.workout);
  const kid = cheerName(finish.name);
  // Decided already (a repeated finish), or a name the server wouldn't say.
  if (!kid || memory.decided.includes(key)) return { appearance: null, memory: JSON.stringify(memory) };
  memory.decided = [...memory.decided, key];
  const pick = <T,>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  const line = (who: GymCharacter, lines: readonly string[]): string => characterLine(lines[pick(lines.map((_, i) => i).filter(i => i !== memory.lines[who]))], kid);

  let appearance: Appearance | null = null;
  if (finish.everyoneDone && !memory.all) {
    memory.all = true;
    const speaker = pick(GYM_CHARACTERS);
    appearance = { who: "all", speaker, text: pick(ALL_DONE_LINES[speaker]), kid };
  } else if (random() < 1 / APPEAR_ONE_IN) {
    const who = pick(GYM_CHARACTERS.filter(each => each !== memory.last));
    const text = line(who, CHARACTER_LINES[who]);
    memory.last = who;
    memory.lines = { ...memory.lines, [who]: CHARACTER_LINES[who].findIndex(template => characterLine(template, kid) === text) };
    appearance = { who, speaker: who, text, kid };
  }
  return { appearance, memory: JSON.stringify(memory) };
}

// ── Saying it ───────────────────────────────────────────────────────────────

/** Who the lines belong to in the speech queue, so closing one drops only its own. */
export const CHARACTER_OWNER = "gym-character";
/**
 * Says an appearance's line in place of the finish's cheer; resolves when it's
 * over. Null when it can't be said just now (quiet hours, sound still locked,
 * a cheer a moment ago…): they come by without a sound, and the cheer follows
 * its own rules as if nobody had.
 */
export type CharacterVoice = (appearance: Appearance, onFirstSound: () => void) => Promise<void> | null;
let voice: CharacterVoice | null = null;
/** The gym screen's voice while it shows (useGymCheers.ts); never in the signed-in preview, which is silent. */
export function setCharacterVoice(next: CharacterVoice | null): void {
  voice = next;
}
export function sayAppearance(appearance: Appearance, onFirstSound: () => void): Promise<void> | null {
  return voice?.(appearance, onFirstSound) ?? null;
}

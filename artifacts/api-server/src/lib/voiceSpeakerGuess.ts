// Who said the wake name, as the wall tablet guessed it from the taught
// voices (Settings → Voice → Teach Homie a voice). The owner's choice
// (AJ, 2026-12-17): "Guess by voice, and if they really don't know then ask."
//
// A LABEL ONLY. The guess may fill in exactly three things:
//   - who a grocery ask is from, when no name was said
//     (routes/kioskVoice.ts askForGrocery),
//   - who a "remind me" / no-name voice reminder is for (addReminder), and
//   - the answer to "who am I?" / "do you know who's talking?" (answerWhoIsTalking),
//     which saves nothing.
// A name said out loud always wins. Never stars, money, chores, rewards,
// PINs, cameras, thermostats or anything that changes or unlocks something:
// siblings can sound alike, and anyone at the screen can say a name anyway.
// test:voice-speaker-guess fails if any other file imports this module or
// anything else calls its readers.
//
// The tablet only ever holds an opaque per-person key (lib/wakeVoices.ts
// speakerKey: an HMAC of household, member and wake name). The guess counts
// only on the turn right after a wake (never a tap, never a follow-up), only
// when the tablet was sure, and only for a parent or child of this household
// whose voice is taught for the current wake name. It's never given to the
// AI, stored as such, or logged: the log gets "sure", "unsure" or "none".
import { timingSafeEqual } from "node:crypto";
import { getWakeSettings } from "./kioskWakeSettings";
import { taughtSpeakerKeys } from "./wakeVoices";

const KEY_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

interface Turn { wake: boolean; key: string | null; sure: boolean }
// What each turn's guess holds, readable only inside this file.
const held = new WeakMap<SpeakerGuess, Turn>();

/** One turn's guess, as the screen sent it. Opaque outside this file. */
export class SpeakerGuess {
  private constructor() {}

  /**
   * The screen's `speaker` field for this turn. It counts only on the turn
   * right after a wake (`viaWake`, not a follow-up), and only as a
   * well-formed key; anything else is a turn with no guess.
   */
  static fromRequest(value: unknown, turn: { followUp: boolean; viaWake: boolean }): SpeakerGuess {
    const guess = new SpeakerGuess();
    const wake = turn.viaWake && !turn.followUp;
    let key: string | null = null;
    let sure = false;
    if (wake && value && typeof value === "object") {
      const said = value as { key?: unknown; sure?: unknown };
      if (typeof said.key === "string" && KEY_SHAPE.test(said.key) && typeof said.sure === "boolean") {
        key = said.key;
        sure = said.sure;
      }
    }
    held.set(guess, { wake, key, sure });
    return guess;
  }
}

/** For the log line: "sure", "unsure" or "none" on a wake turn; nothing on a tap or follow-up. Never the key. */
export function speakerLogKind(guess: SpeakerGuess | null | undefined): "sure" | "unsure" | "none" | undefined {
  const turn = guess ? held.get(guess) : undefined;
  if (!turn?.wake) return undefined;
  return turn.key === null ? "none" : turn.sure ? "sure" : "unsure";
}

function sameKey(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

type Person = { id: number; role: string };
/** A taught person's key for the current wake name (lib/wakeVoices.ts taughtSpeakerKeys). */
export interface TaughtKey { memberId: number; key: string }
type Resolved<T> = { kind: "sure"; member: T } | { kind: "unsure" } | { kind: "cant" };

/**
 * The rule, without the database: `cant` on a tap or follow-up, or with
 * nobody in `family` taught (only parents and children count, never a pet);
 * `sure` with the person when the tablet was sure and the key is one of
 * theirs (compared in constant time); otherwise `unsure`. Called only from
 * this file (and its test).
 */
export function resolveSpeaker<T extends Person>(guess: SpeakerGuess | null | undefined, taught: TaughtKey[], family: T[]): Resolved<T> {
  const turn = guess ? held.get(guess) : undefined;
  if (!turn?.wake) return { kind: "cant" };
  const people = taught.flatMap(person => {
    const member = family.find(candidate => candidate.id === person.memberId && (candidate.role === "parent" || candidate.role === "child"));
    return member ? [{ member, key: person.key }] : [];
  });
  if (people.length === 0) return { kind: "cant" };
  const key = turn.key;
  const match = turn.sure && key !== null ? people.find(person => sameKey(person.key, key)) : undefined;
  return match ? { kind: "sure", member: match.member } : { kind: "unsure" };
}

/** The taught keys for the current wake name; none when the wake name is off. */
async function loadTaught(householdId: number): Promise<TaughtKey[]> {
  const settings = await getWakeSettings(householdId);
  if (!settings.enabled || !settings.wakeName) return [];
  return taughtSpeakerKeys(householdId, settings.wakeName);
}

/**
 * The family member a sure guess points to. Null for a tap, a follow-up, an
 * unsure guess, a key that isn't a taught person's for the current wake name,
 * or any failure: the caller then does what it does with no name. Never throws.
 */
async function whoSpoke<T extends Person>(guess: SpeakerGuess | null | undefined, householdId: number, family: T[]): Promise<T | null> {
  const turn = guess ? held.get(guess) : undefined;
  if (!turn?.wake || !turn.sure || turn.key === null) return null;
  try {
    const answer = resolveSpeaker(guess, await loadTaught(householdId), family);
    return answer.kind === "sure" ? answer.member : null;
  } catch {
    return null;
  }
}

/** Who a grocery ask said with no name is from (routes/kioskVoice.ts askForGrocery only). */
export function groceryAskerByVoice<T extends Person>(guess: SpeakerGuess | null | undefined, householdId: number, family: T[]): Promise<T | null> {
  return whoSpoke(guess, householdId, family);
}

/** Who a "remind me" / no-name reminder is for (routes/kioskVoice.ts addReminder only). */
export function reminderPersonByVoice<T extends Person>(guess: SpeakerGuess | null | undefined, householdId: number, family: T[]): Promise<T | null> {
  return whoSpoke(guess, householdId, family);
}

/**
 * "Who am I?" (routes/kioskVoice.ts answerWhoIsTalking only): `sure` with the
 * person; `unsure` on a wake turn when someone here is taught but the guess
 * isn't sure (it then asks "Who's this?"); `cant` on a tap or follow-up, with
 * the wake name off, or with nobody taught. Read-only. Never throws.
 */
export async function whoIsTalking<T extends Person>(guess: SpeakerGuess | null | undefined, householdId: number, family: T[]): Promise<Resolved<T>> {
  const turn = guess ? held.get(guess) : undefined;
  if (!turn?.wake) return { kind: "cant" };
  try {
    return resolveSpeaker(guess, await loadTaught(householdId), family);
  } catch {
    return { kind: "cant" };
  }
}

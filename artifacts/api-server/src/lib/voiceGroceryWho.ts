/**
 * "Add Takis to the grocery list" with no name said, and Homie couldn't tell
 * whose voice it was (lib/voiceSpeakerGuess.ts): the ask is filed from "Wall
 * screen" at once, then Homie asks "Who's asking? Just say your name." The
 * answer right after ("Holden", "it's Holden") moves that ask to Holden;
 * silence, or a name that isn't a family member's, leaves it from the wall
 * screen. Owner's choice (AJ, 2026-12-17): "and if they really don't know
 * then ask".
 *
 * Pattern only, like "Who's the reminder for?" (lib/voiceReminderWho.ts).
 * What's kept between turns is in memory only, per household, for two
 * minutes: the ask's row id. Never in the database or logs.
 */
export interface PendingGroceryWho {
  /** The grocery ask filed from "Wall screen", which the answer moves. */
  requestId: number;
  /** What was heard on the turn that asked: only an answer right after that turn counts. */
  heard: string;
  at: number;
}

const PENDING_MS = 2 * 60_000;
const pending = new Map<number, PendingGroceryWho>();

export function holdGroceryWho(householdId: number, requestId: number, now = Date.now()): void {
  pending.set(householdId, { requestId, heard: "", at: now });
}

/** The ask waiting on this answer, if the last turn asked for it; taken once. */
export function takeGroceryWho(householdId: number, lastHeard: string | undefined, now = Date.now()): PendingGroceryWho | null {
  const item = pending.get(householdId);
  if (!item) return null;
  if (now - item.at > PENDING_MS) {
    pending.delete(householdId);
    return null;
  }
  if (lastHeard === undefined || item.heard !== lastHeard) return null;
  pending.delete(householdId);
  return item;
}

/** Peek without taking (to tell whether this request asked). */
export function pendingGroceryWho(householdId: number): PendingGroceryWho | null {
  return pending.get(householdId) ?? null;
}

export function forgetGroceryWho(householdId: number): void {
  pending.delete(householdId);
}

/** At the end of the request that asked: ties the ask to what was heard, so only the next turn can answer it. */
export function claimGroceryWho(householdId: number, heard: string): void {
  const item = pending.get(householdId);
  if (item && item.heard === "") item.heard = heard;
}

/** At the start of each request: one the last request filed but never asked about is let go. */
export function dropUnclaimedGroceryWho(householdId: number): void {
  if (pending.get(householdId)?.heard === "") pending.delete(householdId);
}

/** Said when the answer names nobody in the family: the ask stays from the wall screen. */
export const GROCERY_WHO_UNKNOWN_REPLY = "I don't know that name, so it's from the wall screen. A parent will still see it.";

/** "Okay, I'll tell a parent it's from Holden." */
export function groceryWhoReply(firstName: string): string {
  return `Okay, I'll tell a parent it's from ${firstName}.`;
}

// A lookup's answer while the wall screen says "Let me look that up"
// (LOOKUP_FILLER): /kiosk/voice/command answers with the filler and an id the
// moment a search starts, and the screen collects the real answer from
// /kiosk/voice/lookup. The same for the rest of an answer whose first
// sentence went out early (the body's `said`). Only in this server's memory, for one minute, single
// use, and only for the household that asked. The id is random (a UUID), so
// one screen can't guess another's.
import { randomUUID } from "node:crypto";

export const PENDING_LOOKUP_MS = 60_000;
export const PENDING_LOOKUP_MAX = 50;

/** `said`: the reply's first part, already said from /command's early answer; only the rest is new. */
export type CommandBody = { heard: string; action: Record<string, unknown>; actions?: unknown[]; reply: string; expectsReply?: boolean; said?: string };

const pending = new Map<string, { householdId: number; at: number; body: Promise<CommandBody> }>();

export function holdLookup(householdId: number, body: Promise<CommandBody>, now = Date.now()): string {
  for (const [id, entry] of pending) if (now - entry.at > PENDING_LOOKUP_MS) pending.delete(id);
  // Oldest first, so the map can't grow.
  for (const id of pending.keys()) {
    if (pending.size < PENDING_LOOKUP_MAX) break;
    pending.delete(id);
  }
  const id = randomUUID();
  pending.set(id, { householdId, at: now, body });
  return id;
}

/** The answer for this household's id, once; null if it's unknown, someone else's, used or too old. */
export function takeLookup(householdId: number, id: unknown, now = Date.now()): Promise<CommandBody> | null {
  if (typeof id !== "string") return null;
  const entry = pending.get(id);
  if (!entry || entry.householdId !== householdId) return null;
  pending.delete(id);
  return now - entry.at > PENDING_LOOKUP_MS ? null : entry.body;
}

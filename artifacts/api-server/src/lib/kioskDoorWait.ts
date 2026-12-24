// The wall screen asking what its door pop-ups show (routes/kioskRing.ts),
// and waiting for the answer to change, so a ring or motion reaches the
// screen the moment it's noted (by Ring's push or the parents' doorbell
// watch) instead of on its next 20-second look.
//
// Reads only the memory of recent rings and motion (lib/ringDoorEvents.ts)
// and the allowed cameras the caller passes in; never asks the provider
// anything. A screen says what it shows (`seen`, the tag of the last answer)
// and is answered only when that would change, or after DOOR_WAIT_MS:
// something noted at a camera the screen may not show wakes the wait but
// never ends it, so how long an answer took says nothing about other cameras.

import { DOORBELL_POPUP_MS, doorEventsForScreen, doorTag, type KioskDoorbell, type KioskDoorEvent, type WallCamera } from "./kioskDoorbell";
import { doorEvents, doorVersion, waitForDoorChange } from "./ringDoorEvents";

/** The longest a screen's ask waits (it asks again at once after). */
export const DOOR_WAIT_MS = 25_000;
/** An answer that didn't wait (pages from before, or too many waiting): ask again after this, as before. */
export const DOOR_POLL_MS = 20_000;
/** Screens waiting at once, per household and for the whole server. */
export const DOOR_WAITERS_PER_HOUSEHOLD = 4;
export const DOOR_WAITERS_SERVER = 40;

export interface DoorAllowed { cameras: WallCamera[]; motionKeys: ReadonlySet<string> }

export interface DoorAnswer {
  /** The older single-ring answer, for pages from before motion. */
  doorbell: KioskDoorbell | null;
  events: KioskDoorEvent[];
  /** The tag to send back as `v`. */
  v: string;
  /** When to ask again: 0 = at once (and wait there). */
  waitMs: number;
}

let waitingTotal = 0;
const waiting = new Map<number, number>();

async function shown(householdId: number, allowed: (householdId: number, now: number) => Promise<DoorAllowed>) {
  // The allowed cameras first, every time (cached, lib/kioskDoorCameras.ts): an answer takes as long whether
  // or not anything happened anywhere, so its timing says nothing about cameras the screen may not show.
  const { cameras, motionKeys } = await allowed(householdId, Date.now());
  const now = Date.now();
  return doorEventsForScreen(doorEvents(householdId, DOORBELL_POPUP_MS + 60_000, now), cameras, motionKeys, now);
}

/**
 * What the household's screen should show now. With `seen` (the tag it
 * shows), waits up to `waitMs` until that changes. Null when `signal`
 * aborted while waiting (the screen went away: nothing to answer).
 */
export async function answerDoor(
  householdId: number,
  seen: string | null,
  allowed: (householdId: number, now: number) => Promise<DoorAllowed>,
  signal?: AbortSignal,
  waitMs = DOOR_WAIT_MS,
): Promise<DoorAnswer | null> {
  let version = doorVersion(householdId);
  let answer = await shown(householdId, allowed);
  const reply = (next: number): DoorAnswer => ({ doorbell: answer.doorbell, events: answer.events, v: doorTag(answer.events), waitMs: next });
  if (seen === null) return reply(DOOR_POLL_MS);
  if (doorTag(answer.events) !== seen) return reply(0);
  if ((waiting.get(householdId) ?? 0) >= DOOR_WAITERS_PER_HOUSEHOLD || waitingTotal >= DOOR_WAITERS_SERVER) return reply(DOOR_POLL_MS);
  waiting.set(householdId, (waiting.get(householdId) ?? 0) + 1);
  waitingTotal += 1;
  try {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0 || signal?.aborted) break;
      // A new event, or just after a shown pop-up ends.
      const until = answer.nextChangeAt === null ? left : Math.min(left, Math.max(0, answer.nextChangeAt - Date.now()) + 50);
      await waitForDoorChange(householdId, version, until, signal);
      version = doorVersion(householdId);
      answer = await shown(householdId, allowed);
      if (doorTag(answer.events) !== seen) break;
    }
  } finally {
    waitingTotal -= 1;
    const left = (waiting.get(householdId) ?? 1) - 1;
    if (left > 0) waiting.set(householdId, left);
    else waiting.delete(householdId);
  }
  if (signal?.aborted) return null;
  return reply(0);
}

/** For tests: screens waiting now. */
export function doorWaitersNow(): number {
  return waitingTotal;
}

// Rings and motion HomeHub heard about lately, per household, in memory only.
//
// Two sources fill it: Ring's own push (lib/ringPushListener.ts), the moment
// Ring sends one, and the parents' doorbell watch (lib/parentAlertsRing.ts),
// which reads doorbell history while push isn't trusted. Three readers use
// it, none of them calling Ring: the wall screen's pop-ups
// (GET /api/kiosk/ring/doorbell, which can wait here for the next change),
// the parents' doorbell push, and Home's "At the door" card between its Ring
// reads.
//
// What's kept per event: a keyed hash of Ring's device id (never the id
// itself), Ring's name for the camera, doorbell or camera, ring or motion,
// and the time. Nothing else from Ring's message is kept. Kept KEEP_MS (a day
// and a bit, so Home's "today" count holds), at most MAX_PER_HOUSEHOLD, and
// gone on a restart, a disconnect or a reconnect.

export type DoorEventKind = "ring" | "motion";

export interface DoorEvent {
  /** deviceKey (lib/ringDeviceKey.ts): an HMAC of Ring's device id, never the id. */
  deviceKey: string;
  /** Ring's name for the device (parents only; the wall screen uses the family's own name for it). */
  name: string;
  deviceKind: "doorbell" | "camera";
  kind: DoorEventKind;
  /** When it happened (ms). */
  at: number;
  source: "push" | "watch";
  /**
   * Motion only: the first motion at this camera MOTION_BURST_MS after the
   * last one marked so. Decided once, when it's noted, so the wall screen's
   * "at most one motion pop-up per camera every 2 minutes" never changes its
   * mind about an event it already showed (lib/kioskDoorbell.ts).
   */
  burst?: boolean;
}

export const KEEP_MS = 26 * 60 * 60_000;
export const MAX_PER_HOUSEHOLD = 300;
/** The same camera and kind this close together is one event (push and the watch both saw it, or Ring sent it twice). */
export const SAME_EVENT_MS = 15_000;
/** See `burst`. */
export const MOTION_BURST_MS = 2 * 60_000;

interface Waiter { version: number; resolve: () => void }
interface Household { events: DoorEvent[]; version: number; waiters: Set<Waiter> }

const households = new Map<number, Household>();
const listeners = new Set<(householdId: number, event: DoorEvent) => void>();

function householdFor(householdId: number): Household {
  let found = households.get(householdId);
  if (!found) {
    found = { events: [], version: 1, waiters: new Set() };
    households.set(householdId, found);
  }
  return found;
}

function bump(found: Household): void {
  found.version += 1;
  for (const waiter of found.waiters) waiter.resolve();
  found.waiters.clear();
}

/**
 * Notes one event. False when it was already known (same camera and kind
 * within SAME_EVENT_MS), too old, or from the future.
 */
export function noteDoorEvent(householdId: number, event: DoorEvent, now = Date.now()): boolean {
  if (!Number.isFinite(event.at) || now - event.at > KEEP_MS || event.at > now + 60_000) return false;
  const found = householdFor(householdId);
  if (found.events.some(seen => seen.deviceKey === event.deviceKey && seen.kind === event.kind && Math.abs(seen.at - event.at) < SAME_EVENT_MS)) return false;
  found.events = found.events.filter(seen => now - seen.at <= KEEP_MS);
  const kept: DoorEvent = {
    deviceKey: event.deviceKey,
    name: event.name.slice(0, 60),
    deviceKind: event.deviceKind === "doorbell" ? "doorbell" : "camera",
    kind: event.kind === "ring" ? "ring" : "motion",
    at: event.at,
    source: event.source === "push" ? "push" : "watch",
  };
  if (kept.kind === "motion") {
    const lastBurst = found.events.reduce((latest, seen) =>
      seen.deviceKey === kept.deviceKey && seen.kind === "motion" && seen.burst && seen.at <= kept.at ? Math.max(latest, seen.at) : latest, -Infinity);
    kept.burst = kept.at - lastBurst >= MOTION_BURST_MS;
  }
  found.events.push(kept);
  found.events.sort((a, b) => a.at - b.at);
  if (found.events.length > MAX_PER_HOUSEHOLD) found.events.splice(0, found.events.length - MAX_PER_HOUSEHOLD);
  bump(found);
  for (const listener of listeners) {
    try {
      listener(householdId, { ...kept });
    } catch {
      // A listener's problem is its own.
    }
  }
  return true;
}

/** The household's events from the last `withinMs`, oldest first. Copies. */
export function doorEvents(householdId: number, withinMs = KEEP_MS, now = Date.now()): DoorEvent[] {
  const found = households.get(householdId);
  if (!found) return [];
  return found.events.filter(event => now - event.at <= withinMs && event.at <= now + 60_000).map(event => ({ ...event }));
}

/** Changes with every event noted (and on forget), so a waiting screen knows when to look again. */
export function doorVersion(householdId: number): number {
  return households.get(householdId)?.version ?? 1;
}

/**
 * Resolves as soon as the household's version is no longer `version` (at
 * once if it already isn't), after `timeoutMs`, or when `signal` aborts.
 * Never rejects.
 */
export function waitForDoorChange(householdId: number, version: number, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  const found = householdFor(householdId);
  if (found.version !== version || signal?.aborted || timeoutMs <= 0) return Promise.resolve();
  return new Promise<void>(resolve => {
    let timer: NodeJS.Timeout | null = null;
    const waiter: Waiter = {
      version,
      resolve: () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      },
    };
    const done = () => {
      found.waiters.delete(waiter);
      waiter.resolve();
    };
    timer = setTimeout(done, timeoutMs);
    signal?.addEventListener("abort", done, { once: true });
    found.waiters.add(waiter);
  });
}

/** Hears every new event (the parents' doorbell push uses this to go at once). */
export function onDoorEvent(listener: (householdId: number, event: DoorEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Ring disconnected or another account connected: the old account's events go. Waiting screens look again. */
export function forgetDoorEvents(householdId: number): void {
  const found = households.get(householdId);
  if (!found) return;
  found.events = [];
  bump(found);
}

/** For tests. */
export function resetDoorEvents(): void {
  for (const found of households.values()) {
    for (const waiter of found.waiters) waiter.resolve();
  }
  households.clear();
  listeners.clear();
}

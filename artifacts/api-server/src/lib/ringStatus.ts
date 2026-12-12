// The Ring account's devices and recent events for the signed-in app, cached
// per household. Ring is unofficial, so it is asked at most every two
// minutes, and only while a parent has the page open; a failure is
// remembered for a minute. Read-only: see lib/ringClient.ts.

import { RingError, fetchRing, ringProblemMessage, type RingDevice, type RingEvent, type RingTokenStore } from "./ringClient";

export const RING_TTL_MS = 2 * 60_000;
export const RING_FAILURE_TTL_MS = 60_000;

export interface RingSnapshot {
  /** False until a parent connects Ring: nothing to show, not an error. */
  connected: boolean;
  devices: RingDevice[];
  events: RingEvent[];
  /** Some device's events couldn't be read; the list may be missing some. */
  eventsPartial: boolean;
  problem: string | null;
  problemMessage: string | null;
  /** When Ring last answered (ISO time). */
  readAt: string | null;
}

type Entry = { expiresAt: number; snapshot: RingSnapshot };
const cache = new Map<number, Entry>();
const inFlight = new Map<number, Promise<Entry>>();
const generations = new Map<number, number>();

export function forgetRingCache(householdId: number): void {
  cache.delete(householdId);
  inFlight.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

export async function getRingSnapshot(householdId: number, store: RingTokenStore, now: () => number = Date.now): Promise<RingSnapshot> {
  const cached = cache.get(householdId);
  if (cached && cached.expiresAt > now()) return cached.snapshot;
  const pending = inFlight.get(householdId);
  if (pending) return (await pending).snapshot;
  const generation = generations.get(householdId) ?? 0;
  const work = (async (): Promise<Entry> => {
    const at = now();
    try {
      const reading = await fetchRing(householdId, store, now);
      return { expiresAt: at + RING_TTL_MS, snapshot: { connected: true, ...reading, problem: null, problemMessage: null, readAt: new Date(at).toISOString() } };
    } catch (error) {
      const problem = error instanceof RingError ? error.problem : "unavailable";
      // Not connected, or the database couldn't say (the table isn't there before
      // migration 0088) and nothing was ever read: nothing to show, not a warning.
      if (problem === "not_connected" || (!(error instanceof RingError) && cache.get(householdId)?.snapshot.connected !== true)) {
        return { expiresAt: at + RING_FAILURE_TTL_MS, snapshot: { connected: false, devices: [], events: [], eventsPartial: false, problem: null, problemMessage: null, readAt: null } };
      }
      // Keep what Ring last said, with its time, while Ring is unreachable.
      const last = cache.get(householdId)?.snapshot;
      const keep = problem !== "reconnect" && last?.connected === true;
      return {
        expiresAt: at + RING_FAILURE_TTL_MS,
        snapshot: {
          connected: true,
          devices: keep ? last.devices : [],
          events: keep ? last.events : [],
          eventsPartial: keep ? last.eventsPartial : false,
          problem,
          problemMessage: ringProblemMessage(problem),
          readAt: keep ? last.readAt : null,
        },
      };
    }
  })();
  inFlight.set(householdId, work);
  try {
    const entry = await work;
    if ((generations.get(householdId) ?? 0) === generation) cache.set(householdId, entry);
    return entry.snapshot;
  } finally {
    if (inFlight.get(householdId) === work) inFlight.delete(householdId);
  }
}

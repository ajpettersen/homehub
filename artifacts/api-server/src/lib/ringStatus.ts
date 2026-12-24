// The Ring account's devices and recent events for the signed-in app, cached
// per household. Ring is unofficial, so it is asked at most every two
// minutes (five while Ring's push is bringing events, lib/ringPushListener.ts),
// and only while a parent has the page open; a failure is remembered for a
// minute. Rings and motion that came by push since are added on every read
// (`withLiveEvents`), so Home shows them without asking Ring. Read-only: see
// lib/ringClient.ts.

import { RING_MAX_EVENTS, RingError, fetchRing, ringProblemMessage, type RingDevice, type RingEvent, type RingTokenStore } from "./ringClient";
import { doorEvents, type DoorEvent } from "./ringDoorEvents";
import { ringPushLive } from "./ringPushListener";

export const RING_TTL_MS = 2 * 60_000;
/** While push brings new events, the device list and history are read less often. */
export const RING_LIVE_TTL_MS = 5 * 60_000;
export const RING_FAILURE_TTL_MS = 60_000;
/** A pushed event this close to one in Ring's history (same camera and kind) is the same event. */
const SAME_EVENT_MS = 30_000;

/**
 * Ring's history plus what push brought (both newest first), without
 * doubles: a pushed ring or motion within SAME_EVENT_MS of one of the
 * history's at the same camera is that one. Pure.
 */
export function withLiveEvents(history: RingEvent[], live: DoorEvent[]): RingEvent[] {
  const added: RingEvent[] = [];
  for (const event of live) {
    const kind = event.kind === "ring" ? "ding" : "motion";
    const known = (list: RingEvent[]) => list.some(found => found.device === event.name && found.kind === kind && Math.abs(Date.parse(found.at) - event.at) < SAME_EVENT_MS);
    if (known(history) || known(added)) continue;
    added.push({ at: new Date(event.at).toISOString(), device: event.name, deviceKind: event.deviceKind, kind, answered: null });
  }
  if (added.length === 0) return history;
  return [...history, ...added].sort((a, b) => b.at.localeCompare(a.at)).slice(0, RING_MAX_EVENTS);
}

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

/** `liveExpiresAt`: how long a good reading lasts while push brings the new events. */
type Entry = { expiresAt: number; liveExpiresAt?: number; snapshot: RingSnapshot };
const cache = new Map<number, Entry>();
const inFlight = new Map<number, Promise<Entry>>();
const generations = new Map<number, number>();

export function forgetRingCache(householdId: number): void {
  cache.delete(householdId);
  inFlight.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

/** The snapshot plus the rings and motion push brought since (see the top of this file). */
export async function getRingSnapshot(householdId: number, store: RingTokenStore, now: () => number = Date.now): Promise<RingSnapshot> {
  const snapshot = await readSnapshot(householdId, store, now);
  if (!snapshot.connected || snapshot.problem === "reconnect") return snapshot;
  const live = doorEvents(householdId, 26 * 60 * 60_000, now()).reverse();
  if (live.length === 0) return snapshot;
  return { ...snapshot, events: withLiveEvents(snapshot.events, live) };
}

async function readSnapshot(householdId: number, store: RingTokenStore, now: () => number): Promise<RingSnapshot> {
  const cached = cache.get(householdId);
  if (cached && (cached.expiresAt > now() || ((cached.liveExpiresAt ?? 0) > now() && ringPushLive(householdId)))) return cached.snapshot;
  const pending = inFlight.get(householdId);
  if (pending) return (await pending).snapshot;
  const generation = generations.get(householdId) ?? 0;
  const work = (async (): Promise<Entry> => {
    const at = now();
    try {
      const reading = await fetchRing(householdId, store, now);
      return { expiresAt: at + RING_TTL_MS, liveExpiresAt: at + RING_LIVE_TTL_MS, snapshot: { connected: true, ...reading, problem: null, problemMessage: null, readAt: new Date(at).toISOString() } };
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

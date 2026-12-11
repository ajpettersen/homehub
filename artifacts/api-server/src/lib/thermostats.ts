// Every thermostat the household has connected, for the signed-in app.
// Honeywell (Resideo) today; ecobee joins here later. Each provider is read
// on its own and fails on its own, so one outage never hides the other.
//
// Readings are cached per household: Resideo asks apps to poll no more than
// every five minutes, and a failure is remembered for a minute so a broken
// provider isn't hammered by every page load.

import {
  HoneywellError,
  fetchHoneywellThermostats,
  honeywellConfig,
  honeywellProblemMessage,
  type HoneywellAppConfig,
  type HoneywellTokenStore,
  type ThermostatReading,
} from "./honeywellClient";

export const READING_TTL_MS = 5 * 60_000;
export const FAILURE_TTL_MS = 60_000;

export interface ProviderStatus {
  provider: "honeywell";
  /** False when this provider isn't connected (or its app keys aren't set): nothing to show, not an error. */
  connected: boolean;
  problem: string | null;
  problemMessage: string | null;
  /** When these readings came from the provider (ISO time), for "updated 3 min ago". */
  readAt: string | null;
}

export interface ThermostatsSnapshot {
  thermostats: ThermostatReading[];
  providers: ProviderStatus[];
}

type CacheEntry = { at: number; expiresAt: number; readings: ThermostatReading[]; status: ProviderStatus };
const honeywellCache = new Map<number, CacheEntry>();
const inFlight = new Map<number, Promise<CacheEntry>>();
/** Bumped on connect/disconnect, so a read already under way can't cache the old account's readings. */
const generations = new Map<number, number>();

export function forgetThermostatCache(householdId: number): void {
  honeywellCache.delete(householdId);
  inFlight.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

async function readHoneywell(householdId: number, config: HoneywellAppConfig, store: HoneywellTokenStore, now: () => number): Promise<CacheEntry> {
  const cached = honeywellCache.get(householdId);
  if (cached && cached.expiresAt > now()) return cached;
  const pending = inFlight.get(householdId);
  if (pending) return pending;
  const generation = generations.get(householdId) ?? 0;
  const work = (async (): Promise<CacheEntry> => {
    const at = now();
    try {
      const readings = await fetchHoneywellThermostats(householdId, config, store);
      return { at, expiresAt: at + READING_TTL_MS, readings, status: { provider: "honeywell", connected: true, problem: null, problemMessage: null, readAt: new Date(at).toISOString() } };
    } catch (error) {
      const problem = error instanceof HoneywellError ? error.problem : "unavailable";
      if (problem === "not_connected") {
        return { at, expiresAt: at + FAILURE_TTL_MS, readings: [], status: { provider: "honeywell", connected: false, problem: null, problemMessage: null, readAt: null } };
      }
      // Keep showing the last good readings (marked stale by readAt) while Resideo is down.
      const last = honeywellCache.get(householdId);
      return {
        at,
        expiresAt: at + FAILURE_TTL_MS,
        readings: problem === "reconnect" ? [] : last?.readings ?? [],
        status: { provider: "honeywell", connected: true, problem, problemMessage: honeywellProblemMessage(problem), readAt: problem === "reconnect" ? null : last?.status.readAt ?? null },
      };
    }
  })();
  inFlight.set(householdId, work);
  try {
    const entry = await work;
    if ((generations.get(householdId) ?? 0) === generation) honeywellCache.set(householdId, entry);
    return entry;
  } finally {
    if (inFlight.get(householdId) === work) inFlight.delete(householdId);
  }
}

export async function getThermostats(
  householdId: number,
  deps: { honeywellStore: HoneywellTokenStore; env?: NodeJS.ProcessEnv; now?: () => number },
): Promise<ThermostatsSnapshot> {
  const now = deps.now ?? Date.now;
  const config = honeywellConfig(deps.env);
  if (!config) {
    return { thermostats: [], providers: [{ provider: "honeywell", connected: false, problem: null, problemMessage: null, readAt: null }] };
  }
  const honeywell = await readHoneywell(householdId, config, deps.honeywellStore, now);
  return { thermostats: honeywell.readings, providers: [honeywell.status] };
}

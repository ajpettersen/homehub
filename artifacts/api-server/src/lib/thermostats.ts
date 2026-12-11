// Every thermostat the household has connected, for the signed-in app:
// Honeywell (Resideo) and ecobee. Each provider is read on its own and fails
// on its own, so one outage never hides the other.
//
// Readings are cached per household and provider: Resideo asks apps to poll
// no more than every five minutes (ecobee every three), and a failure is
// remembered for a minute so a broken provider isn't hammered by page loads.

import {
  HoneywellError,
  fetchHoneywellThermostats,
  honeywellConfig,
  honeywellProblemMessage,
  type HoneywellTokenStore,
  type ThermostatReading,
} from "./honeywellClient";
import { EcobeeError, ecobeeProblemMessage, fetchEcobeeThermostats, type EcobeeTokenStore } from "./ecobeeClient";

export const READING_TTL_MS = 5 * 60_000;
export const FAILURE_TTL_MS = 60_000;

export type ThermostatProvider = "honeywell" | "ecobee";

export interface ProviderStatus {
  provider: ThermostatProvider;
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

type CacheEntry = { expiresAt: number; readings: ThermostatReading[]; status: ProviderStatus };
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CacheEntry>>();
/** Bumped on connect/disconnect, so a read already under way can't cache the old account's readings. */
const generations = new Map<string, number>();

const keyOf = (provider: ThermostatProvider, householdId: number) => `${provider}:${householdId}`;

export function forgetThermostatCache(householdId: number, provider?: ThermostatProvider): void {
  for (const name of provider ? [provider] : (["honeywell", "ecobee"] as const)) {
    const key = keyOf(name, householdId);
    cache.delete(key);
    inFlight.delete(key);
    generations.set(key, (generations.get(key) ?? 0) + 1);
  }
}

interface ProviderReader {
  provider: ThermostatProvider;
  read: () => Promise<ThermostatReading[]>;
  /** The provider's error → [problem code, message]; anything unknown is "unavailable". */
  explain: (error: unknown) => { problem: string; message: string };
}

function disconnected(provider: ThermostatProvider): ProviderStatus {
  return { provider, connected: false, problem: null, problemMessage: null, readAt: null };
}

async function readProvider(householdId: number, reader: ProviderReader, now: () => number): Promise<CacheEntry> {
  const key = keyOf(reader.provider, householdId);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now()) return cached;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const generation = generations.get(key) ?? 0;
  const work = (async (): Promise<CacheEntry> => {
    const at = now();
    try {
      const readings = await reader.read();
      return { expiresAt: at + READING_TTL_MS, readings, status: { provider: reader.provider, connected: true, problem: null, problemMessage: null, readAt: new Date(at).toISOString() } };
    } catch (error) {
      const { problem, message } = reader.explain(error);
      if (problem === "not_connected") return { expiresAt: at + FAILURE_TTL_MS, readings: [], status: disconnected(reader.provider) };
      // Keep showing the last good readings (marked stale by readAt) while the provider is down.
      const last = cache.get(key);
      const keep = problem !== "reconnect";
      return {
        expiresAt: at + FAILURE_TTL_MS,
        readings: keep ? last?.readings ?? [] : [],
        status: { provider: reader.provider, connected: true, problem, problemMessage: message, readAt: keep ? last?.status.readAt ?? null : null },
      };
    }
  })();
  inFlight.set(key, work);
  try {
    const entry = await work;
    if ((generations.get(key) ?? 0) === generation) cache.set(key, entry);
    return entry;
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key);
  }
}

export async function getThermostats(
  householdId: number,
  deps: { honeywellStore: HoneywellTokenStore; ecobeeStore?: EcobeeTokenStore; env?: NodeJS.ProcessEnv; now?: () => number },
): Promise<ThermostatsSnapshot> {
  const now = deps.now ?? Date.now;
  const config = honeywellConfig(deps.env);
  const ecobeeStore = deps.ecobeeStore;
  const [ecobee, honeywell] = await Promise.all([
    ecobeeStore
      ? readProvider(householdId, {
        provider: "ecobee",
        read: () => fetchEcobeeThermostats(householdId, ecobeeStore),
        explain: error => {
          const problem = error instanceof EcobeeError ? error.problem : "unavailable";
          return { problem, message: ecobeeProblemMessage(problem) };
        },
      }, now)
      : Promise.resolve<CacheEntry>({ expiresAt: 0, readings: [], status: disconnected("ecobee") }),
    config
      ? readProvider(householdId, {
        provider: "honeywell",
        read: () => fetchHoneywellThermostats(householdId, config, deps.honeywellStore),
        explain: error => {
          const problem = error instanceof HoneywellError ? error.problem : "unavailable";
          return { problem, message: honeywellProblemMessage(problem) };
        },
      }, now)
      : Promise.resolve<CacheEntry>({ expiresAt: 0, readings: [], status: disconnected("honeywell") }),
  ]);
  // Home (ecobee) first, then the cabin.
  return {
    thermostats: [...ecobee.readings, ...honeywell.readings],
    providers: ecobeeStore ? [ecobee.status, honeywell.status] : [honeywell.status],
  };
}

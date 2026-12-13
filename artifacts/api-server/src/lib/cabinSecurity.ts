// The security system's status for the signed-in app, cached per household.
// SimpliSafe is unofficial, so it is asked at most every two minutes, and a
// failure is remembered for a minute. Read-only: see lib/simplisafeClient.ts.

import { SimplisafeError, fetchSimplisafeSystems, simplisafeProblemMessage, type SecuritySystem, type SimplisafeTokenStore } from "./simplisafeClient";
import { isHomeHubDataError, sqlState } from "./dbErrors";

export const SECURITY_TTL_MS = 2 * 60_000;
export const SECURITY_FAILURE_TTL_MS = 60_000;

export interface SecuritySnapshot {
  /** False until a parent connects SimpliSafe: nothing to show, not an error. */
  connected: boolean;
  systems: SecuritySystem[];
  problem: string | null;
  problemMessage: string | null;
  /** When SimpliSafe last answered (ISO time). Shown so a stale "Off" is never mistaken for now. */
  readAt: string | null;
}

type Entry = { expiresAt: number; snapshot: SecuritySnapshot };
const cache = new Map<number, Entry>();
const inFlight = new Map<number, Promise<Entry>>();
const generations = new Map<number, number>();

export function forgetSecurityCache(householdId: number): void {
  cache.delete(householdId);
  inFlight.delete(householdId);
  generations.set(householdId, (generations.get(householdId) ?? 0) + 1);
}

export async function getCabinSecurity(householdId: number, store: SimplisafeTokenStore, now: () => number = Date.now): Promise<SecuritySnapshot> {
  const cached = cache.get(householdId);
  if (cached && cached.expiresAt > now()) return cached.snapshot;
  const pending = inFlight.get(householdId);
  if (pending) return (await pending).snapshot;
  const generation = generations.get(householdId) ?? 0;
  const work = (async (): Promise<Entry> => {
    const at = now();
    try {
      const systems = await fetchSimplisafeSystems(householdId, store);
      return { expiresAt: at + SECURITY_TTL_MS, snapshot: { connected: true, systems, problem: null, problemMessage: null, readAt: new Date(at).toISOString() } };
    } catch (error) {
      // HomeHub's own database, not SimpliSafe: never "isn't answering". A table
      // not there yet (its migration) is simply "not connected"; anything else
      // is a plain "couldn't load", in Settings only (Home hides it: not connected).
      const state = sqlState(error);
      if (isHomeHubDataError(error)) {
        if (state !== "42P01") console.error("Couldn't read the SimpliSafe connection", state ?? "no_code");
        return {
          expiresAt: at + SECURITY_FAILURE_TTL_MS,
          snapshot: {
            connected: false, systems: [], readAt: null,
            problem: state === "42P01" ? null : "server_error",
            problemMessage: state === "42P01" ? null : "HomeHub couldn't load the SimpliSafe connection just now. Try again in a few minutes.",
          },
        };
      }
      const problem = error instanceof SimplisafeError ? error.problem : "unavailable";
      if (problem === "not_connected") {
        return { expiresAt: at + SECURITY_FAILURE_TTL_MS, snapshot: { connected: false, systems: [], problem: null, problemMessage: null, readAt: null } };
      }
      // Keep the last known status, with its time, while SimpliSafe is unreachable.
      const last = cache.get(householdId)?.snapshot;
      const keep = problem !== "reconnect";
      return {
        expiresAt: at + SECURITY_FAILURE_TTL_MS,
        snapshot: {
          connected: true,
          systems: keep ? last?.systems ?? [] : [],
          problem,
          problemMessage: simplisafeProblemMessage(problem),
          readAt: keep ? last?.readAt ?? null : null,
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

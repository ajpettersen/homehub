// A Sonos account can hold more than one Sonos system ("household"): a second
// house, an old system left behind, speakers set up on their own. HomeHub keeps
// one, picked when a parent connects. If the one it keeps shows no rooms, the
// whole wall screen goes quiet (no rooms, nothing to play on, and the relay's
// rooms can't be matched by id), so this looks at every system on the account
// and moves to the one that has rooms: preferably the one whose speakers the
// wall screen app's relay found on the home network.
//
// Reads only (GET /households, GET …/groups). Logs counts, never ids or names.

import { SONOS_ID, parseSonosGroups, type SonosGroup, type SonosRoom, type SonosSession } from "./sonosClient";

/** How often a household that still finds nothing better may look again. */
export const REPICK_EVERY_MS = 10 * 60_000;
/** The most systems read in one look (an account with more is unusual). */
export const MAX_HOUSEHOLDS = 6;

/**
 * "The stored system is gone" counts only when two looks at least this far apart both say so, so one
 * odd `/households` answer (just after an outage) can never move the wall screen to another house.
 */
export const GONE_CONFIRM_MS = 3 * 60_000;

const lastLook = new Map<number, number>();
/** When a look first found the stored system missing from the account (keyed by household and system). */
const goneSince = new Map<number, { system: string; at: number }>();

export function forgetHouseholdPick(householdId: number): void {
  lastLook.delete(householdId);
  goneSince.delete(householdId);
}

export interface HouseholdChoice {
  sonosHouseholdId: string;
  rooms: SonosRoom[];
  groups: SonosGroup[];
}

/**
 * The other system on the account to use from now on, or null: none with rooms, none clearly the right
 * one (see `clear`), or it looked less than 10 minutes ago. Never throws for Sonos's sake.
 */
export async function pickHouseholdWithRooms(
  householdId: number,
  session: SonosSession,
  current: string,
  relayRoomIds: string[],
  now = Date.now(),
  report: (info: { event: string; householdId: number } & Record<string, string | number | boolean | null>) => void = () => {},
): Promise<HouseholdChoice | null> {
  const last = lastLook.get(householdId);
  const pendingGone = goneSince.get(householdId);
  // A system seen missing once is looked at again sooner, to confirm it (or forget it).
  const wait = pendingGone?.system === current ? GONE_CONFIRM_MS : REPICK_EVERY_MS;
  if (last !== undefined && now - last < wait) return null;
  lastLook.set(householdId, now);
  try {
    const body = await session.request("GET", "/households") as { households?: unknown } | null;
    const all = (Array.isArray(body?.households) ? body!.households : [])
      .map(item => (item as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === "string" && SONOS_ID.test(id));
    // The stored system no longer on the account (reset, or speakers moved to a new system): any other is better.
    const missing = !all.includes(current);
    const earlier = goneSince.get(householdId);
    // A mark from long ago (the system came back, or looks stopped) is no confirmation: start over.
    if (!missing || earlier?.system !== current || now - earlier.at > GONE_CONFIRM_MS + REPICK_EVERY_MS) goneSince.delete(householdId);
    if (missing && !goneSince.has(householdId)) goneSince.set(householdId, { system: current, at: now });
    const seenSince = goneSince.get(householdId)?.at ?? now;
    const storedGone = missing && now - seenSince >= GONE_CONFIRM_MS;
    const ids = all.filter(id => id !== current).slice(0, MAX_HOUSEHOLDS);
    const seen = await Promise.all(ids.map(async id => {
      try {
        const { rooms, groups } = parseSonosGroups(await session.request("GET", `/households/${encodeURIComponent(id)}/groups`));
        return { sonosHouseholdId: id, rooms, groups };
      } catch {
        return null;
      }
    }));
    const withRooms = seen.filter((item): item is HouseholdChoice => !!item && item.rooms.length > 0);
    const relay = new Set(relayRoomIds);
    const score = (item: HouseholdChoice) => item.rooms.filter(room => relay.has(room.id)).length * 1000 + item.rooms.length;
    const best = withRooms.sort((a, b) => score(b) - score(a))[0] ?? null;
    const relayMatch = best ? best.rooms.some(room => relay.has(room.id)) : false;
    // Only a clear case switches, and for good: the relay found these very speakers at home, or the stored
    // system is gone. A home system that's empty for a moment (power cut, Wi-Fi down) must not hand the
    // wall screen another house's speakers; that waits for a parent (Settings says the system shows no rooms).
    const clear = !!best && (relayMatch || storedGone);
    report({
      event: "sonos_household",
      householdId,
      outcome: clear ? "switched" : best && missing && !storedGone ? "gone_once" : best ? "not_clear" : "none_better",
      households: all.length + (missing ? 1 : 0),
      withRooms: withRooms.length,
      rooms: best?.rooms.length ?? 0,
      relayMatch,
      storedGone,
    });
    if (clear) goneSince.delete(householdId);
    return clear ? best : null;
  } catch (error) {
    report({ event: "sonos_household", householdId, outcome: "failed", err: error instanceof Error ? error.name : "error" });
    return null;
  }
}

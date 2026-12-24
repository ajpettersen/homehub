// The kitchen wall screen's vacuum pop-up (GET /api/kiosk/vacuum,
// routes/kioskVacuum.ts): only a vacuum that's going (cleaning, paused, on
// its way back to the dock, or needing help), in the few fields the pop-up and
// Home's pill show. Pure: a reading in, the screen's fields out
// (test:kiosk-vacuum). The reads themselves are lib/vacuums.ts's shared cache.
//
// What anyone at the screen may do is Pause, Resume (a paused clean carries
// on, never a new one) and Send home. Starting a clean stays voice and the app.
//
// Never sent: Roborock's ids or keys, the map, the home's room list, error
// codes, the account, or anything about a vacuum that isn't going.

import { VACUUM_CLEANING_STATES as CLEANING, vacuumErrorWords, type VacuumStatus } from "./vacuumState";

export type WallVacuumPhase = "cleaning" | "paused" | "returning" | "washing" | "emptying" | "charging" | "stuck";
export type WallVacuumAction = "pause" | "resume" | "home";
export const WALL_VACUUM_ACTIONS: readonly WallVacuumAction[] = ["pause", "resume", "home"];

export interface WallVacuum {
  /** The same HMAC key as Home's card (lib/vacuums.ts vacuumKey): never Roborock's id. */
  key: string;
  /** Roborock's name for it, cleaned; null when it's the household's only vacuum ("The vacuum"). */
  name: string | null;
  phase: WallVacuumPhase;
  battery: number | null;
  /** The rooms HomeHub asked it to clean, while it's cleaning them (names only, cleaned). */
  rooms: string[];
  /** What's wrong, in a few words ("its main brush is jammed"), when it needs help. Never a code. */
  help: string | null;
  /** What the screen may do now. */
  can: WallVacuumAction[];
}

export interface WallVacuumsAnswer {
  vacuums: WallVacuum[];
}

const RETURNING = new Set([6, 15, 26, 6310]);
const ROOM_CLEANING = new Set([18, 6304, 6305, 6306]);
/** At the dock: charging, full, emptying its bin, washing its mop, a charging problem. "Send home" means nothing there. */
const AT_DOCK = new Set([8, 9, 22, 23, 25, 100]);
/** The longest name or room the pop-up shows (Roborock's own names are capped at 60 and 40 already). */
export const WALL_NAME_MAX = 40;
export const WALL_ROOMS_MAX = 8;

/** A clean is under way (python-roborock's in_cleaning: 1 whole house, 2 zones, 3 rooms; 0 finished). */
function cleanUnderWay(status: VacuumStatus): boolean {
  return status.inCleaning === 1 || status.inCleaning === 2 || status.inCleaning === 3;
}

/**
 * A name from Roborock (a vacuum's, a room's) for the wall screen, like the
 * Sonos relay's room names (cleanRelayRooms): control and invisible format
 * characters and angle brackets out, spaces squeezed, capped; nothing at all
 * when it looks like a link or an address, or has no letters or digits.
 */
export function wallScreenName(value: unknown, max = WALL_NAME_MAX): string | null {
  if (typeof value !== "string") return null;
  const text = value.normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029<>{}[\]\\`|^~]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  if (!text || !/[\p{L}\p{N}]/u.test(text)) return null;
  if (/:\/\/|www\.|@|[\p{L}\p{N}]\.[a-z]{2,}(\/|\b)/iu.test(text)) return null;
  return text;
}

/**
 * What the wall screen shows for one vacuum's reading, or null when it isn't
 * going (docked, charging after a clean, idle, offline, busy, unknown). A
 * mid-clean visit to the dock (washing the mop, emptying the bin, charging to
 * carry on) keeps it going, so the pop-up and pill don't come and go during
 * one clean. `askedRooms`: the rooms HomeHub last asked it to clean, used only
 * while it's cleaning rooms.
 */
export function wallVacuumWords(status: VacuumStatus | null, askedRooms: string[] = []): Omit<WallVacuum, "key" | "name"> | null {
  if (!status || status.state === null || status.state === 101) return null;
  const { state, battery, errorCode } = status;
  const underWay = cleanUnderWay(status);
  const base = { battery, rooms: [] as string[], help: null as string | null };
  if (state === 12 || state === 9 || errorCode > 0) {
    const help = state === 9 && errorCode === 0 ? "it can't charge" : vacuumErrorWords(errorCode);
    return { ...base, phase: "stuck", help, can: AT_DOCK.has(state) ? [] : ["home"] };
  }
  if (state === 10) return { ...base, phase: "paused", can: underWay ? ["resume", "home"] : ["home"] };
  if (CLEANING.has(state)) {
    const rooms = ROOM_CLEANING.has(state) || status.inCleaning === 3
      ? askedRooms.map(room => wallScreenName(room)).filter((room): room is string => !!room).slice(0, WALL_ROOMS_MAX)
      : [];
    return { ...base, rooms, phase: "cleaning", can: ["pause", "home"] };
  }
  if (RETURNING.has(state)) return { ...base, phase: "returning", can: [] };
  if (!underWay) return null;
  if (state === 23 || state === 25) return { ...base, phase: "washing", can: [] };
  if (state === 22) return { ...base, phase: "emptying", can: [] };
  if (state === 8) return { ...base, phase: "charging", can: [] };
  return null;
}

/** For the read cadence: a reading that the wall screen shows (and so reads more often). */
export function vacuumGoing(status: VacuumStatus | null): boolean {
  return wallVacuumWords(status) !== null;
}

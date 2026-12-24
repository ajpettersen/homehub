// A Roborock vacuum's status in plain words, for Home's card and for Homie.
// Pure: parses what the vacuum answered (get_status, get_room_mapping,
// get_clean_summary) and turns state and error codes into words. Codes from
// python-roborock's roborock/data/v1/v1_code_mappings.py (Apache-2.0; see
// lib/roborockProtocol.ts).

export interface VacuumStatus {
  state: number | null;
  battery: number | null;
  errorCode: number;
  /** 0 done, 1 whole-house, 2 zones, 3 rooms (python-roborock's RoborockInCleaning). */
  inCleaning: number | null;
}

function int(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

/** get_status answers a list with one object (some firmware: the object). Null when it's neither. */
export function parseVacuumStatus(result: unknown): VacuumStatus | null {
  const raw = Array.isArray(result) ? result[0] : result;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const battery = int(r.battery);
  return {
    state: int(r.state),
    battery: battery !== null && battery >= 0 && battery <= 100 ? battery : null,
    errorCode: int(r.error_code) ?? 0,
    inCleaning: int(r.in_cleaning),
  };
}

/** get_room_mapping: [[segment, roomId, …], …] or a single flat [segment, roomId]. */
export function parseRoomMapping(result: unknown): Array<{ segment: number; roomId: string }> {
  if (!Array.isArray(result)) return [];
  const pairs = result.length === 2 && !Array.isArray(result[0]) ? [result] : result;
  const out: Array<{ segment: number; roomId: string }> = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const segment = int(pair[0]);
    const roomId = typeof pair[1] === "number" || typeof pair[1] === "string" ? String(pair[1]) : null;
    if (segment === null || segment < 0 || segment > 1_000_000 || !roomId) continue;
    if (!out.some(item => item.segment === segment)) out.push({ segment, roomId });
    if (out.length >= 40) break;
  }
  return out;
}

/** When the vacuum last started a clean (ms), from get_clean_summary's records (start times in seconds). */
export function parseLastCleaned(result: unknown, now = Date.now()): number | null {
  let records: unknown = null;
  let last: unknown = null;
  if (Array.isArray(result)) records = result[3];
  else if (result && typeof result === "object") {
    records = (result as Record<string, unknown>).records;
    last = (result as Record<string, unknown>).last_clean_t;
  }
  const times = (Array.isArray(records) ? records : []).concat(last ?? []).filter((t): t is number => typeof t === "number" && Number.isFinite(t));
  const newest = times.length ? Math.max(...times) : null;
  // Seconds since 2015 up to a day ahead (clocks drift); anything else is junk.
  if (newest === null || newest < 1_420_000_000 || newest * 1000 > now + 24 * 60 * 60 * 1000) return null;
  return newest * 1000;
}

export type VacuumPhase = "cleaning" | "paused" | "returning" | "charging" | "docked" | "idle" | "stuck" | "offline" | "busy" | "unknown";

/** States that are cleaning (also lib/kioskVacuum.ts, the wall screen's pop-up). */
export const VACUUM_CLEANING_STATES: ReadonlySet<number> = new Set([1, 5, 11, 16, 17, 18, 29, 6301, 6302, 6303, 6304, 6305, 6306, 6307, 6308, 6309]);
const CLEANING = VACUUM_CLEANING_STATES;

/** The error, in a few plain words ("its main brush is jammed"). */
export function vacuumErrorWords(code: number): string {
  if (code >= 36 && code <= 55) return code === 51 ? "it's too hot and is cooling down" : "its dock's water tanks or mop need a look";
  switch (code) {
    case 1: return "its laser sensor is blocked";
    case 2: case 21: return "its bumper is stuck";
    case 3: return "its wheels are off the floor";
    case 4: return "a cliff sensor needs cleaning";
    case 5: return "its main brush is jammed";
    case 6: return "its side brush is jammed";
    case 7: return "its wheels are jammed";
    case 8: return "it's trapped";
    case 9: return "its dustbin is missing";
    case 10: case 29: return "its filter is wet or blocked";
    case 11: return "something magnetic confused it";
    case 12: return "its battery is too low";
    case 13: return "it can't charge";
    case 14: return "its battery has a problem";
    case 15: case 26: return "a wall sensor needs cleaning";
    case 16: return "it's tilted";
    case 17: return "its side brush has a problem";
    case 18: return "its fan has a problem";
    case 19: return "the dock isn't plugged in";
    case 20: return "a floor sensor needs cleaning";
    case 22: return "it can't find the dock";
    case 23: return "it couldn't get back to the dock";
    case 24: return "it's in a no-go zone";
    case 25: return "its front sensor needs cleaning";
    case 27: return "its mop lift is jammed";
    case 28: return "it's stuck on a rug";
    case 30: return "it hit an invisible wall";
    case 31: return "it can't cross the rug";
    case 32: return "it has an internal error";
    case 34: case 35: return "the dock's auto-empty needs a look";
    case 56: return "its speaker has a problem";
    default: return "it needs help";
  }
}

export interface VacuumWords {
  phase: VacuumPhase;
  /** "Cleaning the kitchen", "Charging", "Stuck: its main brush is jammed". */
  text: string;
  needsHelp: boolean;
}

/** "the kitchen", "the kitchen and hallway", "the kitchen, hallway and den". */
export function roomList(rooms: string[]): string {
  if (rooms.length === 0) return "";
  if (rooms.length === 1) return `the ${rooms[0]}`;
  return `the ${rooms.slice(0, -1).join(", ")} and ${rooms[rooms.length - 1]}`;
}

/**
 * What the vacuum is doing, in words. `rooms` are the rooms HomeHub last
 * asked it to clean, when that's still what it's doing.
 */
export function describeVacuum(status: VacuumStatus | null, options: { online?: boolean; rooms?: string[] } = {}): VacuumWords {
  if (options.online === false || status?.state === 101) return { phase: "offline", text: "Offline", needsHelp: false };
  if (!status || status.state === null) return { phase: "unknown", text: "Couldn't tell", needsHelp: false };
  const { state, battery, errorCode } = status;
  if (state === 12 || state === 9 || errorCode > 0) {
    const why = state === 9 && errorCode === 0 ? "it can't charge" : vacuumErrorWords(errorCode);
    return { phase: "stuck", text: `Stuck: ${why}`, needsHelp: true };
  }
  if (state === 6 || state === 15 || state === 26 || state === 6310) return { phase: "returning", text: "Going back to the dock", needsHelp: false };
  if (state === 10) return { phase: "paused", text: "Paused", needsHelp: false };
  if (CLEANING.has(state)) {
    const rooms = options.rooms?.length && (state === 18 || state === 6304 || state === 6305 || state === 6306 || status.inCleaning === 3) ? ` ${roomList(options.rooms)}` : "";
    return { phase: "cleaning", text: `Cleaning${rooms}`, needsHelp: false };
  }
  if (state === 100 || (state === 8 && battery === 100)) return { phase: "docked", text: "Docked", needsHelp: false };
  if (state === 8) return { phase: "charging", text: "Charging", needsHelp: false };
  if (state === 22) return { phase: "docked", text: "Emptying its bin", needsHelp: false };
  if (state === 23 || state === 25) return { phase: "docked", text: "Washing its mop", needsHelp: false };
  if (state === 2 || state === 3) return { phase: "idle", text: "Idle, off the dock", needsHelp: false };
  if (state === 103) return { phase: "busy", text: "Locked", needsHelp: false };
  if (state === 14) return { phase: "busy", text: "Updating", needsHelp: false };
  if (state === 13) return { phase: "busy", text: "Shutting down", needsHelp: false };
  return { phase: "busy", text: "Busy", needsHelp: false };
}

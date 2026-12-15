/**
 * Changing the temperature at the wall screen (owner's yes, 2026-12-15).
 *
 * The screen has no sign-in, so every change carries the exit PIN and it is
 * checked in that request (lib/kioskExitPin.ts: the same misses and 15-minute
 * lock as Exit and Give stars). Nothing reusable is handed out. Beyond the PIN
 * it is exactly the app's change (changeThermostat in lib/thermostats.ts):
 * - the thermostat is named by its opaque key (an HMAC), never a device id;
 * - HomeHub's ranges narrowed by the device's (lib/thermostatLimits.ts);
 * - setpoints only, never the mode; a hold until the next scheduled period,
 *   or "Back to schedule";
 * - a fresh read first, refused with `mode_changed` if the mode moved;
 * - the app's own counters, 20 per household and 200 per server every 10
 *   minutes (THERMOSTAT_CHANGE_LIMITS), shared with the signed-in app.
 * Plus the wall screen's own: a request rate before the PIN is even checked,
 * and at most WALL_CHANGES_PER_DAY changes a day per household (in memory,
 * like the other screen limits; a restart forgets them, the app's 10-minute
 * cap still holds).
 *
 * Never by voice: no voice file reaches this, and the AI has no tool for it
 * (test:thermostat-control).
 */
import { checkExitPin } from "./kioskExitPin";
import { ecobeeTokenStore } from "./ecobeeConnection";
import { honeywellTokenStore } from "./honeywellConnection";
import { THERMOSTAT_CHANGE_LIMITS, parseSetpointRequest, type SetpointRequest } from "./thermostatLimits";
import {
  ThermostatChangeError,
  changeProblemMessage,
  changeThermostat,
  refreshThermostatEntries,
  type ChangeProblem,
  type ThermostatDeps,
} from "./thermostats";
import { SlidingWindowLimiter, takeVoiceSlot, voiceSlotFree, type LimitRule } from "./voiceLimits";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const WALL_CHANGES_PER_DAY = 30;

/**
 * Every try, before the PIN is checked (a wrong PIN still locks after 5).
 * Per household only: a server-wide cap here would let one screen use it up
 * and block every other household's wall. The PIN lock and the shared
 * 200-per-server change limit already bound the work.
 */
export const WALL_THERMOSTAT_REQUEST_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(8, MINUTE), perHousehold: true },
];

/** Changes that got past the PIN, per household in any 24 hours. */
export const WALL_THERMOSTAT_DAILY_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(WALL_CHANGES_PER_DAY, DAY), perHousehold: true },
];

const KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export type WallChangeResult =
  | {
    ok: true;
    resume: boolean;
    /** For the Activity line: where, and what it's set to now. */
    place: string;
    name: string;
    unit: "F" | "C";
    heat: number | null;
    cool: number | null;
    mode: string;
  }
  | { ok: false; status: number; error: string; problem?: ChangeProblem | "pin" | "no_pin" | "locked" | "daily" | "bad_request" };

export interface WallChangeOptions {
  checkPin?: typeof checkExitPin;
  deps?: ThermostatDeps;
  change?: typeof changeThermostat;
  refresh?: typeof refreshThermostatEntries;
  requestLimits?: LimitRule[];
  dailyLimits?: LimitRule[];
  changeLimits?: LimitRule[];
}

/** The body the screen sends: { key, heat } / { key, cool } / { key, resume: true }, plus { pin }. Nothing else is read. */
export function parseWallChange(body: unknown): { key: string; request: SetpointRequest } | null {
  const data = body as { key?: unknown; heat?: unknown; cool?: unknown; resume?: unknown } | null;
  if (!data || typeof data !== "object") return null;
  const key = typeof data.key === "string" && KEY_PATTERN.test(data.key) ? data.key : null;
  // Only the setpoint fields go to the shared parser: never the PIN.
  const request = parseSetpointRequest({ heat: data.heat, cool: data.cool, resume: data.resume });
  if (!key || !request) return null;
  // One setpoint at a time from the wall (each − / + row is one setpoint).
  if (!("resume" in request) && request.heat !== null && request.cool !== null) return null;
  return { key, request };
}

function statusFor(problem: ChangeProblem): number {
  if (problem === "not_found") return 404;
  if (problem === "rate_limited") return 429;
  if (problem === "not_allowed" || problem === "out_of_range" || problem === "mode_changed" || problem === "read_only" || problem === "refused") return 422;
  return 502;
}

/** The wall screen's wording: a parent at the screen can't reload or open Settings there. */
function wallMessage(problem: ChangeProblem): string {
  switch (problem) {
    case "not_found": return "That thermostat isn't available right now. Try again in a minute.";
    case "mode_changed": return "Someone changed the thermostat's mode. Check it and try again.";
    case "reconnect": return "The thermostat needs a parent to reconnect it in the HomeHub app.";
    case "read_only": return "Changing this thermostat is switched off. A parent can allow it in the HomeHub app.";
    default: return changeProblemMessage(problem);
  }
}

export async function changeThermostatAtWall(
  householdId: number,
  body: unknown,
  options: WallChangeOptions = {},
): Promise<WallChangeResult> {
  const parsed = parseWallChange(body);
  if (!parsed) return { ok: false, status: 400, problem: "bad_request", error: "Pick a thermostat and a temperature." };
  if (!takeVoiceSlot(options.requestLimits ?? WALL_THERMOSTAT_REQUEST_LIMITS, householdId)) {
    return { ok: false, status: 429, problem: "rate_limited", error: "That's a lot of changes at once. Try again in a minute." };
  }

  const pin = await (options.checkPin ?? checkExitPin)(householdId, (body as { pin?: unknown }).pin);
  if (pin === "not_set") return { ok: false, status: 404, problem: "no_pin", error: "A parent needs to set an exit PIN first, in HomeHub Settings → Wall screen." };
  if (pin === "locked") return { ok: false, status: 429, problem: "locked", error: "Too many wrong PINs. Try again in 15 minutes." };
  if (pin !== "ok") return { ok: false, status: 401, problem: "pin", error: "That PIN isn't right." };

  const daily = options.dailyLimits ?? WALL_THERMOSTAT_DAILY_LIMITS;
  if (!voiceSlotFree(daily, householdId)) {
    return { ok: false, status: 429, problem: "daily", error: "That's all the changes the wall screen can make today. Use the HomeHub app." };
  }
  // Both at once or neither: the wall's daily count and the app's shared counters.
  if (!takeVoiceSlot([...daily, ...(options.changeLimits ?? THERMOSTAT_CHANGE_LIMITS)], householdId)) {
    return { ok: false, status: 429, problem: "rate_limited", error: wallMessage("rate_limited") };
  }

  const deps = options.deps ?? { honeywellStore: honeywellTokenStore, ecobeeStore: ecobeeTokenStore };
  try {
    const reading = await (options.change ?? changeThermostat)(householdId, parsed.key, parsed.request, deps);
    const request = parsed.request;
    const resume = "resume" in request;
    if (resume) {
      // Back to the schedule forgets the cache (the schedule's setpoints aren't
      // known until the next read). The wall screen shows only the cache, so
      // read once now, or its thermostats would vanish until the alert check.
      await (options.refresh ?? refreshThermostatEntries)(householdId, deps).catch(() => undefined);
    }
    return {
      ok: true,
      resume,
      place: reading.place,
      name: reading.name,
      unit: reading.unit,
      // What it's set to now (snapped to the step), for the setpoint that was changed.
      heat: !("resume" in request) && request.heat !== null && request.heat !== undefined ? reading.heatSetpoint : null,
      cool: !("resume" in request) && request.cool !== null && request.cool !== undefined ? reading.coolSetpoint : null,
      mode: reading.mode,
    };
  } catch (error) {
    const problem: ChangeProblem = error instanceof ThermostatChangeError ? error.problem : "unavailable";
    return { ok: false, status: statusFor(problem), problem, error: wallMessage(problem) };
  }
}

/** The Activity line's detail: "70°" ("68° heat" in auto), or "schedule" for Back to schedule. */
export function wallChangeDetail(result: Extract<WallChangeResult, { ok: true }>): string {
  if (result.resume) return "schedule";
  const value = result.heat ?? result.cool;
  const degrees = `${Number.isInteger(value) ? value : value?.toFixed(1)}°`;
  if (result.mode === "auto") return `${degrees} ${result.heat !== null ? "heat" : "cool"}`;
  return degrees;
}

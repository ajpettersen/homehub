// The temperatures HomeHub will ever set, whatever the thermostat would allow.
// The floor matters most: the cabin sits empty in a Minnesota winter, and a
// heat setpoint below 50°F risks frozen pipes. Mode is never changed (so
// nobody can turn the heat off from HomeHub), only setpoints within these.

import { SlidingWindowLimiter, type LimitRule } from "./voiceLimits";

export type Unit = "F" | "C";

// Changes are limited per household and across the server, so a stuck page,
// a stolen session or the wall screen can't hammer the thermostat or the
// provider. The signed-in app (routes/honeywell.ts) and the wall screen
// (lib/kioskThermostatChange.ts) share these same counters; take a slot with
// takeVoiceSlot.
export const CHANGE_WINDOW_MS = 10 * 60_000;
export const THERMOSTAT_CHANGE_LIMITS: LimitRule[] = [
  { limiter: new SlidingWindowLimiter(20, CHANGE_WINDOW_MS), perHousehold: true },
  { limiter: new SlidingWindowLimiter(200, CHANGE_WINDOW_MS), perHousehold: false },
];

/** HomeHub's own bounds. The device's range narrows them further. */
export const HOUSE_LIMITS: Record<Unit, { heat: [number, number]; cool: [number, number]; gap: number; step: number }> = {
  F: { heat: [50, 80], cool: [62, 88], gap: 2, step: 1 },
  C: { heat: [10, 27], cool: [17, 31], gap: 1, step: 0.5 },
};

export interface ThermostatLimits {
  unit: Unit;
  heat: [number, number] | null;
  cool: [number, number] | null;
  /** The smallest gap between heat and cool in auto. */
  gap: number;
  step: number;
}

function snapUp(value: number, step: number): number {
  return Math.ceil(value / step - 1e-9) * step;
}
function snapDown(value: number, step: number): number {
  return Math.floor(value / step + 1e-9) * step;
}

function intersect(house: [number, number], device: [number, number] | null, step: number): [number, number] | null {
  const low = snapUp(Math.max(house[0], device?.[0] ?? -Infinity), step);
  const high = snapDown(Math.min(house[1], device?.[1] ?? Infinity), step);
  return low <= high ? [low, high] : null;
}

/** HomeHub's limits narrowed by the device's own ranges (given in `unit`). */
export function limitsFor(unit: Unit, heatRange: [number, number] | null, coolRange: [number, number] | null, deviceGap: number | null): ThermostatLimits {
  const house = HOUSE_LIMITS[unit];
  return {
    unit,
    heat: intersect(house.heat, heatRange, house.step),
    cool: intersect(house.cool, coolRange, house.step),
    gap: snapUp(Math.max(house.gap, deviceGap ?? 0), house.step),
    step: house.step,
  };
}

/** ecobee works in tenths of °F. */
export function toTenthsF(value: number, unit: Unit): number {
  return Math.round((unit === "F" ? value : value * 9 / 5 + 32) * 10);
}

export type SetpointRequest = { heat?: number | null; cool?: number | null } | { resume: true };

export type CheckedChange =
  | { ok: true; resume: true; heat: null; cool: null }
  | { ok: true; resume: false; heat: number | null; cool: number | null }
  | { ok: false; problem: "not_allowed" | "out_of_range" };

/** Parses the request body into a SetpointRequest, or null if it isn't one. Numbers only; nothing else is read. */
export function parseSetpointRequest(body: unknown): SetpointRequest | null {
  const data = body as { heat?: unknown; cool?: unknown; resume?: unknown } | null;
  if (!data || typeof data !== "object") return null;
  if (data.resume === true) return data.heat === undefined && data.cool === undefined ? { resume: true } : null;
  const number = (value: unknown) => value === undefined || value === null ? null : typeof value === "number" && Number.isFinite(value) ? value : undefined;
  const heat = number(data.heat);
  const cool = number(data.cool);
  if (heat === undefined || cool === undefined || (heat === null && cool === null)) return null;
  return { heat, cool };
}

/**
 * Checks a change against the thermostat's current mode and the limits.
 * Heat can only be set in heat or auto, cool only in cool or auto; in auto
 * the two keep at least `gap` apart.
 */
export function checkSetpointChange(
  reading: { mode: string; heatSetpoint: number | null; coolSetpoint: number | null; hold: string | null },
  limits: ThermostatLimits,
  request: SetpointRequest,
): CheckedChange {
  if (!["heat", "cool", "auto"].includes(reading.mode)) return { ok: false, problem: "not_allowed" };
  if ("resume" in request) return { ok: true, resume: true, heat: null, cool: null };
  const snap = (value: number) => Math.round(value / limits.step) * limits.step;
  const heat = request.heat === null || request.heat === undefined ? null : snap(request.heat);
  const cool = request.cool === null || request.cool === undefined ? null : snap(request.cool);
  if (heat !== null && reading.mode === "cool") return { ok: false, problem: "not_allowed" };
  if (cool !== null && reading.mode === "heat") return { ok: false, problem: "not_allowed" };
  if (heat !== null && (!limits.heat || heat < limits.heat[0] || heat > limits.heat[1])) return { ok: false, problem: "out_of_range" };
  if (cool !== null && (!limits.cool || cool < limits.cool[0] || cool > limits.cool[1])) return { ok: false, problem: "out_of_range" };
  if (reading.mode === "auto") {
    const newHeat = heat ?? reading.heatSetpoint;
    const newCool = cool ?? reading.coolSetpoint;
    if (newHeat === null || newCool === null || newCool - newHeat < limits.gap - 1e-9) return { ok: false, problem: "out_of_range" };
  }
  return { ok: true, resume: false, heat, cool };
}

// The wall screen's − / + for a thermostat setpoint (owner's yes, 2026-12-15).
// Pure, for tests (test/kiosk-thermostat-control.test.mjs). The screen only
// suggests a number inside the range the server sent; the server checks it
// again (HomeHub's limits, the device's, the mode, the PIN) before anything
// reaches the thermostat.

export type SetpointKind = "heat" | "cool";

/** What the server sends with a thermostat while an exit PIN is set (KioskThermostatControl). */
export interface ThermostatControl {
  heat: [number, number] | null;
  cool: [number, number] | null;
  gap: number;
  step: number;
  held: boolean;
}

export interface ControlReading {
  mode: string;
  heatSetpoint: number | null;
  coolSetpoint: number | null;
}

/** A target picked with − / + but not sent yet: one setpoint at a time. */
export interface PendingTarget { kind: SetpointKind; value: number }

/** The range − / + may move `kind` in. In auto, heat stays `gap` under cool and cool `gap` over heat. Null: no control. */
export function rangeFor(reading: ControlReading, control: ThermostatControl, kind: SetpointKind): [number, number] | null {
  const base = control[kind];
  if (!base) return null;
  if (reading.mode !== "auto") return base;
  if (kind === "heat") {
    const high = reading.coolSetpoint === null ? base[1] : Math.min(base[1], reading.coolSetpoint - control.gap);
    return high >= base[0] ? [base[0], high] : null;
  }
  const low = reading.heatSetpoint === null ? base[0] : Math.max(base[0], reading.heatSetpoint + control.gap);
  return low <= base[1] ? [low, base[1]] : null;
}

/** The number shown for `kind`: the pending target if it's this one, else the thermostat's own. */
export function shownSetpoint(reading: ControlReading, kind: SetpointKind, pending: PendingTarget | null): number | null {
  if (pending?.kind === kind) return pending.value;
  return kind === "heat" ? reading.heatSetpoint : reading.coolSetpoint;
}

/**
 * One tap of − (direction -1) or + (+1). Null when that button should be off:
 * no range, no current setpoint, or already at the end. A setpoint already
 * outside the range moves into it, never further out.
 */
export function stepSetpoint(
  reading: ControlReading,
  control: ThermostatControl,
  kind: SetpointKind,
  pending: PendingTarget | null,
  direction: 1 | -1,
): PendingTarget | null {
  const range = rangeFor(reading, control, kind);
  const value = shownSetpoint(reading, kind, pending);
  if (!range || value === null) return null;
  const [low, high] = range;
  if (direction < 0 && value <= low) return null;
  if (direction > 0 && value >= high) return null;
  const snapped = Math.round((value + direction * control.step) / control.step) * control.step;
  const next = Math.min(high, Math.max(low, snapped));
  return { kind, value: Math.round(next * 10) / 10 };
}

/** Whether there's something to send: a target that differs from what the thermostat is set to. */
export function hasChange(reading: ControlReading, pending: PendingTarget | null): pending is PendingTarget {
  if (!pending) return false;
  const current = pending.kind === "heat" ? reading.heatSetpoint : reading.coolSetpoint;
  return current === null || Math.abs(current - pending.value) > 1e-9;
}

/** "Heat to 68", "Cool to 74". */
export function setpointLabel(kind: SetpointKind, value: number | null, unit: "F" | "C"): string {
  const word = kind === "heat" ? "Heat to" : "Cool to";
  if (value === null) return `${word} –`;
  return `${word} ${unit === "C" ? Math.round(value * 2) / 2 : Math.round(value)}`;
}

/** Which setpoints a thermostat shows (with or without controls): the ones its mode uses. */
export function setpointsFor(mode: string): SetpointKind[] {
  if (mode === "heat") return ["heat"];
  if (mode === "cool") return ["cool"];
  if (mode === "auto") return ["heat", "cool"];
  return [];
}

/** The mode word under the temperature: "Heat", "Cool", "Auto", "Off". */
export function modeWord(mode: string): string {
  if (mode === "heat") return "Heat";
  if (mode === "cool") return "Cool";
  if (mode === "auto") return "Auto";
  if (mode === "off") return "Off";
  return "Set at the thermostat";
}

/** What the equipment is doing: "Heating", "Cooling", else null (idle or unknown says nothing). */
export function runningWord(running: "heating" | "cooling" | "idle" | null): string | null {
  return running === "heating" ? "Heating" : running === "cooling" ? "Cooling" : null;
}

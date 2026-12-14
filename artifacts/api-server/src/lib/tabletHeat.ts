// The wall tablet's battery heat: the tablet charges all day inside a
// picture frame. The HomeHub wall screen app reads the battery's temperature
// and hands it to the page, which reports it here (POST /api/kiosk/tablet-battery,
// at most once a minute). Only the latest reading and the alert's state are
// kept. This file is the pure part: checking a report, the alert rule and the
// spoken answer. lib/tabletHeatStore.ts loads and saves.
//
// The rule, in °F:
// - The tablet's own amber banner shows at the warning temperature (default
//   113 °F) and goes away below 2 °F under it (the app does that itself).
// - The household alert (app banner, Home → Activity for parents) is raised
//   once the battery has stayed at or above the warning temperature for
//   SUSTAIN_MS, so one warm reading doesn't raise it. It clears once readings
//   have stayed below the clear point (warning − 2 °F) for SUSTAIN_MS too, so
//   one cool reading (a glitch, or a forged report) can't take it down.
// - Anti-flapping is on the raising side: for REARM_MS after a clear, it only
//   comes back if the battery goes REARM_MARGIN_F past the warning, and it's
//   raised at most MAX_RAISES_PER_DAY times a day.

export const DEFAULT_WARN_F = 113;
export const WARN_RANGE_F: [number, number] = [104, 122];
/** The alert (and the tablet's banner) clears below warning − this. */
export const CLEAR_GAP_F = 2;
export const SUSTAIN_MS = 2 * 60_000;
/** Reports come about a minute apart, give or take; this much early still counts as two minutes. */
export const SUSTAIN_SLACK_MS = 10_000;
export const REARM_MS = 30 * 60_000;
export const REARM_MARGIN_F = 1;
export const MAX_RAISES_PER_DAY = 6;
/** Hot readings further apart than this don't count as "stayed hot" (the tablet was off or the page closed). */
export const HOT_GAP_MS = 15 * 60_000;
/** Below warning − this is "fine"; up to the warning, "warm". */
export const WARM_BAND_F = 9;
/** A reading older than this is said with its age. */
export const FRESH_MS = 20 * 60_000;
/** Each paired screen reports at most this often; the server refuses quicker ones. */
export const REPORT_MIN_MS = 45_000;
/** And a household takes at most this many a minute, from all its screens together. */
export const HOUSEHOLD_REPORTS_PER_MINUTE = 4;

const lastFromScreen = new Map<string, number>();
const householdRecent = new Map<number, number[]>();

/**
 * One accepted report per paired screen per REPORT_MIN_MS, and at most
 * HOUSEHOLD_REPORTS_PER_MINUTE per household (in memory). Per screen (`screen`
 * is a hash of its pairing cookie), so another paired browser can't use up
 * the tablet's turn.
 */
export function takeReportSlot(householdId: number, screen: string, now = Date.now()): boolean {
  const key = `${householdId}:${screen}`;
  const last = lastFromScreen.get(key);
  if (last !== undefined && now - last < REPORT_MIN_MS) return false;
  const recent = (householdRecent.get(householdId) ?? []).filter(at => now - at < 60_000);
  if (recent.length >= HOUSEHOLD_REPORTS_PER_MINUTE) return false;
  // Screens and households are few; this keeps the maps from growing without bound.
  if (lastFromScreen.size > 1_000) lastFromScreen.clear();
  if (householdRecent.size > 1_000) householdRecent.clear();
  lastFromScreen.set(key, now);
  householdRecent.set(householdId, [...recent, now]);
  return true;
}

export const CHARGING_STATES = ["charging", "full", "not_charging", "on_battery"] as const;
export type ChargingState = (typeof CHARGING_STATES)[number];

export function clearBelowF(warnF: number): number {
  return warnF - CLEAR_GAP_F;
}

export function parseWarnF(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= WARN_RANGE_F[0] && value <= WARN_RANGE_F[1] ? value : null;
}

export interface BatteryReport {
  temperatureF: number;
  percent: number | null;
  charging: ChargingState | null;
}

/**
 * What the page sent, or null. Only three fields, each checked: a temperature
 * between -4 and 158 °F (-20 to 70 °C, anything else is a broken sensor), a
 * whole percent 0–100, and one of the charging words. Everything else is dropped.
 */
export function parseBatteryReport(body: unknown): BatteryReport | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  const temperature = raw.temperatureF;
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < -4 || temperature > 158) return null;
  let percent: number | null = null;
  if (raw.percent !== undefined && raw.percent !== null) {
    if (typeof raw.percent !== "number" || !Number.isInteger(raw.percent) || raw.percent < 0 || raw.percent > 100) return null;
    percent = raw.percent;
  }
  let charging: ChargingState | null = null;
  if (raw.charging !== undefined && raw.charging !== null) {
    if (typeof raw.charging !== "string" || !(CHARGING_STATES as readonly string[]).includes(raw.charging)) return null;
    charging = raw.charging as ChargingState;
  }
  return { temperatureF: Math.round(temperature * 10) / 10, percent, charging };
}

export interface HeatState {
  warnF: number;
  /** The previous reading's time (ms), if any. */
  reportedAt: number | null;
  hotSince: number | null;
  /** While an alert is up: when readings first went below the clear point this time. */
  coolSince: number | null;
  alertStartedAt: number | null;
  alertPeakF: number | null;
  alertClearedAt: number | null;
  /** How many times the alert was raised in the last 24 hours. */
  raisesToday?: number;
}

export interface HeatResult {
  hotSince: number | null;
  coolSince: number | null;
  alertStartedAt: number | null;
  alertPeakF: number | null;
  alertClearedAt: number | null;
  raised: boolean;
  cleared: boolean;
}

/** What one new reading changes. Pure: the caller loads the state and saves the result. */
export function evaluateTabletHeat(state: HeatState, temperatureF: number, now: number): HeatResult {
  const { warnF } = state;
  const result: HeatResult = {
    hotSince: state.hotSince,
    coolSince: null,
    alertStartedAt: state.alertStartedAt,
    alertPeakF: state.alertPeakF,
    alertClearedAt: state.alertClearedAt,
    raised: false,
    cleared: false,
  };
  if (temperatureF >= warnF) {
    const continuous = state.hotSince !== null && state.reportedAt !== null && now - state.reportedAt <= HOT_GAP_MS;
    result.hotSince = continuous ? state.hotSince : now;
  } else {
    result.hotSince = null;
  }

  if (state.alertStartedAt !== null) {
    if (temperatureF < clearBelowF(warnF)) {
      const continuous = state.coolSince !== null && state.reportedAt !== null && now - state.reportedAt <= HOT_GAP_MS;
      const coolSince = continuous && state.coolSince !== null ? state.coolSince : now;
      result.coolSince = coolSince;
      if (now - coolSince >= SUSTAIN_MS - SUSTAIN_SLACK_MS) {
        result.coolSince = null;
        result.alertStartedAt = null;
        result.alertPeakF = null;
        result.alertClearedAt = now;
        result.cleared = true;
      }
    } else if (temperatureF > (state.alertPeakF ?? -Infinity)) {
      result.alertPeakF = temperatureF;
    }
    return result;
  }

  const rearming = state.alertClearedAt !== null && now - state.alertClearedAt < REARM_MS;
  const needed = warnF + (rearming ? REARM_MARGIN_F : 0);
  const capped = (state.raisesToday ?? 0) >= MAX_RAISES_PER_DAY;
  if (!capped && result.hotSince !== null && temperatureF >= needed && now - result.hotSince >= SUSTAIN_MS - SUSTAIN_SLACK_MS) {
    result.alertStartedAt = now;
    result.alertPeakF = temperatureF;
    result.raised = true;
  }
  return result;
}

/**
 * After a parent changes the warning temperature: an alert that is below the
 * new clear point goes away now (never raised here: that waits for readings).
 */
export function clearForNewWarning(state: HeatState & { temperatureF: number | null }, now: number): HeatResult {
  const keep: HeatResult = { hotSince: state.temperatureF !== null && state.temperatureF >= state.warnF ? state.hotSince : null, coolSince: state.coolSince, alertStartedAt: state.alertStartedAt, alertPeakF: state.alertPeakF, alertClearedAt: state.alertClearedAt, raised: false, cleared: false };
  if (state.alertStartedAt !== null && state.temperatureF !== null && state.temperatureF < clearBelowF(state.warnF)) {
    return { ...keep, coolSince: null, alertStartedAt: null, alertPeakF: null, alertClearedAt: now, cleared: true };
  }
  return keep;
}

export type HeatBand = "fine" | "warm" | "hot";

export function heatBand(temperatureF: number, warnF: number): HeatBand {
  if (temperatureF >= warnF) return "hot";
  if (temperatureF >= warnF - WARM_BAND_F) return "warm";
  return "fine";
}

export interface TabletReading {
  temperatureF: number;
  percent: number | null;
  charging: ChargingState | null;
  reportedAt: number;
}

function age(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours ago` : "more than a day ago";
}

/** "How hot is the tablet?": the battery's temperature and whether that's fine, warm or too hot. */
export function tabletHeatReply(reading: TabletReading | null, warnF: number, now: number, alertUp = false): string {
  if (!reading) return "I don't have a temperature from the tablet yet. It comes from the HomeHub wall screen app.";
  const degrees = Math.round(reading.temperatureF);
  const old = now - reading.reportedAt > FRESH_MS;
  const lead = old ? `The last reading, ${age(now - reading.reportedAt)}, had the tablet's battery at ${degrees} degrees` : `The tablet's battery is ${degrees} degrees`;
  const band = heatBand(reading.temperatureF, warnF);
  if (band === "hot") return `${lead}. That's too hot: check the airflow behind the frame.`;
  // The parents' alert is still up: say so rather than "fine" while it cools.
  if (alertUp) return `${lead}. It's cooling down; the heat alert clears once it stays below ${clearBelowF(warnF)} degrees.`;
  if (band === "warm") return `${lead}. That's warm, but fine.`;
  return `${lead}. That's fine.`;
}

/** The same, as quoted data for the voice model. */
export function formatTabletHeat(reading: TabletReading | null, warnF: number, now: number, alertUp = false): string {
  if (!reading) return "No reading from the wall tablet yet (it comes from the HomeHub wall screen app).";
  const parts = [
    `Wall tablet battery: ${Math.round(reading.temperatureF)}°F (${heatBand(reading.temperatureF, warnF) === "hot" ? "too hot" : heatBand(reading.temperatureF, warnF)})`,
    `warning at ${warnF}°F`,
    `read ${now - reading.reportedAt < 90_000 ? "just now" : age(now - reading.reportedAt)}`,
  ];
  if (reading.percent !== null) parts.push(`${reading.percent}% charged`);
  if (reading.charging) parts.push(reading.charging.replace("_", " "));
  if (alertUp) parts.push(`the parents' heat alert is up until it stays below ${clearBelowF(warnF)}°F`);
  return `${parts.join(", ")}.`;
}

// Loads and saves the wall tablet's battery reading and heat alert
// (kiosk_tablet_battery, migration 0103). The rule is in lib/tabletHeat.ts.
// Before the migration runs, reports are accepted and dropped, the voice
// answer says there's no reading, and Settings says it needs the update.

import { db, kioskTabletBatteryTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isMissingTable } from "./dbErrors";
import { recordActivity } from "./householdActivity";
import {
  DEFAULT_WARN_F, MAX_RAISES_PER_DAY, clearForNewWarning, evaluateTabletHeat, type BatteryReport, type HeatResult, type TabletReading,
} from "./tabletHeat";

export class TabletHeatNeedsMigration extends Error {}

const TABLET_ACTOR = { memberId: null, label: "Wall tablet" };

export interface TabletHeat {
  warnF: number;
  reading: TabletReading | null;
  alert: { startedAt: Date; peakF: number } | null;
}

type Row = typeof kioskTabletBatteryTable.$inferSelect;

function shape(row: Row | undefined): TabletHeat {
  if (!row) return { warnF: DEFAULT_WARN_F, reading: null, alert: null };
  return {
    warnF: row.warnF,
    reading: row.temperatureF !== null && row.reportedAt
      ? { temperatureF: row.temperatureF, percent: row.percent, charging: row.charging as TabletReading["charging"], reportedAt: row.reportedAt.getTime() }
      : null,
    alert: row.alertStartedAt ? { startedAt: row.alertStartedAt, peakF: row.alertPeakF ?? row.temperatureF ?? row.warnF } : null,
  };
}

/** The household's warning temperature, latest reading and alert. Defaults before 0103 or before any report. */
export async function getTabletHeat(householdId: number): Promise<TabletHeat> {
  try {
    const [row] = await db.select().from(kioskTabletBatteryTable).where(eq(kioskTabletBatteryTable.householdId, householdId));
    return shape(row);
  } catch (err) {
    if (isMissingTable(err)) return shape(undefined);
    throw err;
  }
}

// When the alert was raised, per household, over the last day (memory only: a
// restart forgets, which at worst allows MAX_RAISES_PER_DAY more).
const raises = new Map<number, number[]>();
const DAY_MS = 24 * 60 * 60_000;

function raisesToday(householdId: number, now: number): number {
  const recent = (raises.get(householdId) ?? []).filter(at => now - at < DAY_MS);
  raises.set(householdId, recent);
  return recent.length;
}

function stateOf(row: Row | undefined) {
  return {
    warnF: row?.warnF ?? DEFAULT_WARN_F,
    reportedAt: row?.reportedAt?.getTime() ?? null,
    hotSince: row?.hotSince?.getTime() ?? null,
    coolSince: row?.coolSince?.getTime() ?? null,
    alertStartedAt: row?.alertStartedAt?.getTime() ?? null,
    alertPeakF: row?.alertPeakF ?? null,
    alertClearedAt: row?.alertClearedAt?.getTime() ?? null,
  };
}

function columns(result: HeatResult) {
  const date = (ms: number | null) => (ms === null ? null : new Date(ms));
  return {
    hotSince: date(result.hotSince),
    coolSince: date(result.coolSince),
    alertStartedAt: date(result.alertStartedAt),
    alertPeakF: result.alertPeakF,
    alertClearedAt: date(result.alertClearedAt),
  };
}

const degrees = (value: number) => `${Math.round(value)}°F`;

/** Saves a report, applies the alert rule and records Activity when the alert starts or ends. Returns the warning temperature. */
export async function saveBatteryReport(householdId: number, report: BatteryReport, now = Date.now()): Promise<{ warnF: number; saved: boolean; alertUp: boolean }> {
  let outcome: { warnF: number; result: HeatResult };
  try {
    outcome = await db.transaction(async tx => {
      await tx.insert(kioskTabletBatteryTable).values({ householdId }).onConflictDoNothing();
      const [row] = await tx.select().from(kioskTabletBatteryTable).where(eq(kioskTabletBatteryTable.householdId, householdId)).for("update");
      const state = { ...stateOf(row), raisesToday: raisesToday(householdId, now) };
      const result = evaluateTabletHeat(state, report.temperatureF, now);
      await tx.update(kioskTabletBatteryTable).set({
        temperatureF: report.temperatureF,
        percent: report.percent,
        charging: report.charging,
        reportedAt: new Date(now),
        ...columns(result),
        updatedAt: new Date(now),
      }).where(eq(kioskTabletBatteryTable.householdId, householdId));
      return { warnF: state.warnF, result };
    });
  } catch (err) {
    if (isMissingTable(err)) return { warnF: DEFAULT_WARN_F, saved: false, alertUp: false };
    throw err;
  }
  // Outside the transaction, after it succeeded (recordActivity never throws).
  // Grouped: an alert that comes and goes within 30 minutes is one item, not many.
  if (outcome.result.raised) {
    if (raises.size > 1_000) raises.clear();
    raises.set(householdId, [...(raises.get(householdId) ?? []), now].slice(-MAX_RAISES_PER_DAY));
    await recordActivity({ householdId, kind: "tablet.hot", actor: TABLET_ACTOR, target: null, detail: degrees(report.temperatureF), groupKey: "tablet" });
  } else if (outcome.result.cleared) {
    await recordActivity({ householdId, kind: "tablet.ok", actor: TABLET_ACTOR, target: null, detail: degrees(report.temperatureF), groupKey: "tablet" });
  }
  return { warnF: outcome.warnF, saved: true, alertUp: outcome.result.alertStartedAt !== null };
}

/** A parent's new warning temperature. An alert already below the new clear point goes away. */
export async function saveWarnF(householdId: number, warnF: number, now = Date.now()): Promise<void> {
  let cleared = false;
  let temperature: number | null = null;
  try {
    await db.transaction(async tx => {
      await tx.insert(kioskTabletBatteryTable).values({ householdId, warnF }).onConflictDoNothing();
      const [row] = await tx.select().from(kioskTabletBatteryTable).where(eq(kioskTabletBatteryTable.householdId, householdId)).for("update");
      const result = clearForNewWarning({ ...stateOf(row), warnF, temperatureF: row?.temperatureF ?? null }, now);
      cleared = result.cleared;
      temperature = row?.temperatureF ?? null;
      await tx.update(kioskTabletBatteryTable).set({ warnF, ...columns(result), updatedAt: new Date(now) })
        .where(eq(kioskTabletBatteryTable.householdId, householdId));
    });
  } catch (err) {
    if (isMissingTable(err)) throw new TabletHeatNeedsMigration("Migration 0103 hasn't been applied");
    throw err;
  }
  if (cleared && temperature !== null) {
    await recordActivity({ householdId, kind: "tablet.ok", actor: TABLET_ACTOR, target: null, detail: degrees(temperature), groupKey: "tablet" });
  }
}

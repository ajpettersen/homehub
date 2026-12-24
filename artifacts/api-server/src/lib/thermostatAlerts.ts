// Thermostat alerts: "the cabin dropped below 55°F", "the cabin is above
// 82°F", "the cabin thermostat hasn't reported for hours". The cabin sits
// empty in winter, so a failed furnace is the thing this is for.
//
// A timer checks every connected household about every 10 minutes, through
// the same cache the app uses (so ecobee and Resideo are still asked at most
// every 5 minutes), and backs off while a provider is failing. An alert is
// raised once when a limit is crossed and goes away as soon as the reading
// is back inside it. Anti-flapping is on the raising side: for a while after
// a clear, the same alert only comes back if it goes clearly past the limit,
// so a temperature hovering at the line doesn't raise one every check. Alerts
// show in the signed-in app (banner, Home → Activity for parents) and, as
// temperature plus thermostat name only, on the wall screen.
//
// Parents who turned it on get a phone push when one is raised and when it
// clears (lib/parentAlerts.ts, which reads these rows once a minute).

import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { isMissingTable, nullIfMissingTable, sqlState } from "./dbErrors";
import { db, ecobeeConnectionsTable, honeywellConnectionsTable, thermostatAlertsTable, thermostatSettingsTable } from "@workspace/db";
import { recordActivity, type ActivityKind } from "./householdActivity";
import { connectionProblems, featureNeedsParent, syncConnectionActivity } from "./connectionHealth";
import { cachedThermostatControls, cachedThermostatEntries, refreshThermostatEntries, signInAlertKey, type ThermostatControl, type ThermostatEntry } from "./thermostats";
import { getExitPinHash } from "./kioskExitPin";
import { thermostatRepeatsReady } from "./comeBackRules";
import { honeywellTokenStore } from "./honeywellConnection";
import { ecobeeTokenStore } from "./ecobeeConnection";

export type AlertKind = "low" | "high" | "offline";

export const DEFAULT_LOW_F = 55;
export const DEFAULT_HIGH_F = 82;
/**
 * After an alert clears, the same kind for the same thermostat only comes
 * back within REARM_MS if the temperature goes at least REARM_MARGIN_F past
 * the limit. Clearing itself has no margin: back inside the limit is normal.
 */
export const REARM_MS = 45 * 60_000;
export const REARM_MARGIN_F = 2;
/** No report for this long (provider down, or the thermostat itself offline) raises "offline". */
export const OFFLINE_AFTER_MS = 4 * 60 * 60_000;
/** Limits a parent can set, °F. */
export const LOW_RANGE_F: [number, number] = [35, 75];
export const HIGH_RANGE_F: [number, number] = [65, 100];
export const MIN_SPREAD_F = 5;

export interface AlertSettings {
  alertsEnabled: boolean;
  lowF: number;
  highF: number;
  showOnWall: boolean;
}

export function settingsOrDefaults(row: { alertsEnabled: boolean; lowLimitF: number | null; highLimitF: number | null; showOnWall: boolean } | undefined): AlertSettings {
  return {
    alertsEnabled: row?.alertsEnabled ?? true,
    lowF: row?.lowLimitF ?? DEFAULT_LOW_F,
    highF: row?.highLimitF ?? DEFAULT_HIGH_F,
    showOnWall: row?.showOnWall ?? false,
  };
}

export function toF(value: number, unit: "F" | "C"): number {
  return unit === "F" ? value : value * 9 / 5 + 32;
}

export interface AlertDraft { kind: AlertKind; temperatureF: number | null; limitF: number | null }

/**
 * What should change for one thermostat. Pure: the caller loads the state and
 * applies the result. `offlineSince` is when it was first seen not reporting.
 */
export function evaluateThermostat(
  entry: Pick<ThermostatEntry, "reading" | "readAt">,
  settings: AlertSettings,
  active: ReadonlySet<AlertKind>,
  offlineSince: number | null,
  now: number,
  /** When each kind last cleared for this thermostat (ms), if within REARM_MS: raising it again needs the margin. */
  recentClears: Partial<Record<AlertKind, number>> = {},
): { raise: AlertDraft[]; clear: AlertKind[]; offlineSince: number | null } {
  const raise: AlertDraft[] = [];
  const clear: AlertKind[] = [];
  if (!settings.alertsEnabled) return { raise, clear: [...active], offlineSince: null };

  const lastHeard = entry.readAt ? Date.parse(entry.readAt) : NaN;
  const quiet = !entry.reading.online || entry.reading.temperature === null || (Number.isFinite(lastHeard) && now - lastHeard > OFFLINE_AFTER_MS);
  const since = quiet ? offlineSince ?? (Number.isFinite(lastHeard) && entry.reading.online ? lastHeard : now) : null;
  if (quiet) {
    if (!active.has("offline") && since !== null && now - since >= OFFLINE_AFTER_MS) raise.push({ kind: "offline", temperatureF: null, limitF: null });
    // A thermostat that isn't reporting says nothing new about temperature: leave low/high as they are.
    return { raise, clear, offlineSince: since };
  }
  if (active.has("offline")) clear.push("offline");

  const temperatureF = toF(entry.reading.temperature!, entry.reading.unit);
  const rearming = (kind: AlertKind) => {
    const at = recentClears[kind];
    return at !== undefined && now - at < REARM_MS;
  };
  if (active.has("low")) {
    if (temperatureF >= settings.lowF) clear.push("low");
  } else if (temperatureF < settings.lowF - (rearming("low") ? REARM_MARGIN_F : 0)) {
    raise.push({ kind: "low", temperatureF, limitF: settings.lowF });
  }
  if (active.has("high")) {
    if (temperatureF <= settings.highF) clear.push("high");
  } else if (temperatureF > settings.highF + (rearming("high") ? REARM_MARGIN_F : 0)) {
    raise.push({ kind: "high", temperatureF, limitF: settings.highF });
  }
  return { raise, clear, offlineSince: null };
}

// ── storage ──────────────────────────────────────────────────────────────────

export async function loadThermostatSettings(householdId: number): Promise<Map<string, AlertSettings>> {
  // Before migration 0087: every thermostat on its defaults.
  const rows = await nullIfMissingTable(db.select().from(thermostatSettingsTable).where(eq(thermostatSettingsTable.householdId, householdId))) ?? [];
  return new Map(rows.map(row => [row.thermostatKey, settingsOrDefaults(row)]));
}

export async function activeThermostatAlerts(householdId: number) {
  // Before migration 0087: no alerts (and the check can't raise any).
  return await nullIfMissingTable(db.select().from(thermostatAlertsTable)
    .where(and(eq(thermostatAlertsTable.householdId, householdId), isNull(thermostatAlertsTable.clearedAt)))) ?? [];
}

/** When each kind last cleared per thermostat, within REARM_MS: "key:kind" → ms. */
export async function recentThermostatClears(householdId: number, now = Date.now()): Promise<Map<string, number>> {
  const rows = await nullIfMissingTable(db.select({
    key: thermostatAlertsTable.thermostatKey,
    kind: thermostatAlertsTable.kind,
    at: sql<Date>`max(${thermostatAlertsTable.clearedAt})`.mapWith(value => new Date(value as string)),
  }).from(thermostatAlertsTable)
    .where(and(eq(thermostatAlertsTable.householdId, householdId), gt(thermostatAlertsTable.clearedAt, new Date(now - REARM_MS))))
    .groupBy(thermostatAlertsTable.thermostatKey, thermostatAlertsTable.kind)) ?? [];
  return new Map(rows.map(row => [`${row.key}:${row.kind}`, row.at.getTime()]));
}

/**
 * Whether a stored alert is still happening, by the reading the server has
 * now. An alert whose thermostat is back in range (or reporting again) is
 * left out of every live list straight away, before the next check clears
 * its row. Unknown (no current reading): still happening.
 */
export function stillHappening(
  alert: { thermostatKey: string; kind: string },
  entries: Pick<ThermostatEntry, "key" | "reading" | "stale">[],
  settings: Map<string, AlertSettings>,
): boolean {
  const entry = entries.find(candidate => candidate.key === alert.thermostatKey);
  if (!entry || entry.stale) return true;
  const limits = settings.get(entry.key) ?? settingsOrDefaults(undefined);
  if (!limits.alertsEnabled) return false;
  const reporting = entry.reading.online && entry.reading.temperature !== null;
  if (alert.kind === "offline") return !reporting;
  if (!reporting) return true;
  const temperatureF = toF(entry.reading.temperature!, entry.reading.unit);
  if (alert.kind === "low") return temperatureF < limits.lowF;
  if (alert.kind === "high") return temperatureF > limits.highF;
  return true;
}

/** The alerts every live list shows (app banner, wall screen): stored and still happening. */
export async function liveThermostatAlerts(householdId: number) {
  const entries = cachedThermostatEntries(householdId);
  const [active, settings] = await Promise.all([
    activeThermostatAlerts(householdId),
    entries.length > 0 ? loadThermostatSettings(householdId) : Promise.resolve(new Map<string, AlertSettings>()),
  ]);
  return active.filter(alert => stillHappening(alert, entries, settings));
}

const ACTIVITY_FOR: Record<AlertKind, ActivityKind> = { low: "thermostat.low", high: "thermostat.high", offline: "thermostat.offline" };
const THERMOSTAT_ACTOR = { memberId: null, label: "Thermostat" };

function degreesF(value: number | null): string | null {
  return value === null ? null : `${Math.round(value)}°F`;
}

/** Runs the check for one household and saves what changed. Returns whether a provider failed (for backing off). */

/**
 * Which active alerts belong to thermostats that are gone, so they can be
 * dropped quietly. None while a provider is failing or signed out: then its
 * thermostats are only out of sight, and a cold cabin's alert stays up.
 */
export function goneAlertKeys(
  active: { thermostatKey: string }[],
  seen: Set<string>,
  providers: { failed: boolean; needsReconnect: readonly string[] },
): string[] {
  if (providers.failed || providers.needsReconnect.length > 0) return [];
  return [...new Set(active.filter(alert => !seen.has(alert.thermostatKey)).map(alert => alert.thermostatKey))];
}

export async function checkHousehold(householdId: number, now = Date.now()): Promise<{ failed: boolean }> {
  const { entries, failed, needsReconnect } = await refreshThermostatEntries(householdId, { honeywellStore: honeywellTokenStore, ecobeeStore: ecobeeTokenStore });
  const [settings, active, recent] = await Promise.all([loadThermostatSettings(householdId), activeThermostatAlerts(householdId), recentThermostatClears(householdId, now)]);
  const seen = new Set<string>();

  // A provider that stopped accepting HomeHub's sign-in can't be watched at
  // all. That's reported by lib/connectionHealth.ts (its banner, one Activity
  // item per break, the wall screen's plain line), and running it here, on the
  // timer, keeps a lost sign-in reported even when nobody has the app open.
  // Alert rows this check used to raise for it are cleared after that, so
  // there's never a moment with neither. Temperature alerts stay up meanwhile
  // (see "gone" below).
  await syncConnectionActivity(householdId, await connectionProblems(householdId));
  const signInKeys = (["ecobee", "honeywell"] as const).map(provider => signInAlertKey(householdId, provider));
  for (const key of signInKeys) seen.add(key);
  if (active.some(alert => signInKeys.includes(alert.thermostatKey))) {
    await db.update(thermostatAlertsTable).set({ clearedAt: new Date(now) })
      .where(and(eq(thermostatAlertsTable.householdId, householdId), inArray(thermostatAlertsTable.thermostatKey, signInKeys), isNull(thermostatAlertsTable.clearedAt)));
  }
  for (const entry of entries) {
    seen.add(entry.key);
    const mine = active.filter(alert => alert.thermostatKey === entry.key);
    const memoryKey = `${householdId}:${entry.key}`;
    const recentClears: Partial<Record<AlertKind, number>> = {};
    for (const kind of ["low", "high", "offline"] as const) {
      const at = recent.get(`${entry.key}:${kind}`);
      if (at !== undefined) recentClears[kind] = at;
    }
    const result = evaluateThermostat(entry, settings.get(entry.key) ?? settingsOrDefaults(undefined), new Set(mine.map(alert => alert.kind)), offlineSince.get(memoryKey) ?? null, now, recentClears);
    if (result.offlineSince === null) offlineSince.delete(memoryKey);
    else offlineSince.set(memoryKey, result.offlineSince);
    const label = `${entry.reading.place} · ${entry.reading.name}`.slice(0, 60);
    for (const draft of result.raise) {
      const inserted = await db.insert(thermostatAlertsTable).values({
        householdId,
        thermostatKey: entry.key,
        kind: draft.kind,
        name: entry.reading.name.slice(0, 60),
        place: entry.reading.place.slice(0, 60),
        temperatureF: draft.temperatureF,
        limitF: draft.limitF,
        startedAt: new Date(now),
      }).onConflictDoNothing().returning({ id: thermostatAlertsTable.id });
      if (inserted.length > 0) {
        await recordActivity({ householdId, kind: ACTIVITY_FOR[draft.kind], actor: THERMOSTAT_ACTOR, target: label, detail: degreesF(draft.temperatureF) });
      }
    }
    for (const kind of result.clear) {
      const cleared = await db.update(thermostatAlertsTable).set({ clearedAt: new Date(now) })
        .where(and(eq(thermostatAlertsTable.householdId, householdId), eq(thermostatAlertsTable.thermostatKey, entry.key), eq(thermostatAlertsTable.kind, kind), isNull(thermostatAlertsTable.clearedAt)))
        .returning({ id: thermostatAlertsTable.id });
      // "Back to normal" only when the temperature recovered, not when a parent switched alerts off.
      const enabled = (settings.get(entry.key) ?? settingsOrDefaults(undefined)).alertsEnabled;
      if (cleared.length > 0 && enabled && entry.reading.temperature !== null) {
        await recordActivity({ householdId, kind: "thermostat.ok", actor: THERMOSTAT_ACTOR, target: label, detail: degreesF(toF(entry.reading.temperature, entry.reading.unit)) });
      }
    }
  }
  // A thermostat that is gone (disconnected, removed) can't be watched: drop its alerts quietly.
  const goneKeys = goneAlertKeys(active, seen, { failed, needsReconnect });
  // Forget "not reporting since" for thermostats this household no longer has
  // (not while a provider or the database failed: they're only out of sight).
  if (!failed) for (const memoryKey of offlineSince.keys()) {
    if (memoryKey.startsWith(`${householdId}:`) && !seen.has(memoryKey.slice(String(householdId).length + 1))) offlineSince.delete(memoryKey);
  }
  if (goneKeys.length > 0) {
    await db.update(thermostatAlertsTable).set({ clearedAt: new Date(now) })
      .where(and(eq(thermostatAlertsTable.householdId, householdId), isNull(thermostatAlertsTable.clearedAt), inArray(thermostatAlertsTable.thermostatKey, goneKeys)));
  }
  return { failed };
}

// ── the timer ────────────────────────────────────────────────────────────────

const offlineSince = new Map<string, number>();
const CHECK_EVERY_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const nextCheck = new Map<number, { at: number; wait: number }>();
let running = false;

async function connectedHouseholds(): Promise<number[]> {
  const [honeywell, ecobee] = await Promise.all([
    // Signed-out ones too: they cost no provider call (the stored login says
    // "reconnect" before anything is sent) and they need the sign-in alert.
    db.select({ id: honeywellConnectionsTable.householdId }).from(honeywellConnectionsTable),
    db.select({ id: ecobeeConnectionsTable.householdId }).from(ecobeeConnectionsTable),
  ]);
  return [...new Set([...honeywell, ...ecobee].map(row => row.id))];
}

/** One pass over every connected household. Never throws; failures are reported by name only. */
/** When this server started, and when its thermostat check last finished (comeBackRules.thermostatRepeatsReady). */
const BOOT_AT = Date.now();
let lastCheckAt: number | null = null;
export function noteThermostatCheck(at: number): void { lastCheckAt = at; }
export function thermostatRepeatsReadyNow(now = Date.now()): boolean {
  return thermostatRepeatsReady({ bootAt: BOOT_AT, checkedAt: lastCheckAt, now });
}

export async function runThermostatChecks(report: (what: string, name: string | undefined) => void, now = Date.now()): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (const householdId of await connectedHouseholds()) {
      const plan = nextCheck.get(householdId);
      if (plan && plan.at > now) continue;
      try {
        const { failed } = await checkHousehold(householdId, now);
        // While a provider is failing, ask less often: 10, 20, 40, then every 60 minutes.
        const wait = failed ? Math.min(MAX_BACKOFF_MS, (plan?.wait ?? CHECK_EVERY_MS / 2) * 2) : CHECK_EVERY_MS;
        nextCheck.set(householdId, { at: now + wait - 30_000, wait });
      } catch (err) {
        // Before migration 0087 there's nowhere to keep alerts: wait quietly and look again in an hour.
        if (!isMissingTable(err)) report("Thermostat alert check failed", sqlState(err) ?? (err instanceof Error ? err.name : undefined));
        const wait = isMissingTable(err) ? MAX_BACKOFF_MS : MAX_BACKOFF_MS / 2;
        nextCheck.set(householdId, { at: now + wait, wait });
      }
    }
  } catch (err) {
    if (!isMissingTable(err)) report("Thermostat alert check couldn't list households", sqlState(err) ?? (err instanceof Error ? err.name : undefined));
  } finally {
    running = false;
    noteThermostatCheck(Date.now());
  }
}

export function startThermostatAlertChecks(report: (what: string, name: string | undefined) => void): void {
  const run = () => void runThermostatChecks(report);
  const first = setTimeout(run, 60_000);
  first.unref();
  const timer = setInterval(run, CHECK_EVERY_MS);
  timer.unref();
}

// ── what the wall screen gets ────────────────────────────────────────────────

export interface KioskThermostat {
  name: string;
  place: string;
  temperature: number | null;
  unit: "F" | "C";
  mode: string;
  heatSetpoint: number | null;
  coolSetpoint: number | null;
  running: "heating" | "cooling" | "idle" | null;
  humidity: number | null;
  online: boolean;
  main: boolean;
  alert: AlertKind | null;
  asOf: string | null;
  /**
   * Only on the wall screen's own answer (`withControls`), only while an exit
   * PIN is set, and only for a thermostat HomeHub could change right now: the
   * opaque key (an HMAC, never a device id) and the range the − / + buttons
   * may go to. Every change still needs the PIN, checked by the server.
   */
  key?: string;
  control?: KioskThermostatControl;
}

/** heat / cool are null when the mode doesn't use them (heat only in heat or auto, cool only in cool or auto). */
export interface KioskThermostatControl {
  heat: [number, number] | null;
  cool: [number, number] | null;
  gap: number;
  step: number;
  held: boolean;
}

export interface KioskAlert { name: string; place: string; kind: AlertKind; temperature: number | null; unit: "F" | "C" }

const KIOSK_MAX = 8;
const ALERT_ORDER: AlertKind[] = ["low", "high", "offline"];

/**
 * Every thermostat, from the cache only (never a provider call), shaped for
 * the paired wall screen: no keys, ids, tokens or limits. Home first.
 */
export async function kioskThermostats(
  householdId: number,
  options: { withControls?: boolean } = {},
): Promise<{ thermostats: KioskThermostat[]; alerts: KioskAlert[]; needsParent: boolean }> {
  const entries = cachedThermostatEntries(householdId);
  const [settings, active, needsParent, pinSet] = await Promise.all([
    entries.length > 0 ? loadThermostatSettings(householdId) : Promise.resolve(new Map<string, AlertSettings>()),
    activeThermostatAlerts(householdId),
    // A yes/no only: "Thermostats need a parent…", never which service (lib/connectionHealth.ts).
    featureNeedsParent(householdId, "thermostats").catch(() => false),
    // The − / + controls show only while an exit PIN is set (every change needs it).
    options.withControls && entries.length > 0 ? getExitPinHash(householdId).then(hash => hash !== null) : Promise.resolve(false),
  ]);
  const controls = pinSet ? cachedThermostatControls(householdId) : undefined;
  // Only what's still happening by the cached reading (see stillHappening).
  return { ...shapeKioskThermostats(entries, settings, active.filter(alert => stillHappening(alert, entries, settings)), controls), needsParent };
}

/** Text that renders in a fixed-height row: one line, at most this long. */
export const KIOSK_TEXT_MAX = 40;
export function capText(text: string, max = KIOSK_TEXT_MAX): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** An active alert row → what the app's banner shows. The wall screen's alerts come from the same rows (see below). */
export function alertView(row: { name: string; place: string; kind: AlertKind; temperatureF: number | null; limitF: number | null; startedAt: Date }) {
  return {
    name: capText(row.name),
    place: capText(row.place),
    kind: row.kind,
    temperatureF: row.temperatureF === null ? null : Math.round(row.temperatureF),
    limitF: row.limitF === null ? null : Math.round(row.limitF),
    startedAt: row.startedAt.toISOString(),
  };
}

function wallControl(entry: ThermostatEntry, control: ThermostatControl | undefined): { key?: string; control?: KioskThermostatControl } {
  if (!control || entry.stale) return {};
  const { mode } = entry.reading;
  const heat = mode === "heat" || mode === "auto" ? control.heat : null;
  const cool = mode === "cool" || mode === "auto" ? control.cool : null;
  if (!heat && !cool) return {};
  return { key: entry.key, control: { heat, cool, gap: control.gap, step: control.step, held: control.held } };
}

/** The wall screen's answer from cached entries, settings and active alerts. Pure, for tests. */
export function shapeKioskThermostats(
  allEntries: ThermostatEntry[],
  settings: Map<string, AlertSettings>,
  active: { thermostatKey: string; kind: AlertKind; name: string; place: string; temperatureF: number | null; limitF: number | null; startedAt: Date }[],
  controls?: Map<string, ThermostatControl>,
): { thermostats: KioskThermostat[]; alerts: KioskAlert[] } {
  const entries = allEntries.slice(0, KIOSK_MAX);
  const picked = entries.findIndex(entry => settings.get(entry.key)?.showOnWall);
  const home = entries.findIndex(entry => entry.reading.place.toLowerCase() === "home");
  const fallback = home >= 0 ? home : Math.max(0, entries.findIndex(entry => entry.reading.provider === "ecobee"));
  const main = picked >= 0 ? picked : fallback;
  // The same active alert rows the signed-in banner (GET /api/thermostats/alerts)
  // shows and Home → Activity recorded when they were raised, so the three agree.
  const alerts: KioskAlert[] = [...active]
    .sort((a, b) => ALERT_ORDER.indexOf(a.kind) - ALERT_ORDER.indexOf(b.kind))
    .map(row => {
      const view = alertView(row);
      return { name: view.name, place: view.place, kind: view.kind, temperature: view.temperatureF, unit: "F" as const };
    });
  const thermostats = entries.map((entry, index): KioskThermostat => {
    const kinds = active.filter(alert => alert.thermostatKey === entry.key).map(alert => alert.kind);
    const alert = ALERT_ORDER.find(kind => kinds.includes(kind)) ?? null;
    const { reading } = entry;
    return {
      name: capText(reading.name),
      place: capText(reading.place),
      temperature: reading.temperature,
      unit: reading.unit,
      mode: reading.mode,
      heatSetpoint: reading.heatSetpoint,
      coolSetpoint: reading.coolSetpoint,
      running: reading.running ?? null,
      humidity: reading.humidity,
      online: reading.online,
      main: index === main,
      alert,
      asOf: entry.readAt,
      ...wallControl(entry, controls?.get(entry.key)),
    };
  });
  return { thermostats, alerts };
}

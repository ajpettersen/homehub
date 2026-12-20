// Phone alerts for parents (the rules are in lib/parentAlertRules.ts).
//
// Once a minute: find the parents' devices with push on, see what's
// happening (from HomeHub's own tables, plus a capped doorbell watch, see
// lib/parentAlertsRing.ts, and an hourly Ring battery check, see
// lib/ringBatteryWatch.ts), plan who gets what, and send it through the
// existing web push. Everything is read here, at send time, rather than
// hooked into where things happen, so an alert held back by quiet hours goes
// out in the morning if it's still true, and nothing else had to change.
//
// Signed-in app only: nothing here is reachable from /api/kiosk or voice.
// Logs carry kinds and counts only, never what a push said.

import { and, desc, eq, gt, gte, inArray, isNotNull, sql } from "drizzle-orm";
import {
  db,
  calendarSuggestionsTable,
  familyMembersTable,
  groceryRequestsTable,
  householdActivityTable,
  householdNotificationPreferencesTable,
  kioskTabletBatteryTable,
  notificationDeliveryTable,
  parentAlertSettingsTable,
  rewardRequestsTable,
  walletInvestRequestsTable,
  thermostatAlertsTable,
  userProfilesTable,
  userSessionsTable,
  webPushSubscriptionsTable,
  workoutPreferencesTable,
} from "@workspace/db";
import { webPush } from "./webPush";
import { claimDelivery, markSent, releaseClaim } from "./notificationDelivery";
import { connectionProblems, syncConnectionActivity } from "./connectionHealth";
import { cachedThermostatEntries, signInAlertKey } from "./thermostats";
import { loadThermostatSettings, settingsOrDefaults, stillHappening, toF } from "./thermostatAlerts";
import { ringTokenStore } from "./ringConnection";
import { forgetRingWatchExcept, recentRings, RingWatchError } from "./parentAlertsRing";
import {
  CLEAR_MAX_AGE_MS,
  KIDS_ASK_MAX_AGE_MS,
  connectionAlert,
  doorbellAlert,
  isQuietNow,
  homeCheckDueAlert,
  lastKidsPushKey,
  planParentAlerts,
  prefsOrDefaults,
  pushPayload,
  ringBatteryAlert,
  aiUsageAlert,
  tabletHotAlert,
  tabletOkAlert,
  thermostatClearedAlert,
  thermostatRaisedAlert,
  type CalendarIdeaRow,
  type DeliveryKind,
  type Device,
  type KidAsk,
  type ParentAlert,
  type ParentAlertPrefs,
  type PlannedAlert,
} from "./parentAlertRules";
import { keepRingBatteriesInLine, lowRingBatteries, onRingBatteryError, watchRingBatteries } from "./ringBatteryWatch";
import { dueAiUsageAlerts } from "./aiUsage";
import { guessedGroceryAsks } from "./voiceAskerMarks";
import { dueHomeChecks } from "./homeCheckReminders";

/** Missing table (42P01) or column (42703): migration 0121 hasn't been applied. */

export function needsMigration(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } } | null)?.code
    ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "42P01" || code === "42703";
}

// ── settings ─────────────────────────────────────────────────────────────────

const missingColumn = (err: unknown) => ((err as { code?: string } | null)?.code
  ?? (err as { cause?: { code?: string } } | null)?.cause?.code) === "42703";

/** The columns from 0121, read and saved even before the later switches' migrations. */
const BASE_COLUMNS = {
  householdId: parentAlertSettingsTable.householdId,
  memberId: parentAlertSettingsTable.memberId,
  connections: parentAlertSettingsTable.connections,
  tabletHeat: parentAlertSettingsTable.tabletHeat,
  thermostats: parentAlertSettingsTable.thermostats,
  doorbell: parentAlertSettingsTable.doorbell,
  kidsAsks: parentAlertSettingsTable.kidsAsks,
  quietHours: parentAlertSettingsTable.quietHours,
  quietStart: parentAlertSettingsTable.quietStart,
  quietEnd: parentAlertSettingsTable.quietEnd,
  timezone: parentAlertSettingsTable.timezone,
};
/**
 * Switches added later, oldest first, each with its migration: calendar_ideas
 * (0130), home_checks (0136), ring_battery (0138), ai_usage (0140). Until one is applied it's
 * left out of reads (so it reads as its default, on) and saves.
 */
const LATER_SWITCHES = [
  { column: "calendar_ideas", key: "calendarIdeas", field: parentAlertSettingsTable.calendarIdeas },
  { column: "home_checks", key: "homeChecks", field: parentAlertSettingsTable.homeChecks },
  { column: "ring_battery", key: "ringBattery", field: parentAlertSettingsTable.ringBattery },
  { column: "ai_usage", key: "aiUsage", field: parentAlertSettingsTable.aiUsage },
] as const;
type LaterKey = (typeof LATER_SWITCHES)[number]["key"];
type SettingsRow = Omit<typeof parentAlertSettingsTable.$inferSelect, LaterKey | "updatedAt"> & Partial<Record<LaterKey, boolean>>;

/** Settings rows; a switch whose column isn't there yet (the newest first) is left out, so it reads as its default, on. */
async function selectSettings(where: ReturnType<typeof eq>): Promise<SettingsRow[]> {
  try {
    return await db.select().from(parentAlertSettingsTable).where(where);
  } catch (err) {
    if (!missingColumn(err)) throw err;
  }
  for (let keep = LATER_SWITCHES.length - 1; ; keep -= 1) {
    const columns = { ...BASE_COLUMNS, ...Object.fromEntries(LATER_SWITCHES.slice(0, keep).map(entry => [entry.key, entry.field])) };
    try {
      return await db.select(columns).from(parentAlertSettingsTable).where(where) as SettingsRow[];
    } catch (err) {
      if (!missingColumn(err) || keep === 0) throw err;
    }
  }
}

export async function readParentAlertPrefs(householdId: number, memberId: number): Promise<{ prefs: ParentAlertPrefs; available: boolean }> {
  try {
    const [row] = await selectSettings(and(
      eq(parentAlertSettingsTable.householdId, householdId),
      eq(parentAlertSettingsTable.memberId, memberId),
    )!);
    return { prefs: prefsOrDefaults(row), available: true };
  } catch (err) {
    if (needsMigration(err)) return { prefs: prefsOrDefaults(null), available: false };
    throw err;
  }
}

const BASE_SAVED = [
  ["connections", "connections"], ["tablet_heat", "tabletHeat"], ["thermostats", "thermostats"], ["doorbell", "doorbell"],
  ["kids_asks", "kidsAsks"], ["quiet_hours", "quietHours"], ["quiet_start", "quietStart"], ["quiet_end", "quietEnd"], ["timezone", "timezone"],
] as const;

export async function saveParentAlertPrefs(householdId: number, memberId: number, prefs: ParentAlertPrefs): Promise<ParentAlertPrefs> {
  const values = {
    connections: prefs.connections,
    tabletHeat: prefs.tabletHeat,
    thermostats: prefs.thermostats,
    doorbell: prefs.doorbell,
    kidsAsks: prefs.kidsAsks,
    calendarIdeas: prefs.calendarIdeas,
    homeChecks: prefs.homeChecks,
    ringBattery: prefs.ringBattery,
    aiUsage: prefs.aiUsage,
    quietHours: prefs.quietHours,
    quietStart: prefs.quietStart,
    quietEnd: prefs.quietEnd,
    timezone: prefs.timezone,
  };
  try {
    const [row] = await db.insert(parentAlertSettingsTable).values({ householdId, memberId, ...values })
      .onConflictDoUpdate({
        target: [parentAlertSettingsTable.householdId, parentAlertSettingsTable.memberId],
        set: { ...values, updatedAt: new Date() },
      }).returning();
    return prefsOrDefaults(row);
  } catch (err) {
    if (!missingColumn(err)) throw err;
  }
  // Before a later switch's migration: everything but it (and any newer one), which stays on.
  // By hand: Drizzle names every schema column in an insert, the new ones too. Column names are
  // the fixed lists above; every value is a parameter.
  for (let keep = LATER_SWITCHES.length - 1; ; keep -= 1) {
    const columns: Array<readonly [string, keyof typeof values]> = [...BASE_SAVED, ...LATER_SWITCHES.slice(0, keep).map(entry => [entry.column, entry.key] as const)];
    try {
      await db.execute(sql`
        INSERT INTO parent_alert_settings (household_id, member_id, ${sql.raw(columns.map(([column]) => column).join(", "))})
        VALUES (${householdId}, ${memberId}, ${sql.join(columns.map(([, key]) => sql`${values[key]}`), sql`, `)})
        ON CONFLICT (household_id, member_id) DO UPDATE SET
          ${sql.raw(columns.map(([column]) => `${column} = EXCLUDED.${column}`).join(", "))}, updated_at = now()`);
      const { prefs: saved } = await readParentAlertPrefs(householdId, memberId);
      return saved;
    } catch (err) {
      if (!missingColumn(err) || keep === 0) throw err;
    }
  }
}

/** The household's clock: Settings → Notifications' zone, else Workouts', else UTC. */
export async function householdZones(householdIds: number[]): Promise<Map<number, string>> {
  const zones = new Map<number, string>(householdIds.map(id => [id, "UTC"]));
  if (householdIds.length === 0) return zones;
  const [workout, notification] = await Promise.all([
    db.select({ householdId: workoutPreferencesTable.householdId, timezone: workoutPreferencesTable.timezone })
      .from(workoutPreferencesTable).where(inArray(workoutPreferencesTable.householdId, householdIds)),
    db.select({ householdId: householdNotificationPreferencesTable.householdId, timezone: householdNotificationPreferencesTable.timezone })
      .from(householdNotificationPreferencesTable).where(inArray(householdNotificationPreferencesTable.householdId, householdIds)),
  ]);
  for (const row of workout) if (row.timezone && row.timezone !== "UTC") zones.set(row.householdId, row.timezone);
  for (const row of notification) if (row.timezone && row.timezone !== "UTC") zones.set(row.householdId, row.timezone);
  return zones;
}

// ── who ──────────────────────────────────────────────────────────────────────

export interface ParentDevice extends Device {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Devices with push on whose account is an approved family account linked to
 * a parent of the same household. Cleaners, kids, pending and unlinked
 * accounts never match the joins.
 */
async function parentDevices(now: Date): Promise<{ devices: ParentDevice[]; zones: Map<number, string> }> {
  const rows = await db.select({
    subscriptionId: webPushSubscriptionsTable.id,
    householdId: webPushSubscriptionsTable.householdId,
    endpoint: webPushSubscriptionsTable.endpoint,
    keys: webPushSubscriptionsTable.keys,
    memberId: familyMembersTable.id,
    admin: userProfilesTable.isAdmin,
  }).from(webPushSubscriptionsTable)
    .innerJoin(userProfilesTable, and(
      eq(userProfilesTable.clerkId, webPushSubscriptionsTable.clerkId),
      eq(userProfilesTable.householdId, webPushSubscriptionsTable.householdId),
      eq(userProfilesTable.role, "family"),
    ))
    .innerJoin(familyMembersTable, and(
      eq(familyMembersTable.id, userProfilesTable.linkedFamilyMemberId),
      eq(familyMembersTable.householdId, webPushSubscriptionsTable.householdId),
      eq(familyMembersTable.role, "parent"),
    ))
    // Still signed in somewhere: signing out everywhere (or a password change)
    // stops these too, so an old phone doesn't keep hearing about the house.
    .where(sql`EXISTS (SELECT 1 FROM ${userSessionsTable} WHERE ${userSessionsTable.clerkId} = ${webPushSubscriptionsTable.clerkId} AND ${userSessionsTable.expiresAt} > ${now})`);
  if (rows.length === 0) return { devices: [], zones: new Map() };
  const householdIds = [...new Set(rows.map(row => row.householdId))];
  const zones = await householdZones(householdIds);
  let settings: SettingsRow[] = [];
  try {
    settings = await selectSettings(inArray(parentAlertSettingsTable.householdId, householdIds));
  } catch (err) {
    // Before 0121: everyone on the defaults.
    if (!needsMigration(err)) throw err;
  }
  const byMember = new Map(settings.map(row => [`${row.householdId}:${row.memberId}`, row]));
  const devices = rows.map(row => {
    const prefs = prefsOrDefaults(byMember.get(`${row.householdId}:${row.memberId}`));
    return {
      subscriptionId: row.subscriptionId,
      householdId: row.householdId,
      memberId: row.memberId,
      endpoint: row.endpoint,
      keys: row.keys as { p256dh: string; auth: string },
      prefs,
      admin: row.admin === true,
      quiet: isQuietNow(prefs, now, zones.get(row.householdId) ?? "UTC"),
    };
  });
  return { devices, zones };
}

// ── what's happening ─────────────────────────────────────────────────────────

const CONNECTION_SYNC_EVERY_MS = 10 * 60_000;
const lastConnectionSync = new Map<number, number>();

async function connectionAlerts(householdIds: number[], now: number): Promise<ParentAlert[]> {
  // The thermostat timer already does this for households with thermostats;
  // here every household with a parent's push on gets it too. Database only.
  for (const householdId of householdIds) {
    if (now - (lastConnectionSync.get(householdId) ?? 0) < CONNECTION_SYNC_EVERY_MS) continue;
    lastConnectionSync.set(householdId, now);
    await syncConnectionActivity(householdId, await connectionProblems(householdId, { now }));
  }
  const rows = await db.select({
    id: householdActivityTable.id,
    householdId: householdActivityTable.householdId,
    label: householdActivityTable.actorLabel,
    problem: householdActivityTable.detail,
    link: householdActivityTable.link,
  }).from(householdActivityTable).where(and(
    inArray(householdActivityTable.householdId, householdIds),
    eq(householdActivityTable.kind, "connection.broken"),
  ));
  return rows.flatMap(row => {
    const alert = connectionAlert({ id: row.id, householdId: row.householdId, label: row.label ?? "", problem: row.problem ?? "", link: row.link });
    return alert ? [alert] : [];
  });
}

async function tabletAlerts(householdIds: number[], now: number): Promise<ParentAlert[]> {
  let rows: Array<typeof kioskTabletBatteryTable.$inferSelect> = [];
  try {
    rows = await db.select().from(kioskTabletBatteryTable).where(inArray(kioskTabletBatteryTable.householdId, householdIds));
  } catch (err) {
    if (needsMigration(err)) return [];
    throw err;
  }
  const alerts: ParentAlert[] = [];
  for (const row of rows) {
    if (row.alertStartedAt) {
      alerts.push(tabletHotAlert(row.householdId, row.alertStartedAt.getTime(), row.temperatureF));
    } else if (row.alertClearedAt && now - row.alertClearedAt.getTime() <= CLEAR_MAX_AGE_MS) {
      // The row forgets when the alert started once it clears, so "cooled
      // down" follows the last hot push this household was sent before then.
      const [last] = await db.select({ key: notificationDeliveryTable.dedupeKey }).from(notificationDeliveryTable).where(and(
        eq(notificationDeliveryTable.householdId, row.householdId),
        eq(notificationDeliveryTable.kind, "parent.tablet-hot"),
        isNotNull(notificationDeliveryTable.sentAt),
        gte(notificationDeliveryTable.createdAt, new Date(row.alertClearedAt.getTime() - 7 * 24 * 60 * 60_000)),
        sql`${notificationDeliveryTable.createdAt} <= ${row.alertClearedAt}`,
      )).orderBy(desc(notificationDeliveryTable.createdAt)).limit(1);
      const startedAt = last ? Number(/^parent:tablet-hot:\d+:(\d+):/.exec(last.key)?.[1]) : NaN;
      if (Number.isFinite(startedAt)) alerts.push(tabletOkAlert(row.householdId, startedAt, row.alertClearedAt.getTime(), row.temperatureF));
    }
  }
  return alerts;
}

async function thermostatAlerts(householdIds: number[], now: number): Promise<ParentAlert[]> {
  let rows: Array<typeof thermostatAlertsTable.$inferSelect> = [];
  try {
    rows = await db.select().from(thermostatAlertsTable).where(and(
      inArray(thermostatAlertsTable.householdId, householdIds),
      sql`(${thermostatAlertsTable.clearedAt} IS NULL OR ${thermostatAlertsTable.clearedAt} > ${new Date(now - CLEAR_MAX_AGE_MS)})`,
    ));
  } catch (err) {
    if (needsMigration(err)) return [];
    throw err;
  }
  const alerts: ParentAlert[] = [];
  for (const householdId of new Set(rows.map(row => row.householdId))) {
    const mine = rows.filter(row => row.householdId === householdId);
    // Old sign-in alert rows: a lost sign-in is a connection alert now.
    const signInKeys = new Set((["ecobee", "honeywell"] as const).map(provider => signInAlertKey(householdId, provider)));
    const entries = cachedThermostatEntries(householdId);
    const settings = await loadThermostatSettings(householdId);
    for (const row of mine) {
      if (signInKeys.has(row.thermostatKey)) continue;
      const limits = settings.get(row.thermostatKey) ?? settingsOrDefaults(undefined);
      if (!row.clearedAt) {
        // Shown in the app and on the wall screen only while it's still happening.
        if (limits.alertsEnabled && stillHappening(row, entries, settings)) alerts.push(thermostatRaisedAlert(row));
        continue;
      }
      // "Back to normal" only for a real recovery: the thermostat is still
      // there, reporting, alerts on, and inside the limit (not removed or switched off).
      const entry = entries.find(candidate => candidate.key === row.thermostatKey);
      if (!entry || entry.stale || !limits.alertsEnabled || stillHappening(row, entries, settings)) continue;
      const temperatureF = entry.reading.temperature === null ? null : toF(entry.reading.temperature, entry.reading.unit);
      alerts.push(thermostatClearedAlert(row, temperatureF));
    }
  }
  return alerts;
}

async function doorbellAlerts(devices: Device[], report: Reporter): Promise<ParentAlert[]> {
  // Only while a parent wants doorbell pushes and could get one now.
  const watching = new Set(devices.filter(device => device.prefs.doorbell && !device.quiet).map(device => device.householdId));
  forgetRingWatchExcept(watching);
  const alerts: ParentAlert[] = [];
  for (const householdId of watching) {
    try {
      for (const ring of await recentRings(householdId, { store: ringTokenStore })) alerts.push(doorbellAlert(householdId, ring));
    } catch (err) {
      if (err instanceof RingWatchError && err.problem !== "not_connected") report("doorbell", err.problem);
    }
  }
  return alerts;
}

/**
 * Low Ring camera batteries. Ring's device list is read (at most hourly, and
 * not at all when Home or the doorbell watch read it lately) only for
 * households where a parent wants these and could get one now; the rows
 * themselves (one per low spell) are read for every household that wants them.
 */
async function ringBatteryAlerts(devices: Device[], report: Reporter): Promise<ParentAlert[]> {
  const wanting = devices.filter(device => device.prefs.ringBattery);
  const watching = new Set(wanting.filter(device => !device.quiet).map(device => device.householdId));
  const { problems } = await watchRingBatteries(watching, { store: ringTokenStore });
  for (const problem of new Set(problems)) if (problem !== "not_connected") report("ring batteries", problem);
  const rows = await lowRingBatteries([...new Set(wanting.map(device => device.householdId))]);
  return rows.map(ringBatteryAlert);
}

function stopWatchingRings(): ParentAlert[] {
  forgetRingWatchExcept(new Set());
  return [];
}

async function kidAsks(householdIds: number[], now: number): Promise<{ grocery: KidAsk[]; reward: KidAsk[]; money: KidAsk[] }> {
  const since = new Date(now - KIDS_ASK_MAX_AGE_MS);
  const [grocery, reward] = await Promise.all([
    db.select({ id: groceryRequestsTable.id, householdId: groceryRequestsTable.householdId, name: familyMembersTable.name, createdAt: groceryRequestsTable.createdAt })
      .from(groceryRequestsTable)
      .leftJoin(familyMembersTable, and(eq(familyMembersTable.id, groceryRequestsTable.memberId), eq(familyMembersTable.householdId, groceryRequestsTable.householdId)))
      .where(and(inArray(groceryRequestsTable.householdId, householdIds), eq(groceryRequestsTable.status, "pending"), gt(groceryRequestsTable.createdAt, since))),
    db.select({ id: rewardRequestsTable.id, householdId: rewardRequestsTable.householdId, name: familyMembersTable.name, createdAt: rewardRequestsTable.createdAt })
      .from(rewardRequestsTable)
      .leftJoin(familyMembersTable, and(eq(familyMembersTable.id, rewardRequestsTable.memberId), eq(familyMembersTable.householdId, rewardRequestsTable.householdId)))
      .where(and(inArray(rewardRequestsTable.householdId, householdIds), eq(rewardRequestsTable.status, "pending"), gt(rewardRequestsTable.createdAt, since))),
  ]);
  const shape = (row: { id: number; householdId: number; name: string | null; createdAt: Date }): KidAsk => ({ id: row.id, householdId: row.householdId, name: row.name, createdAt: row.createdAt.getTime() });
  // Asks to move Invest money to Spend (lib/walletBuckets.ts); none before migration 0131.
  const money = await db.select({ id: walletInvestRequestsTable.id, householdId: walletInvestRequestsTable.householdId, name: familyMembersTable.name, createdAt: walletInvestRequestsTable.createdAt })
    .from(walletInvestRequestsTable)
    .leftJoin(familyMembersTable, and(eq(familyMembersTable.id, walletInvestRequestsTable.memberId), eq(familyMembersTable.householdId, walletInvestRequestsTable.householdId)))
    .where(and(inArray(walletInvestRequestsTable.householdId, householdIds), eq(walletInvestRequestsTable.status, "pending"), gt(walletInvestRequestsTable.createdAt, since)))
    .catch(err => { if (needsMigration(err)) return []; throw err; });
  // Askers Homie guessed by voice are marked as guesses in the push (none before migration 0135).
  const guessed = await guessedGroceryAsks(grocery.map(row => row.id));
  return { grocery: grocery.map(row => ({ ...shape(row), ...(guessed.has(row.id) ? { byVoice: true } : {}) })), reward: reward.map(shape), money: money.map(shape) };
}

/**
 * Open get-ready ideas for events today or later (lib/calendarSuggestions*.ts):
 * ids and dates only, never words. Nothing before migration 0130.
 */
async function calendarIdeas(householdIds: number[], now: number): Promise<CalendarIdeaRow[]> {
  try {
    const rows = await db.select({
      id: calendarSuggestionsTable.id,
      householdId: calendarSuggestionsTable.householdId,
      dueDate: calendarSuggestionsTable.dueDate,
      eventDate: calendarSuggestionsTable.eventDate,
      eventAt: calendarSuggestionsTable.eventAt,
    }).from(calendarSuggestionsTable).where(and(
      inArray(calendarSuggestionsTable.householdId, householdIds),
      eq(calendarSuggestionsTable.state, "open"),
      // Today or later anywhere on Earth; the planner checks each parent's own day.
      gte(calendarSuggestionsTable.eventDate, new Date(now - 36 * 60 * 60_000).toISOString().slice(0, 10)),
    )).limit(200);
    return rows.map(row => ({ ...row, eventAt: row.eventAt ? row.eventAt.getTime() : null }));
  } catch (err) {
    if (needsMigration(err)) return [];
    throw err;
  }
}

/** Homes whose photo check-up came due in the last two weeks, each on its household's clock (lib/homeCheckReminders.ts). */
async function homeCheckAlerts(householdIds: number[], zones: Map<number, string>, now: Date): Promise<ParentAlert[]> {
  const due = await dueHomeChecks(householdIds, householdId => zones.get(householdId) ?? "UTC", now);
  return due.map(homeCheckDueAlert);
}

/**
 * The server's AI cost over the owner's line (lib/aiUsage.ts): only for the
 * owner's household, and only looked up while an admin there wants it.
 */
async function aiUsageAlerts(devices: Device[], now: Date): Promise<ParentAlert[]> {
  const wanting = new Set(devices.filter(device => device.admin && device.prefs.aiUsage).map(device => device.householdId));
  if (wanting.size === 0) return [];
  const due = await dueAiUsageAlerts(now);
  return due.filter(alert => wanting.has(alert.householdId)).map(aiUsageAlert);
}

// ── what was sent ────────────────────────────────────────────────────────────

async function sentKeys(keys: string[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db.select({ key: notificationDeliveryTable.dedupeKey }).from(notificationDeliveryTable)
    .where(and(inArray(notificationDeliveryTable.dedupeKey, keys), isNotNull(notificationDeliveryTable.sentAt)));
  return new Set(rows.map(row => row.key));
}

const KIDS_DELIVERY_KINDS: DeliveryKind[] = ["parent.kids-grocery", "parent.kids-reward", "parent.kids-money"];
/** Grouped pushes whose last one per device decides the next (kids' asks, calendar ideas). */
const GROUPED_DELIVERY_KINDS: DeliveryKind[] = [...KIDS_DELIVERY_KINDS, "parent.calendar-ideas"];

async function lastKidsPushes(householdIds: number[]): Promise<Map<string, { at: number; entityId: number }>> {
  const rows = await db.selectDistinctOn([notificationDeliveryTable.recipient, notificationDeliveryTable.kind], {
    recipient: notificationDeliveryTable.recipient,
    kind: notificationDeliveryTable.kind,
    entityId: notificationDeliveryTable.entityId,
    sentAt: notificationDeliveryTable.sentAt,
  }).from(notificationDeliveryTable).where(and(
    inArray(notificationDeliveryTable.householdId, householdIds),
    inArray(notificationDeliveryTable.kind, GROUPED_DELIVERY_KINDS),
    isNotNull(notificationDeliveryTable.sentAt),
  )).orderBy(notificationDeliveryTable.recipient, notificationDeliveryTable.kind, desc(notificationDeliveryTable.sentAt));
  const map = new Map<string, { at: number; entityId: number }>();
  for (const row of rows) {
    const subscriptionId = Number(row.recipient.replace(/^web:/, ""));
    if (!Number.isInteger(subscriptionId) || !row.sentAt) continue;
    map.set(lastKidsPushKey(subscriptionId, row.kind as DeliveryKind), { at: row.sentAt.getTime(), entityId: row.entityId });
  }
  return map;
}

// ── sending ──────────────────────────────────────────────────────────────────

function localDate(now: Date, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

type Outcome = "sent" | "gone" | "failed" | "taken" | "waiting";

/** A device whose push service refused: left alone for a while rather than retried every minute. Memory only. */
const failingDevices = new Map<number, number>();
const FAILED_DEVICE_WAIT_MS = 15 * 60_000;

export async function send(plan: PlannedAlert & { device: ParentDevice }, now: Date, zone: string): Promise<Outcome> {
  if ((failingDevices.get(plan.device.subscriptionId) ?? 0) > now.getTime()) return "waiting";
  const deliveryId = await claimDelivery({
    dedupeKey: plan.dedupeKey,
    householdId: plan.device.householdId,
    recipient: `web:${plan.device.subscriptionId}`,
    channel: "web",
    kind: plan.alert.deliveryKind,
    entityId: plan.alert.entityId,
    localDate: localDate(now, zone),
  });
  if (deliveryId === null) return "taken";
  try {
    await webPush.sendNotification(
      { endpoint: plan.device.endpoint, keys: plan.device.keys },
      JSON.stringify(pushPayload(plan.alert)),
      // A push service that never answers mustn't hold up every later run.
      { TTL: plan.alert.ttlSeconds, urgency: plan.alert.urgent ? "high" : "normal", timeout: 10_000 },
    );
    await markSent(deliveryId);
    failingDevices.delete(plan.device.subscriptionId);
    return "sent";
  } catch (error) {
    const statusCode = typeof error === "object" && error !== null && "statusCode" in error ? Number(error.statusCode) : undefined;
    if (statusCode === 404 || statusCode === 410) {
      // That browser turned push off: forget it, like the reminders do.
      await db.delete(webPushSubscriptionsTable).where(eq(webPushSubscriptionsTable.id, plan.device.subscriptionId));
      return "gone";
    }
    await releaseClaim(deliveryId);
    if (failingDevices.size > 1_000) failingDevices.clear();
    failingDevices.set(plan.device.subscriptionId, now.getTime() + FAILED_DEVICE_WAIT_MS);
    return "failed";
  }
}

export type Reporter = (what: string, detail: string | undefined) => void;

let running = false;
let lastPrune = 0;

/**
 * Who gets what right now, without sending anything. `onlyHouseholds` is for
 * tests (the dev database has other households).
 */
export async function planParentAlertRun(now: Date, report: Reporter, onlyHouseholds?: number[]): Promise<{ plans: Array<PlannedAlert & { device: ParentDevice }>; zones: Map<number, string> }> {
  const found = await parentDevices(now);
  const devices = onlyHouseholds ? found.devices.filter(device => onlyHouseholds.includes(device.householdId)) : found.devices;
  if (devices.length === 0) {
    if (!onlyHouseholds) stopWatchingRings();
    return { plans: [], zones: found.zones };
  }
  const householdIds = [...new Set(devices.map(device => device.householdId))];
  const nowMs = now.getTime();
  // Each source on its own: one failing never hides the rest.
  const guard = async <T>(what: string, work: () => Promise<T>, empty: T): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      report(what, (err as { code?: string })?.code ?? (err instanceof Error ? err.name : undefined));
      return empty;
    }
  };
  const anyWants = (kind: keyof ParentAlertPrefs) => devices.some(device => device.prefs[kind] === true);
  const doorbellDone: Promise<ParentAlert[]> = anyWants("doorbell") ? guard("doorbell", () => doorbellAlerts(devices, report), []) : Promise.resolve(stopWatchingRings());
  const [connections, tablet, thermostats, doorbell, asks, ideas, homeChecks, ringBatteries, aiUsage] = await Promise.all([
    anyWants("connections") ? guard("connections", () => connectionAlerts(householdIds, nowMs), []) : [],
    anyWants("tabletHeat") ? guard("tablet", () => tabletAlerts(householdIds, nowMs), []) : [],
    anyWants("thermostats") ? guard("thermostats", () => thermostatAlerts(householdIds, nowMs), []) : [],
    doorbellDone,
    anyWants("kidsAsks") ? guard("kids", () => kidAsks(householdIds, nowMs), { grocery: [], reward: [], money: [] }) : { grocery: [], reward: [], money: [] },
    anyWants("calendarIdeas") ? guard("calendar ideas", () => calendarIdeas(householdIds, nowMs), [] as CalendarIdeaRow[]) : [] as CalendarIdeaRow[],
    anyWants("homeChecks") ? guard("home checks", () => homeCheckAlerts(householdIds, found.zones, now), [] as ParentAlert[]) : [] as ParentAlert[],
    // After the doorbell watch has had its turn, so a device list it just read is used, not read again.
    anyWants("ringBattery") ? doorbellDone.then(() => guard("ring batteries", () => ringBatteryAlerts(devices, report), [] as ParentAlert[])) : [] as ParentAlert[],
    anyWants("aiUsage") ? guard("ai usage", () => aiUsageAlerts(devices, now), [] as ParentAlert[]) : [] as ParentAlert[],
  ]);
  const alerts = [...connections, ...tablet, ...thermostats, ...doorbell, ...homeChecks, ...ringBatteries, ...aiUsage];
  const keys = devices.flatMap(device => alerts.flatMap(alert => [
    `parent:${alert.key}:web:${device.subscriptionId}`,
    ...(alert.follows ? [`parent:${alert.follows}:web:${device.subscriptionId}`] : []),
  ]));
  const [sent, lastKids] = await Promise.all([
    sentKeys([...new Set(keys)]),
    asks.grocery.length + asks.reward.length + asks.money.length + ideas.length > 0 ? lastKidsPushes(householdIds) : Promise.resolve(new Map()),
  ]);
  const plans = planParentAlerts({ alerts, kidAsks: asks, calendarIdeas: ideas, zones: found.zones, devices, sent, lastKidsPush: lastKids, now: nowMs }) as Array<PlannedAlert & { device: ParentDevice }>;
  return { plans, zones: found.zones };
}

/** One pass. Never throws: failures are reported by kind and name only. */
export async function runParentAlerts(log: { info: (data: object, message: string) => void; warn: (data: object, message: string) => void }, now = new Date()): Promise<void> {
  if (running) return;
  running = true;
  const report: Reporter = (what, detail) => log.warn({ what, reason: detail ?? "unknown" }, "Parent alerts: a source failed");
  try {
    const nowMs = now.getTime();
    const { plans, zones } = await planParentAlertRun(now, report);
    if (plans.length > 0) {
      const outcomes = await Promise.all(plans.map(async plan => ({
        kind: plan.alert.deliveryKind,
        outcome: await send(plan, now, zones.get(plan.device.householdId) ?? "UTC").catch((): Outcome => "failed"),
      })));
      const counts: Record<string, number> = {};
      // A device held back after a failure isn't news every minute.
      for (const { kind, outcome } of outcomes) if (outcome !== "waiting") counts[`${kind}:${outcome}`] = (counts[`${kind}:${outcome}`] ?? 0) + 1;
      if (Object.keys(counts).length > 0) log.info({ counts }, "Parent alerts");
    }
    // Doorbell and kids' pushes are only looked up for a day or two: keep a month.
    if (nowMs - lastPrune > 24 * 60 * 60_000) {
      lastPrune = nowMs;
      await db.delete(notificationDeliveryTable).where(and(
        inArray(notificationDeliveryTable.kind, ["parent.doorbell", ...GROUPED_DELIVERY_KINDS]),
        sql`${notificationDeliveryTable.createdAt} < ${new Date(nowMs - 30 * 24 * 60 * 60_000)}`,
      ));
    }
  } catch (err) {
    report("run", (err as { code?: string })?.code ?? (err instanceof Error ? err.name : undefined));
  } finally {
    running = false;
  }
}

export const PARENT_ALERTS_EVERY_MS = 60_000;

export function startParentAlerts(log: Parameters<typeof runParentAlerts>[0]): void {
  // Keeping the battery rows in line after Home's own Ring reads: a short reason only, never a name.
  onRingBatteryError((what, reason) => log.warn({ what: `ring batteries ${what}`, reason: reason ?? "unknown" }, "Parent alerts: a source failed"));
  keepRingBatteriesInLine();
  const run = () => void runParentAlerts(log);
  const first = setTimeout(run, 45_000);
  first.unref();
  const timer = setInterval(run, PARENT_ALERTS_EVERY_MS);
  timer.unref();
}

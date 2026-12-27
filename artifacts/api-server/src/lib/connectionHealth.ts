/**
 * Connections health: which of the household's linked services need a parent.
 *
 * Every check reads what HomeHub already stored (a `needs_reconnect` flag,
 * granted scopes, a relay's last check-in, or what the server remembers about
 * a recent failed sign-in or calendar fetch). Nothing here calls a provider.
 *
 * Adding a connection is one entry in CONNECTION_CHECKS.
 *
 * Shown to parents and admins in the signed-in app (routes/connections.ts):
 * a banner on every page, a count on Settings, and one Home → Activity item
 * per break. The wall screen only learns a yes/no per feature it already
 * shows (`screenNeedsParent`), never which service or why.
 */
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  db,
  ecobeeConnectionsTable,
  espnAccountsTable,
  hatchConnectionsTable,
  honeywellConnectionsTable,
  householdActivityTable,
  simplisafeConnectionsTable,
  sonosConnectionsTable,
  rentalCalendarsTable,
  ringConnectionsTable,
  roborockConnectionsTable,
  printerConnectionsTable,
  sonosRelaysTable,
  spotifyConnectionsTable,
} from "@workspace/db";
import { missingScopes } from "./spotifyClient";
import { isMissingTable } from "./dbErrors";
import { hatchSignInRejected } from "./hatchClient";
import { calendarFailingSince } from "./kioskFeeds";
import { getKioskFeedConfig } from "./kioskFeedSettings";

/** Wall-screen features a broken connection can affect. */
export type ScreenFeature = "music" | "alarms" | "calendar" | "fantasy" | "thermostats" | "security";

/**
 * reconnect: the service stopped accepting HomeHub's sign-in.
 * update: still works, but a newer feature needs a fresh sign-in.
 * offline: a device of ours hasn't checked in.
 * failing: every recent try to read it failed.
 */
export type ConnectionProblemKind = "reconnect" | "update" | "offline" | "failing";

export interface ConnectionProblem {
  id: string;
  label: string;
  problem: ConnectionProblemKind;
  /** One plain sentence for the banner. */
  message: string;
  /** Where in Settings it's fixed: "<group>#<section>" (`/settings/<group>#<section>`, home-hub-web settingsRegistry.tsx). */
  settingsSection: string;
  /** The wall-screen feature this stops working, if any. */
  screenFeature: ScreenFeature | null;
}

/** Something to read the database with: `db`, or a transaction in tests. */
export type Reader = Pick<typeof db, "select">;

interface CheckResult { problem: ConnectionProblemKind; message?: string; affectsScreen?: boolean }

export interface ConnectionCheck {
  id: string;
  label: string;
  settingsSection: string;
  screenFeature: ScreenFeature | null;
  /** null = fine or not connected. Reads stored state only (through `ex`, so tests can use a transaction). */
  check(householdId: number, now: number, ex: Reader): Promise<CheckResult | null>;
}

/** The wall screen app's relay counts as missing after this long without a check-in. */
export const RELAY_SILENT_MS = 6 * 60 * 60_000;
/** A calendar link counts as broken once every read for this long has failed. */
export const CALENDAR_FAILING_MS = 6 * 60 * 60_000;

/** How many of these calendar links have failed every read for CALENDAR_FAILING_MS. Memory only. */
export function failingCalendarCount(urls: string[], now = Date.now()): number {
  return urls.filter(url => {
    const since = calendarFailingSince(url);
    return since !== null && now - since >= CALENDAR_FAILING_MS;
  }).length;
}

async function needsReconnect(
  table: typeof spotifyConnectionsTable | typeof sonosConnectionsTable | typeof ecobeeConnectionsTable
    | typeof honeywellConnectionsTable | typeof simplisafeConnectionsTable | typeof espnAccountsTable
    | typeof ringConnectionsTable,
  householdId: number,
  ex: Reader,
): Promise<CheckResult | null> {
  const [row] = await ex.select({ needsReconnect: table.needsReconnect }).from(table)
    .where(eq(table.householdId, householdId)).limit(1);
  return row?.needsReconnect ? { problem: "reconnect" } : null;
}

export const CONNECTION_CHECKS: ConnectionCheck[] = [
  {
    id: "spotify", label: "Spotify", settingsSection: "music#spotify", screenFeature: "music",
    async check(householdId, _now, ex) {
      const [row] = await ex.select({ needsReconnect: spotifyConnectionsTable.needsReconnect, scopes: spotifyConnectionsTable.scopes })
        .from(spotifyConnectionsTable).where(eq(spotifyConnectionsTable.householdId, householdId)).limit(1);
      if (!row) return null;
      if (row.needsReconnect) return { problem: "reconnect" };
      // The wall screen still works without the player's scopes.
      if (missingScopes(row.scopes).length > 0) {
        return { problem: "update", message: "Spotify needs a fresh sign-in for Play on this computer", affectsScreen: false };
      }
      return null;
    },
  },
  {
    id: "sonos", label: "Sonos", settingsSection: "music#sonos", screenFeature: "music",
    check: (householdId, _now, ex) => needsReconnect(sonosConnectionsTable, householdId, ex),
  },
  {
    id: "sonos-relay", label: "Wall screen app", settingsSection: "music#sonos", screenFeature: null,
    async check(householdId, now, ex) {
      const relays = await ex.select({ lastSeenAt: sonosRelaysTable.lastSeenAt, pairedAt: sonosRelaysTable.pairedAt })
        .from(sonosRelaysTable)
        .where(and(eq(sonosRelaysTable.householdId, householdId), isNotNull(sonosRelaysTable.tokenHash), isNull(sonosRelaysTable.revokedAt)));
      if (relays.length === 0) return null;
      const newest = Math.max(...relays.map(relay => (relay.lastSeenAt ?? relay.pairedAt)?.getTime() ?? 0));
      if (now - newest < RELAY_SILENT_MS) return null;
      return { problem: "offline", message: "The wall screen app hasn't checked in for hours, so music can't start on Sonos rooms from it" };
    },
  },
  {
    id: "ecobee", label: "ecobee", settingsSection: "connections#thermostats", screenFeature: "thermostats",
    check: (householdId, _now, ex) => needsReconnect(ecobeeConnectionsTable, householdId, ex),
  },
  {
    id: "honeywell", label: "Honeywell", settingsSection: "connections#thermostats", screenFeature: "thermostats",
    check: (householdId, _now, ex) => needsReconnect(honeywellConnectionsTable, householdId, ex),
  },
  {
    id: "simplisafe", label: "SimpliSafe", settingsSection: "connections#security", screenFeature: "security",
    check: (householdId, _now, ex) => needsReconnect(simplisafeConnectionsTable, householdId, ex),
  },
  {
    // Not on the wall screen (yet), so it breaks nothing there.
    id: "ring", label: "Ring", settingsSection: "connections#ring", screenFeature: null,
    check: (householdId, _now, ex) => needsReconnect(ringConnectionsTable, householdId, ex),
  },
  {
    // Homie can run it from the wall screen, but nothing there shows it.
    id: "roborock", label: "Roborock", settingsSection: "connections#roborock", screenFeature: null,
    async check(householdId, _now, ex) {
      try {
        const [row] = await ex.select({ needsReconnect: roborockConnectionsTable.needsReconnect }).from(roborockConnectionsTable)
          .where(eq(roborockConnectionsTable.householdId, householdId)).limit(1);
        return row?.needsReconnect ? { problem: "reconnect" } : null;
      } catch (err) {
        // Before migration 0139: nothing connected, nothing to report.
        if (isMissingTable(err)) return null;
        throw err;
      }
    },
  },
  {
    // Only a refused access code: a printer that's off is ordinary.
    id: "printer", label: "3D printer", settingsSection: "connections#printer", screenFeature: null,
    async check(householdId, _now, ex) {
      try {
        const [row] = await ex.select({ codeRefused: printerConnectionsTable.codeRefused }).from(printerConnectionsTable)
          .where(eq(printerConnectionsTable.householdId, householdId)).limit(1);
        return row?.codeRefused ? { problem: "reconnect", message: "The 3D printer didn't accept its access code. Enter the new one" } : null;
      } catch (err) {
        // Before migration 0158: nothing connected, nothing to report.
        if (isMissingTable(err)) return null;
        throw err;
      }
    },
  },
  {
    id: "hatch", label: "Hatch", settingsSection: "connections#hatch", screenFeature: "alarms",
    async check(householdId, _now, ex) {
      const [row] = await ex.select({ householdId: hatchConnectionsTable.householdId }).from(hatchConnectionsTable)
        .where(eq(hatchConnectionsTable.householdId, householdId)).limit(1);
      // Same key lib/hatchCredentials.ts gives a login saved in the app.
      if (!row || !hatchSignInRejected(`household:${householdId}`)) return null;
      return { problem: "reconnect", message: "Hatch didn't accept the saved sign-in. Sign in again" };
    },
  },
  {
    id: "calendars", label: "Calendars", settingsSection: "calendar#calendars", screenFeature: "calendar",
    async check(householdId, now) {
      const { calendars, calendarsFromEnv } = await getKioskFeedConfig(householdId);
      if (calendarsFromEnv) return null;
      const failing = failingCalendarCount(calendars.map(calendar => calendar.url), now);
      if (failing === 0) return null;
      return {
        problem: "failing",
        message: failing === 1 ? "A calendar link keeps failing to load" : `${failing} calendar links keep failing to load`,
      };
    },
  },
  {
    // Signed-in app only: a rental calendar never reaches the wall screen.
    id: "rental-calendars", label: "Rental calendars", settingsSection: "connections#rental-calendars", screenFeature: null,
    async check(householdId, now, ex) {
      const rows = await ex.select({ failingSince: rentalCalendarsTable.failingSince }).from(rentalCalendarsTable)
        .where(eq(rentalCalendarsTable.householdId, householdId))
        .catch((err): Array<{ failingSince: Date | null }> => {
          // Before migration 0097 the table doesn't exist: nothing to report.
          if ((err as { code?: string })?.code === "42P01") return [];
          throw err;
        });
      const failing = rows.filter(row => row.failingSince && now - row.failingSince.getTime() >= CALENDAR_FAILING_MS).length;
      if (failing === 0) return null;
      return {
        problem: "failing",
        message: failing === 1 ? "A rental calendar link keeps failing to load" : `${failing} rental calendar links keep failing to load`,
      };
    },
  },
  {
    id: "espn", label: "ESPN fantasy", settingsSection: "kids#fantasy", screenFeature: "fantasy",
    check: (householdId, _now, ex) => needsReconnect(espnAccountsTable, householdId, ex),
  },
];

let reportError: (id: string, name: string | undefined) => void = () => {};
/** routes/connections.ts connects the app's logger (error names only). */
export function onConnectionCheckError(report: (id: string, name: string | undefined) => void) {
  reportError = report;
}

/** Every connection that needs a parent right now. One failing check never hides the rest. */
export async function connectionProblems(
  householdId: number,
  { now = Date.now(), checks = CONNECTION_CHECKS, ex = db }: { now?: number; checks?: ConnectionCheck[]; ex?: Reader } = {},
): Promise<ConnectionProblem[]> {
  const results = await Promise.all(checks.map(async entry => {
    try {
      const result = await entry.check(householdId, now, ex);
      if (!result) return null;
      return {
        id: entry.id,
        label: entry.label,
        problem: result.problem,
        message: result.message ?? defaultMessage(entry.label, result.problem),
        settingsSection: entry.settingsSection,
        screenFeature: result.affectsScreen === false ? null : entry.screenFeature,
      } satisfies ConnectionProblem;
    } catch (err) {
      reportError(entry.id, (err as Error)?.name);
      return null;
    }
  }));
  return results.filter((problem): problem is ConnectionProblem => problem !== null);
}

function defaultMessage(label: string, problem: ConnectionProblemKind): string {
  switch (problem) {
    case "reconnect": return `${label} needs you to sign in again`;
    case "update": return `${label} needs a fresh sign-in`;
    case "offline": return `${label} hasn't checked in for a while`;
    case "failing": return `${label} keeps failing to load`;
  }
}

/**
 * For the wall screen: whether one feature it shows needs a parent. Runs only
 * that feature's checks. A yes/no; never which service or why.
 */
export async function featureNeedsParent(householdId: number, feature: ScreenFeature, ex: Reader = db): Promise<boolean> {
  const problems = await connectionProblems(householdId, { checks: CONNECTION_CHECKS.filter(entry => entry.screenFeature === feature), ex });
  return screenNeedsParent(problems, feature);
}

/** For the wall screen: true where a feature it shows needs a parent. No names, no reasons. */
export function screenNeedsParent(problems: ConnectionProblem[], feature: ScreenFeature): boolean {
  return problems.some(problem => problem.screenFeature === feature);
}

/** `section` is "<group>#<section>" from home-hub-web's components/settings/settingsRegistry.tsx. */
export function settingsHref(section: string): string {
  const [group, id] = section.split("#");
  return `/settings/${encodeURIComponent(group)}${id ? `#${encodeURIComponent(id)}` : ""}`;
}

/**
 * The same place, for links kept in the database: household_activity's link
 * check (migration 0080) allows no "#", so these use `/settings?section=<id>`,
 * which the Settings page sends on to the section's address.
 */
export function settingsStoredHref(section: string): string {
  const [group, id] = section.split("#");
  return `/settings?section=${encodeURIComponent(id || group)}`;
}

/**
 * Home → Activity: one "Spotify needs you to sign in again" per break. A
 * break with no row gets one; a row whose connection is fine again is
 * deleted, so the next break is new again. Serialized per household so two
 * open tabs can't both add one. Never throws.
 */
export async function syncConnectionActivity(
  householdId: number,
  problems: ConnectionProblem[],
  ex: Pick<typeof db, "transaction"> = db,
): Promise<void> {
  try {
    // Given a transaction (tests), this runs in a savepoint inside it.
    await ex.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-connection-activity'), ${householdId})`);
      const existing = await tx.select({ id: householdActivityTable.id, groupKey: householdActivityTable.groupKey })
        .from(householdActivityTable)
        .where(and(eq(householdActivityTable.householdId, householdId), eq(householdActivityTable.kind, "connection.broken")));
      // The kind is in the key, so "update" turning into "reconnect" is a new item.
      const want = new Map(problems.map(problem => [`conn:${problem.id}:${problem.problem}`, problem]));
      const stale = existing.filter(row => !row.groupKey || !want.has(row.groupKey)).map(row => row.id);
      if (stale.length) await tx.delete(householdActivityTable).where(inArray(householdActivityTable.id, stale));
      const have = new Set(existing.map(row => row.groupKey));
      const fresh = [...want].filter(([key]) => !have.has(key));
      if (fresh.length) {
        await tx.insert(householdActivityTable).values(fresh.map(([key, problem]) => ({
          householdId,
          kind: "connection.broken",
          actorMemberId: null,
          actorLabel: problem.label.slice(0, 40),
          detail: problem.problem,
          link: settingsStoredHref(problem.settingsSection),
          audience: "adults",
          groupKey: key,
        })));
      }
    });
  } catch (err) {
    reportError("activity", (err as Error)?.name);
  }
}

/**
 * What Home → Activity shows (routes/activity.ts). Pure, so it can be tested
 * without a database.
 *
 * Home lists only what this account hasn't read yet, plus anything that
 * still needs a parent (a waiting request, a hot tablet, a thermostat alert,
 * a broken connection, a low Ring camera battery) until it's dealt with, read
 * or not. Everything else
 * is archived: it's still in the full history (GET /api/activity/history).
 *
 * "Read" is the account's read-up-to time (household_activity_reads), so
 * Emily reading something never archives it for AJ. While someone is
 * looking at Home, the screen passes back the read time it started the
 * visit with (`keepFrom`), so the items it showed don't vanish as they're
 * seen; they're archived on the next visit, or at once after "Mark all read".
 * One item can also be marked read on its own (migration 0113), per account.
 */

/** Kinds that can still need someone after they've been read. */
export const ACTIONABLE_KINDS = [
  "request.grocery", "request.reward",
  // A kid's ask to move Invest money to Spend (lib/walletBuckets.ts).
  "money.ask",
  "thermostat.low", "thermostat.high", "thermostat.offline",
  "tablet.hot",
  "connection.broken",
  // A Ring camera's battery is low (lib/ringBatteryWatch.ts).
  "ring.battery-low",
  // A kids' maintenance job waiting for a parent's approval (lib/maintenanceKidJobs.ts).
  "maintenance.kid_job",
] as const;
const ACTIONABLE = new Set<string>(ACTIONABLE_KINDS);
export const isActionableKind = (kind: string) => ACTIONABLE.has(kind);

export interface FeedRow {
  kind: string;
  actorMemberId: number | null;
  target: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What is still waiting in the household right now (read from its own tables, never a provider). */
export interface OpenThings {
  /** Active thermostat alerts, labelled the way their activity rows are ("Cabin · Living room"). */
  thermostatAlerts: { kind: string; label: string }[];
  /** The wall tablet's heat alert, if it's still raised. */
  tabletAlertStartedAt: Date | null;
  /** Kids' asks still waiting for a parent. */
  /** memberId null: an ask said at the wall screen without a name. */
  groceryAsks: { memberId: number | null; createdAt: Date }[];
  rewardAsks: { memberId: number; createdAt: Date }[];
  /** Asks to move Invest money to Spend (empty before migration 0131). */
  moneyAsks?: { memberId: number; createdAt: Date }[];
  /** Kids' maintenance jobs waiting for a parent: who did each, and when (empty before migration 0147). */
  kidJobs?: { memberId: number; createdAt: Date }[];
}

export const NOTHING_OPEN: OpenThings = { thermostatAlerts: [], tabletAlertStartedAt: null, groceryAsks: [], rewardAsks: [] };

/** The same label lib/thermostatAlerts.ts writes as an activity row's target. */
export const thermostatLabel = (place: string, name: string) => `${place} · ${name}`.slice(0, 60).replace(/\s+/g, " ").trim();

// An activity row is written just after its request, and a grouped row
// (several asks in 30 minutes) spans createdAt to updatedAt.
const ASK_SLACK_MS = 2 * 60_000;

function askWaiting(row: FeedRow, asks: OpenThings["groceryAsks"]): boolean {
  if (row.actorMemberId === null) return false;
  const from = row.createdAt.getTime() - ASK_SLACK_MS;
  const to = row.updatedAt.getTime() + ASK_SLACK_MS;
  return asks.some(ask => ask.memberId === row.actorMemberId && ask.createdAt.getTime() >= from && ask.createdAt.getTime() <= to);
}

/** True while the thing this row is about still needs someone. */
export function stillNeedsAction(row: FeedRow, open: OpenThings): boolean {
  switch (row.kind) {
    // The row only exists while the connection is broken (lib/connectionHealth.ts).
    case "connection.broken": return true;
    // Likewise: the row is deleted once the camera reads 40% or more (lib/ringBatteryWatch.ts).
    case "ring.battery-low": return true;
    case "tablet.hot":
      // Only the row for the alert that's up now, not an older one that cleared.
      return open.tabletAlertStartedAt !== null && row.updatedAt.getTime() >= open.tabletAlertStartedAt.getTime() - 60_000;
    case "thermostat.low":
    case "thermostat.high":
    case "thermostat.offline": {
      const kind = row.kind.slice("thermostat.".length);
      return open.thermostatAlerts.some(alert => alert.kind === kind && alert.label === row.target);
    }
    case "request.grocery": return askWaiting(row, open.groceryAsks);
    case "request.reward": return askWaiting(row, open.rewardAsks);
    case "money.ask": return askWaiting(row, open.moneyAsks ?? []);
    case "maintenance.kid_job": return askWaiting(row, open.kidJobs ?? []);
    default: return false;
  }
}

/**
 * Where "new" starts for this visit: the account's read time, or the read
 * time the screen started the visit with if that's earlier. `null` means
 * never read (everything is new).
 */
export function visitCutoff(readAt: Date | null, keepFrom: Date | null): Date | null {
  if (keepFrom === null) return readAt;
  if (readAt === null) return keepFrom;
  return keepFrom < readAt ? keepFrom : readAt;
}

/**
 * Not read yet, and not something this account did itself. `itemReadAt` is
 * when this account marked this one item read (household_activity_item_reads);
 * a grouped item that has grown since is new again.
 */
export function isNew(row: FeedRow, cutoff: Date | null, myMemberId: number | null, itemReadAt: Date | null = null): boolean {
  if (myMemberId !== null && row.actorMemberId === myMemberId) return false;
  if (itemReadAt !== null && row.updatedAt <= itemReadAt) return false;
  return cutoff === null || row.updatedAt > cutoff;
}

/**
 * On Home: new to this account, or still waiting on someone. Something that
 * still needs action stays even after its own "Done" (the screen doesn't
 * offer one there): it leaves when it's dealt with.
 */
export function onHome(row: FeedRow, cutoff: Date | null, myMemberId: number | null, open: OpenThings, itemReadAt: Date | null = null): boolean {
  return isNew(row, cutoff, myMemberId, itemReadAt) || stillNeedsAction(row, open);
}

/** "2026-12-14T10:00:00.000Z_42": newest-first paging over (updated_at, id). */
export function encodeCursor(at: Date, id: number): string {
  return `${at.toISOString()}_${id}`;
}

export function decodeCursor(value: unknown): { at: Date; id: number } | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_(\d{1,10})$/.exec(value);
  if (!match) return null;
  const at = new Date(match[1]);
  const id = Number(match[2]);
  if (!Number.isFinite(at.getTime()) || !Number.isSafeInteger(id)) return null;
  return { at, id };
}

/** A time the browser sent back: a valid ISO time, else null. */
export function parseTime(value: unknown): Date | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? at : null;
}

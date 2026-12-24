/**
 * Home → Activity (lib/householdActivity.ts). Signed-in only: mounted after
 * requireApprovedHousehold, and nothing under /api/kiosk reads the feed.
 * Parents see everything; other family accounts (kids, teens, unlinked
 * grown-ups) see only items for everyone; cleaners see nothing.
 *
 * Home shows only what this account hasn't read, "Needs a look" items
 * too; once read, everything is in the Archive (/activity/history), marked
 * while it's still happening. What's still happening comes back as new on
 * its interval (lib/activityFeed.ts, lib/comeBackRules.ts). Each item
 * carries the tag of its push, so the screen can close that push on this
 * phone once it's read there.
 */
import { Router, type Response } from "express";
import { and, desc, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  db, familyMembersTable, groceryRequestsTable, homeItemReturnsTable, householdActivityItemReadsTable, householdActivityReadsTable,
  householdActivityTable, kioskTabletBatteryTable, rewardRequestsTable, thermostatAlertsTable, userProfilesTable, walletInvestRequestsTable,
} from "@workspace/db";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import { KEEP_DAYS, LASTING_KINDS, activityText, onActivityError, pruneActivity } from "../lib/householdActivity";
import {
  ACTIONABLE_KINDS, NOTHING_OPEN, decodeCursor, encodeCursor, isActionableKind, isUnread, noticedAt, onHome, parseTime, stillNeedsAction,
  thermostatAlertFor, thermostatLabel, visitCutoff, type OpenThings,
} from "../lib/activityFeed";
import { comeBackZone, comesBackDaily, dailyComeBack, tabletItemKey, thermostatItemKey } from "../lib/comeBackRules";
import { localDay } from "../lib/parentClock";
import { activityPushTag, prefsOrDefaults, validTimezone, type ParentAlertPrefs } from "../lib/parentAlertRules";
import { readParentAlertPrefs } from "../lib/parentAlerts";
import { householdZones } from "../lib/householdClock";
import { isMissingTable, nullIfMissingTable } from "../lib/dbErrors";
import { pendingKidJobs } from "../lib/maintenanceKidJobs";
import { logger } from "../lib/logger";
import { groceryAskerSources } from "../lib/voiceAskerMarks";

onActivityError((what, name) => logger.warn({ err: { name } }, what));

const router = Router();
/** Rows read to build Home: the newest of the 30 days, before filtering. */
const SCAN_LIMIT = 200;
/** At most this many on Home. */
const HOME_LIMIT = 40;
const PAGE_SIZE = 25;

/** "Holden Pettersen" → "Holden": short enough for a phone row. */
const firstName = (name: string | null) => name?.trim().split(/\s+/)[0] || null;

const actor = alias(familyMembersTable, "activity_actor");
const subject = alias(familyMembersTable, "activity_subject");
// Ordered and paged at millisecond precision, the precision the cursor carries.
const updatedMs = sql`date_trunc('milliseconds', ${householdActivityTable.updatedAt})`;

type Scope = ReturnType<typeof getApprovedHouseholdScope>;

function familyOnly(res: Response): Scope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.status(403).json({ error: "Activity is for family accounts" });
    return null;
  }
  return scope;
}

/** The rows this account may see: this household, the last 30 days (a break or a low camera battery however old), adults-only for parents. */
function visibleRows(scope: Scope, extra?: SQL) {
  const since = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000);
  return db.select({
    item: householdActivityTable,
    actorName: actor.name,
    actorColor: actor.color,
    subjectName: subject.name,
  }).from(householdActivityTable)
    .leftJoin(actor, and(eq(actor.id, householdActivityTable.actorMemberId), eq(actor.householdId, scope.householdId)))
    .leftJoin(subject, and(eq(subject.id, householdActivityTable.subjectMemberId), eq(subject.householdId, scope.householdId)))
    .where(and(
      eq(householdActivityTable.householdId, scope.householdId),
      // A connection that's still broken (lib/connectionHealth.ts) or a camera still low on battery
      // (lib/ringBatteryWatch.ts) stays listed, however old.
      or(gt(householdActivityTable.updatedAt, since), inArray(householdActivityTable.kind, [...LASTING_KINDS])),
      isApprovedLinkedAdultScope(scope) ? undefined : eq(householdActivityTable.audience, "everyone"),
      extra,
    ))
    .orderBy(desc(updatedMs), desc(householdActivityTable.id));
}
type Row = Awaited<ReturnType<typeof visibleRows>>[number];

async function readState(scope: Scope) {
  const [[read], [me]] = await Promise.all([
    db.select({ readAt: householdActivityReadsTable.readAt }).from(householdActivityReadsTable).where(and(
      eq(householdActivityReadsTable.householdId, scope.householdId),
      eq(householdActivityReadsTable.clerkId, scope.clerkId),
    )).limit(1),
    db.select({ memberId: userProfilesTable.linkedFamilyMemberId }).from(userProfilesTable)
      .where(eq(userProfilesTable.clerkId, scope.clerkId)).limit(1),
  ]);
  return { readAt: read?.readAt ?? null, myMemberId: me?.memberId ?? null };
}

/** When this account marked each of these items read on its own. null before migration 0113. */
async function itemReads(scope: Scope, ids: number[]): Promise<Map<number, Date> | null> {
  if (ids.length === 0) {
    // Still tell the screen whether the feature exists.
    const probe = await nullIfMissingTable(db.select({ id: householdActivityItemReadsTable.activityId }).from(householdActivityItemReadsTable).limit(0));
    return probe === null ? null : new Map();
  }
  const rows = await nullIfMissingTable(db.select({ id: householdActivityItemReadsTable.activityId, readAt: householdActivityItemReadsTable.readAt })
    .from(householdActivityItemReadsTable)
    .where(and(
      eq(householdActivityItemReadsTable.householdId, scope.householdId),
      eq(householdActivityItemReadsTable.clerkId, scope.clerkId),
      inArray(householdActivityItemReadsTable.activityId, ids),
    )));
  return rows === null ? null : new Map(rows.map(row => [row.id, row.readAt]));
}

/** What's still waiting, from HomeHub's own tables (never a provider). Each is empty before its migration. */
async function openThings(householdId: number): Promise<OpenThings> {
  const [alerts, tablet, groceryAsks, rewardAsks, moneyAsks, kidJobs] = await Promise.all([
    nullIfMissingTable(db.select({ id: thermostatAlertsTable.id, kind: thermostatAlertsTable.kind, place: thermostatAlertsTable.place, name: thermostatAlertsTable.name })
      .from(thermostatAlertsTable)
      .where(and(eq(thermostatAlertsTable.householdId, householdId), isNull(thermostatAlertsTable.clearedAt)))),
    nullIfMissingTable(db.select({ startedAt: kioskTabletBatteryTable.alertStartedAt }).from(kioskTabletBatteryTable)
      .where(eq(kioskTabletBatteryTable.householdId, householdId)).limit(1)),
    nullIfMissingTable(db.select({ id: groceryRequestsTable.id, memberId: groceryRequestsTable.memberId, createdAt: groceryRequestsTable.createdAt })
      .from(groceryRequestsTable)
      .where(and(eq(groceryRequestsTable.householdId, householdId), eq(groceryRequestsTable.status, "pending")))),
    nullIfMissingTable(db.select({ memberId: rewardRequestsTable.memberId, createdAt: rewardRequestsTable.createdAt })
      .from(rewardRequestsTable)
      .where(and(eq(rewardRequestsTable.householdId, householdId), eq(rewardRequestsTable.status, "pending")))),
    nullIfMissingTable(db.select({ memberId: walletInvestRequestsTable.memberId, createdAt: walletInvestRequestsTable.createdAt })
      .from(walletInvestRequestsTable)
      .where(and(eq(walletInvestRequestsTable.householdId, householdId), eq(walletInvestRequestsTable.status, "pending")))),
    pendingKidJobs(db, householdId),
  ]);
  // Asks filed from the wall screen without a name and then moved to a kid by "Who's asking?" (empty before 0135).
  const moved = await groceryAskerSources(householdId, (groceryAsks ?? []).filter(ask => ask.memberId !== null).map(ask => ask.id));
  return {
    thermostatAlerts: (alerts ?? []).map(alert => ({ id: alert.id, kind: alert.kind, label: thermostatLabel(alert.place, alert.name) })),
    tabletAlertStartedAt: tablet?.[0]?.startedAt ?? null,
    groceryAsks: (groceryAsks ?? []).map(ask => ({ memberId: ask.memberId, createdAt: ask.createdAt, ...(moved.get(ask.id) === "answer" ? { fromWallScreen: true } : {}) })),
    rewardAsks: rewardAsks ?? [],
    moneyAsks: moneyAsks ?? [],
    kidJobs,
  };
}

/**
 * When each still-happening row last came back to this account
 * (lib/comeBackRules.ts): a thermostat alert or the hot tablet from
 * home_item_returns (nothing before 0153), a waiting thing from today's or
 * yesterday's 9 AM on their clock.
 */
async function comeBacks(scope: Scope, myMemberId: number | null, rows: Row[], open: OpenThings, browserZone: string | null): Promise<{ backs: Map<number, Date>; pinned: Set<number> }> {
  const map = new Map<number, Date>();
  const pinned = new Set<number>();
  const needing = rows.filter(row => isActionableKind(row.item.kind) && stillNeedsAction(row.item, open));
  if (needing.length === 0) return { backs: map, pinned };
  const [returns, prefs, zones] = await Promise.all([
    nullIfMissingTable(db.select({ key: homeItemReturnsTable.itemKey, at: homeItemReturnsTable.cameBackAt }).from(homeItemReturnsTable).where(and(
      eq(homeItemReturnsTable.householdId, scope.householdId),
      eq(homeItemReturnsTable.clerkId, scope.clerkId),
    ))),
    myMemberId === null ? Promise.resolve<ParentAlertPrefs>(prefsOrDefaults(null)) : readParentAlertPrefs(scope.householdId, myMemberId).then(found => found.prefs),
    householdZones([scope.householdId]),
  ]);
  const timed = new Map((returns ?? []).map(row => [row.key, row.at]));
  // Before 0153 nothing comes back on a timer, so a thermostat alert or the hot tablet still going
  // stays on Home however it was read, as before (else read once, it would stay quiet for good).
  if (returns === null) {
    for (const { item } of needing) if (item.kind === "tablet.hot" || thermostatAlertFor(item, open)) pinned.add(item.id);
  }
  const zone = comeBackZone(prefs, zones.get(scope.householdId), browserZone);
  const now = Date.now();
  for (const { item } of needing) {
    let back: Date | null = null;
    const alert = thermostatAlertFor(item, open);
    if (alert?.id !== undefined) back = timed.get(thermostatItemKey(alert.id)) ?? null;
    else if (item.kind === "tablet.hot" && open.tabletAlertStartedAt) back = timed.get(tabletItemKey(open.tabletAlertStartedAt.getTime())) ?? null;
    else if (comesBackDaily(item.kind) && zone) {
      const daily = dailyComeBack(localDay(item.updatedAt, zone), now, prefs, zone);
      back = daily ? new Date(daily.at) : null;
    }
    if (back) map.set(item.id, back);
  }
  return { backs: map, pinned };
}

const browserZone = (value: unknown) => (typeof value === "string" && validTimezone(value) ? value : null);

function shape(row: Row, myMemberId: number | null, unread: boolean, needsAction: boolean, open: OpenThings = NOTHING_OPEN, cameBackAt: Date | null = null) {
  const { item, actorName, actorColor, subjectName } = row;
  return {
    id: String(item.id),
    kind: item.kind,
    actorName: firstName(actorName) ?? item.actorLabel ?? "Someone",
    actorColor: actorColor ?? null,
    // Something you did yourself is never "new" to you.
    mine: myMemberId !== null && item.actorMemberId === myMemberId,
    text: activityText({ kind: item.kind, count: item.count, target: item.target, detail: item.detail, subjectName: firstName(subjectName) }),
    link: item.link,
    at: item.updatedAt.toISOString(),
    /** When it was last put in front of this account (it came back), for "read up to". */
    noticedAt: noticedAt(item, cameBackAt).toISOString(),
    /** It came back after being read: it's still happening. */
    cameBack: cameBackAt !== null && cameBackAt > item.updatedAt,
    unread,
    needsAction,
    /**
     * The tag(s) its push wore, space-separated, so the screen can close that push once it's read
     * here. Only while it's still happening: an old, finished row shares a tag (the tablet's, kids'
     * asks) with a push that may be about something current.
     */
    pushTag: needsAction ? activityPushTag(item, thermostatAlertFor(item, open)?.id ?? null) : null,
  };
}

/**
 * Home: what this account hasn't read, what still needs someone first.
 * `keepFrom` is the read time the screen started this visit with (the
 * response's `readAt`), so what it showed stays until the next visit.
 * `timezone` is the browser's, for a parent who never saved one.
 */
router.get("/activity", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    void pruneActivity(scope.householdId);
    const [newest, lasting, { readAt, myMemberId }] = await Promise.all([
      visibleRows(scope).limit(SCAN_LIMIT),
      // What's kept until it's dealt with is on Home however many newer items there are.
      visibleRows(scope, inArray(householdActivityTable.kind, [...LASTING_KINDS])).limit(SCAN_LIMIT),
      readState(scope),
    ]);
    // Both newest first; any lasting row not among the newest is older than all of them.
    const scanned = new Set(newest.map(row => row.item.id));
    const rows = [...newest, ...lasting.filter(row => !scanned.has(row.item.id))];
    const [open, reads] = await Promise.all([
      rows.some(row => isActionableKind(row.item.kind)) ? openThings(scope.householdId) : NOTHING_OPEN,
      itemReads(scope, rows.map(row => row.item.id)),
    ]);
    const { backs, pinned } = await comeBacks(scope, myMemberId, rows, open, browserZone(req.query.timezone));
    const readOf = (id: number) => reads?.get(id) ?? null;
    const backOf = (id: number) => backs.get(id) ?? null;
    const cutoff = visitCutoff(readAt, parseTime(req.query.keepFrom));
    const home = rows.filter(row => pinned.has(row.item.id) || onHome(row.item, cutoff, myMemberId, open, readOf(row.item.id), backOf(row.item.id)))
      // Newest first by when it was last put in front of this account, so what came back is at the top.
      .sort((a, b) => noticedAt(b.item, backOf(b.item.id)).getTime() - noticedAt(a.item, backOf(a.item.id)).getTime());
    // What still needs a parent goes before the cut, so a long unread list can't push it off Home.
    const needing = home.filter(row => stillNeedsAction(row.item, open));
    const items = [...needing, ...home.filter(row => !stillNeedsAction(row.item, open))].slice(0, HOME_LIMIT).map(row =>
      shape(row, myMemberId, true, stillNeedsAction(row.item, open), open, backOf(row.item.id)));
    res.set("Cache-Control", "no-store");
    res.json({
      items,
      unreadCount: items.filter(item => item.unread).length,
      // Pass back as keepFrom while this visit lasts.
      readAt: (cutoff ?? new Date(0)).toISOString(),
      hasEarlier: rows.length > home.length,
      // Read but still going on (in the Archive's "Still happening"): Home's caught-up line says how many.
      stillHappening: rows.filter(row => isActionableKind(row.item.kind) && stillNeedsAction(row.item, open) && !home.includes(row)).length,
      // One item at a time (migration 0113); false until it's applied.
      canMarkItems: reads !== null,
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load household activity");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * The Archive: everything from the last 30 days, read or not, newest first,
 * a page at a time (`before` = the last page's `next`). What's still
 * happening says so (`needsAction`), so it can still be dealt with from here.
 */
router.get("/activity/history", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    const before = req.query.before === undefined ? null : decodeCursor(req.query.before);
    if (req.query.before !== undefined && !before) {
      res.status(400).json({ error: "Bad page" });
      return;
    }
    const [rows, ongoingRows, { readAt, myMemberId }] = await Promise.all([
      visibleRows(scope, before
        ? sql`(${updatedMs}, ${householdActivityTable.id}) < (${before.at.toISOString()}::timestamptz, ${before.id})`
        : undefined).limit(PAGE_SIZE + 1),
      // The first page also carries everything still going on, however old (a connection broken two
      // weeks ago mustn't sit behind "Show older"); visibleRows keeps adults-only things adults-only.
      before ? Promise.resolve([] as Row[]) : visibleRows(scope, inArray(householdActivityTable.kind, [...ACTIONABLE_KINDS])).limit(SCAN_LIMIT),
      readState(scope),
    ]);
    const page = rows.slice(0, PAGE_SIZE);
    const last = page[page.length - 1];
    const open = [...page, ...ongoingRows].some(row => isActionableKind(row.item.kind)) ? await openThings(scope.householdId) : NOTHING_OPEN;
    const needs = (row: Row) => isActionableKind(row.item.kind) && stillNeedsAction(row.item, open);
    const ongoing = ongoingRows.filter(needs);
    // What's still going on is listed once, in its group, never in the pages.
    const listed = page.filter(row => !needs(row));
    const [reads, { backs }] = await Promise.all([
      itemReads(scope, [...ongoing, ...listed].map(row => row.item.id)),
      comeBacks(scope, myMemberId, ongoing, open, browserZone(req.query.timezone)),
    ]);
    const shaped = (row: Row) => {
      const back = backs.get(row.item.id) ?? null;
      return shape(row, myMemberId, isUnread(row.item, readAt, myMemberId, reads?.get(row.item.id) ?? null, back), needs(row), open, back);
    };
    res.set("Cache-Control", "no-store");
    res.json({
      ...(before ? {} : { stillHappening: ongoing.map(shaped) }),
      items: listed.map(shaped),
      next: rows.length > PAGE_SIZE && last ? encodeCursor(last.item.updatedAt, last.item.id) : null,
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load household activity history");
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Marks this account's activity read: everything up to now ("Mark all
 * read"), or up to `upTo`, the newest item the screen has shown (seen on
 * Home). Never moves the read time back; never touches anyone else's.
 */
router.post("/activity/read", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    const body = (req.body ?? {}) as { upTo?: unknown };
    const upTo = body.upTo === undefined ? null : parseTime(body.upTo);
    if (body.upTo !== undefined && !upTo) {
      res.status(400).json({ error: "Bad time" });
      return;
    }
    // +1 ms: the screen's times are milliseconds, the database's microseconds.
    const readAt = upTo ? sql`least(${new Date(upTo.getTime() + 1).toISOString()}::timestamptz, now())` : sql`now()`;
    await db.insert(householdActivityReadsTable)
      .values({ householdId: scope.householdId, clerkId: scope.clerkId, readAt })
      .onConflictDoUpdate({
        target: [householdActivityReadsTable.householdId, householdActivityReadsTable.clerkId],
        set: { readAt: sql`greatest(${householdActivityReadsTable.readAt}, excluded.read_at)` },
      });
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to mark household activity read");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** The id of an item this account may see, or null. */
async function visibleItemId(scope: Scope, raw: string): Promise<number | null> {
  if (!/^\d{1,10}$/.test(raw)) return null;
  const id = Number(raw);
  const [row] = await db.select({ id: householdActivityTable.id }).from(householdActivityTable).where(and(
    eq(householdActivityTable.id, id),
    eq(householdActivityTable.householdId, scope.householdId),
    isApprovedLinkedAdultScope(scope) ? undefined : eq(householdActivityTable.audience, "everyone"),
  )).limit(1);
  return row?.id ?? null;
}

/** "Done" on one item: off Home for this account only. Still in the history. */
router.post("/activity/:id/read", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    const id = await visibleItemId(scope, req.params.id);
    if (id === null) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    await db.insert(householdActivityItemReadsTable)
      .values({ householdId: scope.householdId, clerkId: scope.clerkId, activityId: id })
      .onConflictDoUpdate({
        target: [householdActivityItemReadsTable.householdId, householdActivityItemReadsTable.clerkId, householdActivityItemReadsTable.activityId],
        set: { readAt: sql`now()` },
      });
    res.json({ ok: true });
  } catch (err) {
    if (isMissingTable(err)) {
      res.status(503).json({ error: "Marking one item read needs an update first" });
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to mark an activity item read");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** Undo "Done": the item counts as it did before (new again, unless older than the read time). */
router.delete("/activity/:id/read", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    if (!/^\d{1,10}$/.test(req.params.id)) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    await db.delete(householdActivityItemReadsTable).where(and(
      eq(householdActivityItemReadsTable.householdId, scope.householdId),
      eq(householdActivityItemReadsTable.clerkId, scope.clerkId),
      eq(householdActivityItemReadsTable.activityId, Number(req.params.id)),
    ));
    res.json({ ok: true });
  } catch (err) {
    if (isMissingTable(err)) {
      res.json({ ok: true });
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to undo an activity item read");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

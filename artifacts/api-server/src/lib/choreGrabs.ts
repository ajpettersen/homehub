/**
 * "Up for grabs": bonus chores a parent posts (Kids → Chores) that any kid
 * can take at the wall screen. Taking one never changes the posting: the kid
 * gets their own copy (grabbed_from_id → the posting), assigned to them and
 * due today, which they check off like any chore. Points and paid rewards
 * then follow the usual path (paid ones wait for a parent's approval). The
 * posting itself can't be checked off (markChoreComplete refuses it).
 *
 * The screen can only take a spot: it can't post, change or remove a
 * posting, choose points, or take a spot for a grown-up. Migration 0077.
 *
 * The owner's rules of 2026-12-23 (migration 0145):
 * - A copy not done 24 hours after it was grabbed runs out
 *   (`expireGrabbedChores`): it's deleted, so its spot is back on the posting
 *   and the same kid may take it again. Done copies, and paid ones waiting
 *   for a parent's approval, never run out. The 24 hours are a row in
 *   `chore_grab_deadlines`; a parent reopening a copy (taking its stars back,
 *   rejecting its paid work) gives it a fresh 24 hours.
 * - A kid can drop their own copy at the wall screen (`dropGrabbedChore`):
 *   free within 2 minutes of grabbing it (an accidental tap), else half the
 *   chore's stars, rounded down (`grabCost`). Running out costs the same.
 *   Paid chores only ever cost stars, never money. Stars may go negative.
 * - Each cost is one 'grab_cost' row in the stars ledger, exactly once per
 *   copy (occurrence key "grab:<copy id>", a unique index), never edited; a
 *   parent can give it back once (a positive 'chore_undo').
 * - The screen can't tell who taps, so a kid could take a sibling's spot and
 *   drop it, again and again (security review, 2026-12-23). So a kid holds at
 *   most 3 copies still to do (`MAX_GRABS_HELD`), loses stars at most once
 *   per posting in 24 hours, and at most twice a household day in all
 *   (`grabCostWaived`). Past that, the drop or run-out still happens but costs
 *   nothing, and the screen says so. The cost row carries the posting's id as
 *   its chore id, which is how the per-posting limit finds it. Both limits
 *   are read from the ledger while holding the kid's advisory lock, so two
 *   taps at once can't both slip under them.
 * - Once every spot was taken and every copy is done, a parent can post it
 *   again (`postAgain`): a fresh posting with the same title, stars, money
 *   and spots, while the old one is kept as history (marked done, so it
 *   never shows anywhere as open). Any kid may take the new one, including
 *   those who did the old one.
 */
import { and, count, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { choreGrabDeadlinesTable, choresTable, db, familyMembersTable, pointTransactionsTable } from "@workspace/db";
import { choreNotStartedYet, choreStartedBy } from "./kioskChores";
import { isMissingTable } from "./dbErrors";
import { WALL_SCREEN, recordActivity } from "./householdActivity";
import { householdZones } from "./householdClock";
import { dateInMaintenanceTimeZone } from "./maintenanceDates";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export const GRAB_LIMIT_MAX = 10;

export type GrabFields = { upForGrabs: boolean; grabLimit: number | null };

/** Reads `upForGrabs` / `grabLimit` from a request body. Absent means "not a posting". */
export function parseGrabFields(upForGrabs: unknown, grabLimit: unknown): { ok: true; value: GrabFields } | { ok: false; error: string } {
  if (upForGrabs === undefined || upForGrabs === null || upForGrabs === false) return { ok: true, value: { upForGrabs: false, grabLimit: null } };
  if (upForGrabs !== true) return { ok: false, error: "upForGrabs must be true or false" };
  if (grabLimit === undefined || grabLimit === null || grabLimit === "") return { ok: true, value: { upForGrabs: true, grabLimit: 1 } };
  const limit = Number(grabLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > GRAB_LIMIT_MAX) {
    return { ok: false, error: `grabLimit must be a whole number from 1 to ${GRAB_LIMIT_MAX}` };
  }
  return { ok: true, value: { upForGrabs: true, grabLimit: limit } };
}

/** How many kids have taken each posting, and which kids. */
export async function grabsFor(ex: Executor, postingIds: number[]): Promise<Map<number, number[]>> {
  const taken = new Map<number, number[]>();
  if (!postingIds.length) return taken;
  const rows = await ex.select({ from: choresTable.grabbedFromId, kid: choresTable.assigneeId })
    .from(choresTable)
    .where(inArray(choresTable.grabbedFromId, postingIds));
  for (const row of rows) {
    if (row.from === null) continue;
    taken.set(row.from, [...(taken.get(row.from) ?? []), ...(row.kid === null ? [] : [row.kid])]);
  }
  return taken;
}

export interface ScreenPosting { id: string; title: string; points: number; paid: boolean; spotsLeft: number; takenBy: string[] }

/** Postings with a spot left, for the wall screen. Newest last. A posting with a start date still to come isn't listed. */
export async function openPostings(propertyIds: number[], today: string, ex: Executor = db): Promise<ScreenPosting[]> {
  if (!propertyIds.length) return [];
  // Full postings are left out in SQL, before the limit, so old full ones
  // can never crowd new ones off the screen. Every copy counts, the same as
  // in grabChore (a copy whose kid was removed still used a spot). The outer
  // id is written out in full: in a one-table select Drizzle leaves a column's
  // table off, and a bare "id" inside the subquery is the copy's own id (the
  // count was always 0, so the screen said every spot was left).
  const copies = sql<number>`(SELECT count(*)::int FROM chores AS copy WHERE copy.grabbed_from_id = "chores"."id")`;
  const postings = await ex.select({
    id: choresTable.id, title: choresTable.title, points: choresTable.points,
    rewardCents: choresTable.rewardCents, grabLimit: choresTable.grabLimit, copies,
  }).from(choresTable).where(and(
    inArray(choresTable.propertyId, propertyIds),
    eq(choresTable.upForGrabs, true),
    isNull(choresTable.completedAt),
    choreStartedBy(today),
    sql`${copies} < coalesce(${choresTable.grabLimit}, 1)`,
  )).orderBy(choresTable.createdAt, choresTable.id).limit(30);
  const taken = await grabsFor(ex, postings.map(posting => posting.id));
  return postings.flatMap(posting => {
    const kids = taken.get(posting.id) ?? [];
    const spotsLeft = (posting.grabLimit ?? 1) - Number(posting.copies);
    return spotsLeft > 0 ? [{
      id: String(posting.id), title: posting.title, points: posting.points,
      paid: posting.rewardCents > 0, spotsLeft, takenBy: kids.map(String),
    }] : [];
  });
}

export type GrabResult =
  | { kind: "ok"; choreId: number; title: string }
  | { kind: "missing" }
  | { kind: "notKid" }
  | { kind: "already" }
  | { kind: "full" }
  | { kind: "tooMany" };

/** A kid takes a spot on a posting: their own copy, due today. */
export async function grabChore(args: {
  householdId: number; propertyIds: number[]; postingId: number; memberId: number; today: string;
}, ex: Executor = db): Promise<GrabResult> {
  if (!args.propertyIds.length) return { kind: "missing" };
  return ex.transaction(async tx => {
    // Locking the posting makes kids tapping at once take spots one at a time.
    const [posting] = await tx.select().from(choresTable).where(and(
      eq(choresTable.id, args.postingId),
      inArray(choresTable.propertyId, args.propertyIds),
      eq(choresTable.upForGrabs, true),
      isNull(choresTable.completedAt),
    )).limit(1).for("update");
    // Not open yet: as if it weren't there (the screen doesn't list it).
    if (!posting || choreNotStartedYet(posting, args.today)) return { kind: "missing" } as const;
    const [kid] = await tx.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
      eq(familyMembersTable.id, args.memberId),
      eq(familyMembersTable.householdId, args.householdId),
      eq(familyMembersTable.role, "child"),
    )).limit(1);
    if (!kid) return { kind: "notKid" } as const;
    const [mine] = await tx.select({ id: choresTable.id }).from(choresTable).where(and(
      eq(choresTable.grabbedFromId, posting.id),
      eq(choresTable.assigneeId, kid.id),
    )).limit(1);
    if (mine) return { kind: "already" } as const;
    const [taken] = await tx.select({ n: count() }).from(choresTable).where(eq(choresTable.grabbedFromId, posting.id));
    if ((taken?.n ?? 0) >= (posting.grabLimit ?? 1)) return { kind: "full" } as const;
    // At most MAX_GRABS_HELD still to do at once, counted under the kid's lock (two postings tapped at once).
    await lockKidForGrabs(tx, kid.id);
    const [held] = await tx.select({ n: count() }).from(choresTable).where(and(
      eq(choresTable.assigneeId, kid.id),
      isNotNull(choresTable.grabbedFromId),
      eq(choresTable.status, "open"),
      isNull(choresTable.completedAt),
    ));
    if ((held?.n ?? 0) >= MAX_GRABS_HELD) return { kind: "tooMany" } as const;
    const [copy] = await tx.insert(choresTable).values({
      title: posting.title,
      assigneeId: kid.id,
      propertyId: posting.propertyId,
      frequency: "once",
      dueDate: args.today,
      points: posting.points,
      rewardCents: posting.rewardCents,
      bundleItems: posting.bundleItems,
      status: "open",
      grabbedFromId: posting.id,
    }).returning({ id: choresTable.id, createdAt: choresTable.createdAt });
    // It runs out 24 hours from now (nothing runs out before migration 0145).
    await startGrabWindow(tx, { choreId: copy.id, householdId: args.householdId, from: copy.createdAt });
    return { kind: "ok", choreId: copy.id, title: posting.title } as const;
  });
}

// ── Running out, dropping, posting again (migration 0145) ──

/** A grabbed copy goes back up for grabs this long after it was taken, unless it's done. */
export const GRAB_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Dropping a copy this soon after grabbing it costs nothing: it was an accidental tap. */
export const FREE_DROP_MS = 2 * 60 * 1000;
/** A done copy's deadline row is tidied away this long after its check-off. */
const TIDY_AFTER_DONE_MS = 60 * 60 * 1000;
/** A kid holds at most this many grabbed copies still to do (a 4th grab is refused). */
export const MAX_GRABS_HELD = 3;
/** A kid loses stars to bonus chores (drops and run-outs together) at most this many times a household day. */
export const MAX_GRAB_COSTS_A_DAY = 2;
/** And at most once per posting in this long. */
export const POSTING_COST_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A copy whose run-out failed is looked at again this much later, so it can't hold up the others. */
const RETRY_FAILED_MS = 60 * 60 * 1000;
/** pg_advisory_xact_lock's first key for "this kid's bonus chores" (the second is the member id). */
const GRAB_KID_LOCK = 450_145;

/** Why a cost was let off: stars were already taken for this posting in the last 24 hours, or twice today already. */
export type CostWaived = "posting" | "daily";

/**
 * Whether a new cost for `postingId` at `now` is let off, from the kid's
 * 'grab_cost' rows of the last two days (`chore_id` is the posting; a cost
 * given back still counts). `zone` is the household's clock.
 */
export function grabCostWaived(
  recent: Array<{ choreId: number | null; createdAt: Date }>,
  postingId: number,
  now: Date,
  zone: string,
): CostWaived | null {
  if (recent.some(row => row.choreId === postingId && now.getTime() - row.createdAt.getTime() < POSTING_COST_WINDOW_MS)) return "posting";
  const today = dateInMaintenanceTimeZone(zone, now);
  if (recent.filter(row => dateInMaintenanceTimeZone(zone, row.createdAt) === today).length >= MAX_GRAB_COSTS_A_DAY) return "daily";
  return null;
}

/** Serializes one kid's grabs, drops and run-outs (taken after the chore row's lock, never before one). */
async function lockKidForGrabs(tx: Tx, memberId: number): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${GRAB_KID_LOCK}::int, ${memberId}::int)`);
}

/** Kids' 'grab_cost' rows of the last two days (enough for the 24 hours and a household day). */
async function recentGrabCosts(ex: Executor, householdId: number, memberIds: number[], now: Date) {
  if (!memberIds.length) return [];
  return ex.select({ memberId: pointTransactionsTable.memberId, choreId: pointTransactionsTable.choreId, createdAt: pointTransactionsTable.createdAt })
    .from(pointTransactionsTable).where(and(
      eq(pointTransactionsTable.householdId, householdId),
      inArray(pointTransactionsTable.memberId, memberIds),
      eq(pointTransactionsTable.type, "grab_cost"),
      gte(pointTransactionsTable.createdAt, new Date(now.getTime() - 2 * POSTING_COST_WINDOW_MS)),
    ));
}

/** The household's clock for the daily limit; UTC if it can't be read. */
async function zoneOf(householdId: number, ex: Executor): Promise<string> {
  return (await householdZones([householdId], ex).catch(() => null))?.get(householdId) ?? "UTC";
}

/** What dropping a copy (after the free minutes) or letting it run out costs: half its stars, rounded down. 15 → 7, 1 → 0. */
export function grabCost(points: number): number {
  return Math.max(0, Math.floor(points / 2));
}

/** Until when dropping a copy is free. */
export function freeDropUntil(grabbedAt: Date): Date {
  return new Date(grabbedAt.getTime() + FREE_DROP_MS);
}

/** What dropping a copy costs at `now`: nothing within FREE_DROP_MS of grabbing it, else `grabCost`. */
export function dropCostAt(copy: { points: number; createdAt: Date }, now: Date): number {
  return now.getTime() < freeDropUntil(copy.createdAt).getTime() ? 0 : grabCost(copy.points);
}

/** The ledger's occurrence key for a copy's cost: one per copy, ever. */
export function grabCostKey(copyId: number): string {
  return `grab:${copyId}`;
}

/**
 * Starts (or restarts) a copy's 24 hours, from `from`. Call it while holding
 * the copy's row (inside the transaction that made, reopened or locked it),
 * so it can't race the copy running out. Inside a savepoint: before
 * migration 0145 there's no table, and nothing runs out (returns false).
 */
export async function startGrabWindow(tx: Tx, args: { choreId: number; householdId: number; from?: Date }): Promise<boolean> {
  const endsAt = new Date((args.from ?? new Date()).getTime() + GRAB_WINDOW_MS);
  try {
    await tx.transaction(async savepoint => {
      await savepoint.insert(choreGrabDeadlinesTable)
        .values({ choreId: args.choreId, householdId: args.householdId, endsAt })
        .onConflictDoUpdate({ target: choreGrabDeadlinesTable.choreId, set: { endsAt, householdId: args.householdId } });
    });
    return true;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/**
 * A parent reopened a copy (took its stars back, rejected its paid work):
 * if it's a grabbed copy, the kid gets a fresh 24 hours from now. Same
 * locking rule as `startGrabWindow`.
 */
export async function restartGrabWindowIfCopy(tx: Tx, chore: { id: number; grabbedFromId: number | null }, householdId: number, now = new Date()): Promise<void> {
  if (chore.grabbedFromId === null) return;
  await startGrabWindow(tx, { choreId: chore.id, householdId, from: now });
}

let rulesSeen = false;
/** Whether migration 0145 has been applied (the deadlines table is there). Once it is, it stays. */
async function grabRulesReady(ex: Executor): Promise<boolean> {
  if (rulesSeen && ex === db) return true;
  try {
    await ex.transaction(async savepoint => {
      await savepoint.select({ id: choreGrabDeadlinesTable.choreId }).from(choreGrabDeadlinesTable).limit(1);
    });
    if (ex === db) rulesSeen = true;
    return true;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/** What the wall screen needs to offer Drop on a kid's own grabbed copy. */
export interface ScreenGrabInfo {
  /** Until when dropping it is free (ISO), or null once that's passed. */
  freeUntil: string | null;
  /** Stars dropping it costs after the free minutes (half, rounded down; 0 when let off). */
  cost: number;
  /** Why it would cost nothing after the free minutes (see `grabCostWaived`), else null. */
  waived: CostWaived | null;
}

/**
 * Drop details for the wall screen's grabbed copies, by copy id. Empty
 * before migration 0145 (the screen then offers no Drop). The cost already
 * counts the limits, so the screen can say "it's free" when it is.
 */
export async function screenGrabInfo(
  householdId: number,
  copies: Array<{ id: number; grabbedFromId: number | null; assigneeId: number | null; points: number; createdAt: Date }>,
  now = new Date(),
  ex: Executor = db,
): Promise<Map<number, ScreenGrabInfo>> {
  const info = new Map<number, ScreenGrabInfo>();
  const grabbed = copies.filter(copy => copy.grabbedFromId !== null);
  if (!grabbed.length || !(await grabRulesReady(ex))) return info;
  const kidIds = [...new Set(grabbed.map(copy => copy.assigneeId).filter((id): id is number => id !== null))];
  const [recent, zone] = await Promise.all([recentGrabCosts(ex, householdId, kidIds, now), zoneOf(householdId, ex)]);
  for (const copy of grabbed) {
    const freeUntil = freeDropUntil(copy.createdAt);
    const full = grabCost(copy.points);
    const waived = full > 0 ? grabCostWaived(recent.filter(row => row.memberId === copy.assigneeId), copy.grabbedFromId!, now, zone) : null;
    info.set(copy.id, { freeUntil: freeUntil.getTime() > now.getTime() ? freeUntil.toISOString() : null, cost: waived ? 0 : full, waived });
  }
  return info;
}

export type DropResult =
  | { kind: "ok"; title: string; cost: number; memberId: number; waived: CostWaived | null }
  | { kind: "missing" }
  | { kind: "notKid" }
  | { kind: "done" }
  | { kind: "costChanged"; cost: number }
  | { kind: "notReady" };

/**
 * Locks a grabbed copy's posting FOR KEY SHARE before the caller locks the
 * copy, so a drop or a run-out takes its locks in the order a grab and a
 * parent deleting the posting do (posting → copy → kid) and can't deadlock
 * with them. (The cost row names the posting, so inserting it took this
 * lock anyway, only later.) KEY SHARE still lets a parent edit the posting;
 * it waits only for a grab of it or its deletion. With `skipLocked` it
 * answers false while the posting is busy, so a run-out tries again next
 * time; a copy whose posting is gone has no posting to lock.
 */
async function lockPostingOf(tx: Tx, copyId: number, opts: { skipLocked?: boolean } = {}): Promise<boolean> {
  const [row] = await tx.select({ postingId: choresTable.grabbedFromId }).from(choresTable)
    .where(eq(choresTable.id, copyId)).limit(1);
  if (!row || row.postingId === null) return true;
  const locked = await tx.select({ id: choresTable.id }).from(choresTable)
    .where(eq(choresTable.id, row.postingId)).limit(1)
    .for("key share", opts.skipLocked ? { skipLocked: true } : {});
  return locked.length > 0 || !opts.skipLocked;
}

/**
 * A kid drops their own grabbed copy at the wall screen. It must be a copy
 * (not a posting or an ordinary chore) in the screen's properties, assigned
 * to `memberId`, a child of the household, and still open: done or waiting
 * for a parent's approval can't be dropped. The server works out the cost
 * (`dropCostAt`); if it's more than the screen showed (`expectedCost`), nothing
 * happens and the screen asks again. The copy is deleted, so its spot is
 * back and the same kid may take it again later. The limits
 * (`grabCostWaived`) can let a cost off; never the other way round, so a
 * drop never costs more than the screen showed.
 */
export async function dropGrabbedChore(args: {
  householdId: number; propertyIds: number[]; choreId: number; memberId: number; expectedCost: number; now?: Date;
}, ex: Executor = db): Promise<DropResult> {
  if (!args.propertyIds.length) return { kind: "missing" };
  if (!(await grabRulesReady(ex))) return { kind: "notReady" };
  const now = args.now ?? new Date();
  const zone = await zoneOf(args.householdId, ex);
  return ex.transaction(async tx => {
    await lockPostingOf(tx, args.choreId);
    const [copy] = await tx.select().from(choresTable).where(and(
      eq(choresTable.id, args.choreId),
      inArray(choresTable.propertyId, args.propertyIds),
      isNotNull(choresTable.grabbedFromId),
    )).limit(1).for("update");
    if (!copy) return { kind: "missing" } as const;
    if (copy.assigneeId !== args.memberId) return { kind: "notKid" } as const;
    const [kid] = await tx.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
      eq(familyMembersTable.id, args.memberId),
      eq(familyMembersTable.householdId, args.householdId),
      eq(familyMembersTable.role, "child"),
    )).limit(1);
    if (!kid) return { kind: "notKid" } as const;
    if (copy.completedAt || copy.status !== "open") return { kind: "done" } as const;
    let cost = dropCostAt(copy, now);
    let waived: CostWaived | null = null;
    if (cost > 0) {
      await lockKidForGrabs(tx, kid.id);
      waived = grabCostWaived(await recentGrabCosts(tx, args.householdId, [kid.id], now), copy.grabbedFromId!, now, zone);
      if (waived) cost = 0;
    }
    if (cost > Math.max(0, Math.floor(args.expectedCost))) return { kind: "costChanged", cost } as const;
    if (cost > 0) {
      await tx.insert(pointTransactionsTable).values({
        householdId: args.householdId,
        memberId: kid.id,
        points: -cost,
        type: "grab_cost",
        description: `Dropped "${copy.title}"`,
        // The posting, so the once-per-posting limit can find it (takeBackChorePoints never reopens it).
        choreId: copy.grabbedFromId,
        occurrenceKey: grabCostKey(copy.id),
        createdBy: "wall-screen",
        createdAt: now,
      }).onConflictDoNothing();
    }
    await tx.delete(choresTable).where(eq(choresTable.id, copy.id));
    return { kind: "ok", title: copy.title, cost, memberId: kid.id, waived } as const;
  });
}

export interface ExpiredGrab { householdId: number; copyId: number; memberId: number | null; title: string; cost: number; waived: CostWaived | null }

/**
 * Copies whose 24 hours are up and that aren't done go back up for grabs:
 * deleted (their spot returns), with half their stars taken from the kid
 * (`grabCost`, a 'grab_cost' row, at most once per copy). Done copies and
 * paid ones waiting for approval are left alone (their deadline row is
 * tidied away; a parent reopening one starts a fresh one). Safe to run on
 * several servers at once: each copy is locked, a locked one is skipped, and
 * the ledger's unique index keeps the cost to one row. The limits
 * (`grabCostWaived`) can let the cost off. A copy that fails (say a row
 * elsewhere still points at it) is reported through `onError` (the error,
 * for its name) and looked at again in an hour; the others still run out.
 * Run on reads (the wall screen's summary, the app's chore list and Home)
 * and by a timer. Returns what ran out, for Activity (recorded by the
 * caller after commit).
 */
export async function expireGrabbedChores(
  args: { propertyIds?: number[]; now?: Date; limit?: number; onError?: (err: unknown) => void } = {},
  ex: Executor = db,
): Promise<ExpiredGrab[]> {
  if (args.propertyIds && !args.propertyIds.length) return [];
  const now = args.now ?? new Date();
  const tidyBefore = new Date(now.getTime() - TIDY_AFTER_DONE_MS);
  let due: Array<{ choreId: number; householdId: number }>;
  try {
    due = await ex.select({ choreId: choreGrabDeadlinesTable.choreId, householdId: choreGrabDeadlinesTable.householdId }).from(choreGrabDeadlinesTable)
      .innerJoin(choresTable, eq(choresTable.id, choreGrabDeadlinesTable.choreId))
      .where(and(
        lte(choreGrabDeadlinesTable.endsAt, now),
        args.propertyIds ? inArray(choresTable.propertyId, args.propertyIds) : undefined,
        or(
          and(eq(choresTable.status, "open"), isNull(choresTable.completedAt)),
          lt(choresTable.completedAt, tidyBefore),
          isNull(choresTable.grabbedFromId),
        ),
      ))
      .orderBy(choreGrabDeadlinesTable.endsAt).limit(args.limit ?? 50);
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
  if (!due.length) return [];
  const zones = await householdZones([...new Set(due.map(row => row.householdId))], ex).catch(() => new Map<number, string>());
  const expired: ExpiredGrab[] = [];
  for (const { choreId } of due) {
    let done: ExpiredGrab | null;
    try {
      done = await ex.transaction(async tx => {
        // The posting first, then the copy (lockPostingOf). Skip a copy, or a posting, someone is busy with
        // right now (checking off, dropping, grabbing, deleting): the next run looks again.
        if (!(await lockPostingOf(tx, choreId, { skipLocked: true }))) return null;
        const [copy] = await tx.select().from(choresTable).where(eq(choresTable.id, choreId))
          .limit(1).for("update", { skipLocked: true });
        if (!copy) return null;
        const [deadline] = await tx.select().from(choreGrabDeadlinesTable)
          .where(eq(choreGrabDeadlinesTable.choreId, choreId)).limit(1);
        if (!deadline || deadline.endsAt.getTime() > now.getTime()) return null;
        if (copy.grabbedFromId === null || copy.completedAt || copy.status !== "open") {
          // Done, waiting for a parent, or its posting was deleted (an ordinary chore now): nothing runs
          // out. The row goes once it can't matter: an hour after the check-off (the screen's Undo is
          // 15 s; a parent reopening a copy starts a fresh 24 hours anyway).
          if (copy.grabbedFromId === null || (copy.completedAt && copy.completedAt.getTime() < tidyBefore.getTime())) {
            await tx.delete(choreGrabDeadlinesTable).where(eq(choreGrabDeadlinesTable.choreId, choreId));
          }
          return null;
        }
        const [kid] = copy.assigneeId === null ? [] : await tx.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
          eq(familyMembersTable.id, copy.assigneeId),
          eq(familyMembersTable.householdId, deadline.householdId),
          eq(familyMembersTable.role, "child"),
        )).limit(1);
        // Stars may go negative (the owner's call), so no balance check; the limits may let it off.
        let cost = kid ? grabCost(copy.points) : 0;
        let waived: CostWaived | null = null;
        if (kid && cost > 0) {
          await lockKidForGrabs(tx, kid.id);
          const zone = zones.get(deadline.householdId) ?? "UTC";
          waived = grabCostWaived(await recentGrabCosts(tx, deadline.householdId, [kid.id], now), copy.grabbedFromId, now, zone);
          if (waived) cost = 0;
        }
        if (kid && cost > 0) {
          const charged = await tx.insert(pointTransactionsTable).values({
            householdId: deadline.householdId,
            memberId: kid.id,
            points: -cost,
            type: "grab_cost",
            description: `Didn't finish "${copy.title}" in time`,
            // The posting, for the once-per-posting limit (as in dropGrabbedChore).
            choreId: copy.grabbedFromId,
            occurrenceKey: grabCostKey(copy.id),
            createdBy: "wall-screen",
            createdAt: now,
          }).onConflictDoNothing().returning({ id: pointTransactionsTable.id });
          if (!charged.length) cost = 0;
        }
        await tx.delete(choresTable).where(eq(choresTable.id, copy.id));
        return { householdId: deadline.householdId, copyId: copy.id, memberId: kid?.id ?? null, title: copy.title, cost, waived } satisfies ExpiredGrab;
      });
    } catch (err) {
      // One copy that can't go (a row elsewhere still points at it, say) mustn't stop the rest, or fail
      // every run for every household: report it, look at it again in an hour, carry on.
      args.onError?.(err);
      await ex.update(choreGrabDeadlinesTable).set({ endsAt: new Date(now.getTime() + RETRY_FAILED_MS) })
        .where(eq(choreGrabDeadlinesTable.choreId, choreId)).catch(() => {});
      continue;
    }
    if (done) expired.push(done);
  }
  return expired;
}

export interface GrabProgress { taken: number; done: number }

/** For postings: how many copies there are, and how many are done (checked off, or waiting for a parent). */
export async function grabProgressFor(ex: Executor, postingIds: number[]): Promise<Map<number, GrabProgress>> {
  const progress = new Map<number, GrabProgress>();
  if (!postingIds.length) return progress;
  const rows = await ex.select({
    from: choresTable.grabbedFromId,
    taken: sql<number>`count(*)::int`,
    done: sql<number>`count(*) FILTER (WHERE ${choresTable.completedAt} IS NOT NULL OR ${choresTable.status} <> 'open')::int`,
  }).from(choresTable).where(inArray(choresTable.grabbedFromId, postingIds)).groupBy(choresTable.grabbedFromId);
  for (const row of rows) {
    if (row.from !== null) progress.set(row.from, { taken: Number(row.taken), done: Number(row.done) });
  }
  return progress;
}

/** A posting is finished once every spot was taken and every copy is done. */
export function postingFinished(grabLimit: number | null, progress: GrabProgress | undefined): boolean {
  if (!progress) return false;
  return progress.taken >= (grabLimit ?? 1) && progress.done >= progress.taken;
}

export type PostAgainResult =
  | { kind: "ok"; choreId: number; title: string }
  | { kind: "missing" }
  | { kind: "notFinished" };

/**
 * A parent posts a finished bonus chore again: a fresh posting with the same
 * title, home, stars, money, checklist and spots, open to every kid
 * (including those who did it). The old posting stays as history, marked
 * done (`completedAt`, 'approved') so nothing lists it as open; it keeps its
 * copies, so who did it is still on record. Only when finished
 * (`postingFinished`), so a posting with a spot still open or a copy still to
 * do can't be doubled.
 */
export async function postAgain(args: {
  propertyIds: number[]; postingId: number; byName: string; now?: Date;
}, ex: Executor = db): Promise<PostAgainResult> {
  if (!args.propertyIds.length) return { kind: "missing" };
  const now = args.now ?? new Date();
  return ex.transaction(async tx => {
    const [posting] = await tx.select().from(choresTable).where(and(
      eq(choresTable.id, args.postingId),
      inArray(choresTable.propertyId, args.propertyIds),
      eq(choresTable.upForGrabs, true),
      isNull(choresTable.completedAt),
    )).limit(1).for("update");
    if (!posting) return { kind: "missing" } as const;
    // Copies are made while holding the posting (grabChore), so this count can't move under us.
    const progress = (await grabProgressFor(tx, [posting.id])).get(posting.id);
    if (!postingFinished(posting.grabLimit, progress)) return { kind: "notFinished" } as const;
    const [fresh] = await tx.insert(choresTable).values({
      title: posting.title,
      assigneeId: null,
      propertyId: posting.propertyId,
      frequency: posting.frequency,
      points: posting.points,
      rewardCents: posting.rewardCents,
      bundleItems: posting.bundleItems,
      status: "open",
      upForGrabs: true,
      grabLimit: posting.grabLimit ?? 1,
    }).returning({ id: choresTable.id });
    await tx.update(choresTable).set({ completedAt: now, completedBy: args.byName, status: "approved" })
      .where(eq(choresTable.id, posting.id));
    return { kind: "ok", choreId: fresh.id, title: posting.title } as const;
  });
}

/**
 * The Activity item's detail for a cost: "−5 stars", "free", or why it was
 * let off, then where (`where`): anyone at the screen can tap a kid's name,
 * so a parent reading it knows the kid may not have done it themselves.
 */
export function grabCostDetail(cost: number, waived: CostWaived | null = null, where: string | null = null): string {
  const what = cost > 0 ? `−${cost} ${cost === 1 ? "star" : "stars"}`
    : waived === "posting" ? "free (stars already taken for it today)"
    : waived === "daily" ? `free (${MAX_GRAB_COSTS_A_DAY} already today)`
    : "free";
  return where ? `${what} · ${where}` : what;
}

/**
 * `expireGrabbedChores`, then one adults-only Activity item per copy that ran
 * out (after commit). Never throws: a failure is logged by name only and the
 * caller carries on (the next read or the timer tries again).
 */
export async function runGrabExpiry(
  args: { propertyIds?: number[]; now?: Date } = {},
  warn: (data: Record<string, unknown>, message: string) => void = () => {},
): Promise<ExpiredGrab[]> {
  try {
    const expired = await expireGrabbedChores({
      ...args,
      onError: err => warn({ err: { name: (err as Error)?.name } }, "A bonus chore couldn't go back up for grabs; trying it again in an hour"),
    });
    for (const item of expired) {
      await recordActivity({
        householdId: item.householdId,
        kind: "chore.expired",
        actor: item.memberId === null ? WALL_SCREEN : { memberId: item.memberId, label: null },
        target: item.title,
        detail: grabCostDetail(item.cost, item.waived, "taken at the wall screen"),
      });
    }
    return expired;
  } catch (err) {
    warn({ err: { name: (err as Error)?.name } }, "Couldn't put unfinished bonus chores back up for grabs");
    return [];
  }
}

/** Every 5 minutes, for every household: a copy runs out on time even if nobody opens the app or the screen. */
export const GRAB_EXPIRY_EVERY_MS = 5 * 60 * 1000;

export function startGrabExpiry(log: { info: (data: Record<string, unknown>, message: string) => void; warn: (data: Record<string, unknown>, message: string) => void }): void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const expired = await runGrabExpiry({}, log.warn);
      if (expired.length) log.info({ count: expired.length }, "Bonus chores back up for grabs");
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void run(), 90_000);
  first.unref();
  const timer = setInterval(() => void run(), GRAB_EXPIRY_EVERY_MS);
  timer.unref();
}

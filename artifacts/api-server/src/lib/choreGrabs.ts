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
 */
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { choresTable, db, familyMembersTable } from "@workspace/db";
import { choreNotStartedYet, choreStartedBy } from "./kioskChores";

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
  // in grabChore (a copy whose kid was removed still used a spot).
  const copies = sql<number>`(SELECT count(*)::int FROM chores AS copy WHERE copy.grabbed_from_id = ${choresTable.id})`;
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
  | { kind: "full" };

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
    }).returning({ id: choresTable.id });
    return { kind: "ok", choreId: copy.id, title: posting.title } as const;
  });
}

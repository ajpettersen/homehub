// Merging two copies of the same family member ("AJ" and "AJ Pettersen"):
// everything that points at the one going away moves to the one staying,
// then the extra copy is deleted, all in one transaction.
//
// Many tables delete their rows with the member (wallet, points, fantasy
// teams, playlist tags…), so deleting without moving everything first would
// silently lose history. That's why the last step asks Postgres itself which
// tables point at family_members, and refuses (rolling everything back) if
// any row still points at the old copy. A table added later that this file
// doesn't know about blocks the merge rather than losing data.

import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export interface MergeMember { id: number; name: string; role: string; color: string; linked: boolean }
export interface MergeMove { key: string; label: string; count: number }
export interface MergePlan {
  keep: MergeMember;
  drop: MergeMember;
  moves: MergeMove[];
  /** Why the merge can't run yet, in words for a parent. Empty when it can. */
  blockers: string[];
}

/** One way a table points at a member. `scope` limits rows to the household where the table has one. */
interface Ref {
  key: string;
  label: string;
  table: string;
  column: string;
  /** Rows the kept member already has an equivalent of (same workout, same rating…): the old copy's is dropped. */
  sameAs?: string;
  scope?: boolean;
}

// Everything that points at family_members today (checked against the
// database's foreign keys), in words a parent understands.
const REFS: Ref[] = [
  { key: "signIn", label: "Sign-in", table: "user_profiles", column: "linked_family_member_id" },
  { key: "chores", label: "Chores", table: "chores", column: "assignee_id" },
  { key: "points", label: "Points history", table: "point_transactions", column: "member_id", scope: true },
  { key: "rewardRequests", label: "Reward requests", table: "reward_requests", column: "member_id", scope: true },
  { key: "wallet", label: "Wallet entries", table: "wallet_transactions", column: "member_id", scope: true },
  { key: "groceryRequests", label: "Grocery requests", table: "grocery_requests", column: "member_id", scope: true },
  { key: "reminders", label: "Wall screen reminders", table: "kiosk_reminders", column: "family_member_id" },
  { key: "workouts", label: "Workouts", table: "workouts", column: "member_id" },
  { key: "workoutParticipants", label: "Workouts joined", table: "workout_participants", column: "member_id", sameAs: "workout_id" },
  { key: "mealRatings", label: "Meal ratings", table: "meal_ratings", column: "member_id", sameAs: "meal_plan_id" },
  { key: "memories", label: "Things the assistant remembers", table: "ai_memories", column: "subject_family_member_id", scope: true },
  { key: "todoLists", label: "To-do lists", table: "todo_lists", column: "assignee_id" },
  { key: "todoItems", label: "To-do items", table: "todo_items", column: "assignee_id" },
  { key: "maintenance", label: "Home tasks", table: "maintenance_tasks", column: "assignee_id" },
  { key: "fantasyTeams", label: "Fantasy teams", table: "espn_fantasy_teams", column: "family_member_id", scope: true },
  { key: "playlistTags", label: "Playlist tags", table: "spotify_playlist_tags", column: "family_member_id", sameAs: "playlist_id", scope: true },
];
const KNOWN = new Set(REFS.map(ref => `${ref.table}.${ref.column}`));

const ident = (name: string) => sql.raw(`"${name.replace(/"/g, "")}"`);

async function count(tx: any, query: ReturnType<typeof sql>): Promise<number> {
  const result = await tx.execute(query);
  return Number((result.rows[0] as { n: unknown }).n ?? 0);
}

/** Every column that points at family_members.id, from Postgres's own list of foreign keys. */
async function memberColumns(tx: any): Promise<Array<{ table: string; column: string }>> {
  const result = await tx.execute(sql`
    SELECT c.conrelid::regclass::text AS "table", a.attname AS "column"
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'family_members'::regclass
      AND (SELECT f.attname FROM pg_attribute f WHERE f.attrelid = c.confrelid AND f.attnum = c.confkey[1]) = 'id'
  `);
  return (result.rows as Array<{ table: string; column: string }>).map(row => ({ table: row.table.replace(/^public\./, "").replace(/"/g, ""), column: row.column }));
}

/** Whether the wallet's "entries never change" trigger lets a merge move entries (migration 0072). */
async function walletAllowsMerge(tx: any): Promise<boolean> {
  const result = await tx.execute(sql`
    SELECT
      EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'wallet_transactions_immutable') AS guarded,
      EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'prevent_wallet_transaction_mutation' AND prosrc LIKE '%homehub.member_merge%') AS merges
  `);
  const row = result.rows[0] as { guarded: boolean; merges: boolean };
  return !row.guarded || row.merges;
}

async function loadMembers(tx: any, householdId: number, keepId: number, dropId: number, lock: boolean): Promise<{ keep: MergeMember; drop: MergeMember } | null> {
  const result = await tx.execute(sql`
    SELECT m.id, m.name, m.role, m.color,
      EXISTS (SELECT 1 FROM user_profiles p WHERE p.linked_family_member_id = m.id) AS linked
    FROM family_members m
    WHERE m.household_id = ${householdId} AND m.id IN (${keepId}, ${dropId})
    ${lock ? sql`FOR UPDATE OF m` : sql``}
  `);
  const rows = result.rows as Array<{ id: number; name: string; role: string; color: string; linked: boolean }>;
  const keep = rows.find(row => Number(row.id) === keepId);
  const drop = rows.find(row => Number(row.id) === dropId);
  if (!keep || !drop) return null;
  const shape = (row: typeof keep): MergeMember => ({ id: Number(row.id), name: row.name, role: row.role, color: row.color, linked: !!row.linked });
  return { keep: shape(keep), drop: shape(drop) };
}

async function plan(tx: any, householdId: number, keepId: number, dropId: number, lock: boolean): Promise<MergePlan | null> {
  if (keepId === dropId) return null;
  const members = await loadMembers(tx, householdId, keepId, dropId, lock);
  if (!members) return null;
  const { keep, drop } = members;
  const moves: MergeMove[] = [];
  for (const ref of REFS) {
    const n = await count(tx, sql`SELECT count(*) AS n FROM ${ident(ref.table)} WHERE ${ident(ref.column)} = ${dropId}`);
    if (n > 0) moves.push({ key: ref.key, label: ref.label, count: n });
  }
  const calendar = await count(tx, sql`SELECT count(*) AS n FROM calendar_event_people WHERE household_id = ${householdId} AND ${dropId} = ANY(member_ids)`);
  if (calendar > 0) moves.push({ key: "calendar", label: "Calendar events they're on", count: calendar });

  const blockers: string[] = [];
  if (keep.role !== drop.role) blockers.push(`${keep.name} and ${drop.name} aren't the same kind of family member (${keep.role} and ${drop.role}).`);
  if (keep.linked && drop.linked) blockers.push(`${keep.name} and ${drop.name} each have their own sign-in. Unlink one in Household Roles & Access first.`);
  const fantasy = await count(tx, sql`
    SELECT count(*) AS n FROM espn_fantasy_teams a JOIN espn_fantasy_teams b ON a.league_row_id = b.league_row_id
    WHERE a.family_member_id = ${dropId} AND b.family_member_id = ${keepId}`);
  if (fantasy > 0) blockers.push(`Both have a team in the same fantasy league. Remove one of the teams first.`);
  const rewards = await count(tx, sql`
    SELECT count(*) AS n FROM reward_requests a JOIN reward_requests b ON a.reward_id = b.reward_id
    WHERE a.member_id = ${dropId} AND b.member_id = ${keepId} AND a.status = 'pending' AND b.status = 'pending'`);
  if (rewards > 0) blockers.push(`Both are waiting on the same reward. Approve or decline one of the requests first.`);
  if (moves.some(move => move.key === "wallet") && !(await walletAllowsMerge(tx))) {
    blockers.push(`${drop.name}'s wallet entries can't be moved until HomeHub's database update 0072 is applied.`);
  }
  for (const { table, column } of await memberColumns(tx)) {
    if (KNOWN.has(`${table}.${column}`)) continue;
    const n = await count(tx, sql`SELECT count(*) AS n FROM ${ident(table)} WHERE ${ident(column)} = ${dropId}`);
    if (n > 0) blockers.push(`${drop.name} has ${n} record${n === 1 ? "" : "s"} in ${table} that HomeHub doesn't know how to move yet.`);
  }
  return { keep, drop, moves, blockers };
}

/** What merging would move, and anything stopping it. Null when the two aren't both in this household. */
export async function previewMemberMerge(householdId: number, keepId: number, dropId: number, runner: any = db): Promise<MergePlan | null> {
  return plan(runner, householdId, keepId, dropId, false);
}

export type MergeResult =
  | { status: "ok"; plan: MergePlan }
  | { status: "missing" }
  | { status: "blocked"; plan: MergePlan };

/**
 * Moves everything from `dropId` to `keepId`, then deletes `dropId`. The kept
 * member keeps their own name and colour; a sign-in on the old copy moves
 * over. All or nothing.
 */
export async function mergeMembers(householdId: number, keepId: number, dropId: number, runner: any = db): Promise<MergeResult> {
  // `runner` lets tests run this inside their own rolled-back transaction (a savepoint here).
  return runner.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`merge-members:${householdId}`}))`);
    const found = await plan(tx, householdId, keepId, dropId, true);
    if (!found) return { status: "missing" } as const;
    if (found.blockers.length > 0) return { status: "blocked", plan: found } as const;

    // Lets the wallet trigger allow moving entries between these two only (migration 0072).
    await tx.execute(sql`SELECT set_config('homehub.member_merge', ${`${dropId}>${keepId}`}, true)`);
    for (const ref of REFS) {
      if (ref.sameAs) {
        // The kept member already has this one (same workout, rating, playlist): drop the old copy's.
        await tx.execute(sql`
          DELETE FROM ${ident(ref.table)} d WHERE d.${ident(ref.column)} = ${dropId}
            AND EXISTS (SELECT 1 FROM ${ident(ref.table)} k WHERE k.${ident(ref.column)} = ${keepId} AND k.${ident(ref.sameAs)} = d.${ident(ref.sameAs)})`);
      }
      await tx.execute(sql`UPDATE ${ident(ref.table)} SET ${ident(ref.column)} = ${keepId} WHERE ${ident(ref.column)} = ${dropId}
        ${ref.scope ? sql`AND household_id = ${householdId}` : sql``}`);
    }
    await tx.execute(sql`
      UPDATE calendar_event_people
      SET member_ids = (SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(array_replace(member_ids, ${dropId}::int, ${keepId}::int)) AS x),
          updated_at = now()
      WHERE household_id = ${householdId} AND ${dropId} = ANY(member_ids)`);

    // Nothing may still point at the old copy: Postgres's list, not ours.
    for (const { table, column } of await memberColumns(tx)) {
      const left = await count(tx, sql`SELECT count(*) AS n FROM ${ident(table)} WHERE ${ident(column)} = ${dropId}`);
      if (left > 0) throw new Error(`MEMBER_MERGE_LEFTOVER:${table}`);
    }
    const deleted = await tx.execute(sql`DELETE FROM family_members WHERE id = ${dropId} AND household_id = ${householdId} RETURNING id`);
    if (deleted.rows.length !== 1) throw new Error("MEMBER_MERGE_DELETE_FAILED");
    return { status: "ok", plan: found } as const;
  });
}

/** Pairs in a household that look like one person twice ("AJ" / "AJ Pettersen"), for Settings to suggest. */
export function likelyDuplicates(members: Array<{ id: number; name: string; role: string }>): Array<[number, number]> {
  const first = (name: string) => name.trim().toLowerCase().split(/\s+/)[0] ?? "";
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const a = members[i]; const b = members[j];
      if (a.role === b.role && first(a.name) && first(a.name) === first(b.name)) pairs.push([a.id, b.id]);
    }
  }
  return pairs;
}

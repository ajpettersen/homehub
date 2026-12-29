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

/** A sign-in (HomeHub account) linked to a member, as the admin sees it in the preview. */
export interface MergeSignIn {
  clerkId: string;
  email: string | null;
  hasPassword: boolean;
  isAdmin: boolean;
  /** When this account last signed in (newest session), if ever since HomeHub's own sign-in. */
  lastSignIn: string | null;
  /** Signed in somewhere right now (a session that hasn't expired; they last 180 days). */
  hasLiveSession: boolean;
  /** The admin doing the merge. */
  isYou: boolean;
}
export interface MergeMember { id: number; name: string; role: string; color: string; linked: boolean; signIn: MergeSignIn | null }
export interface MergeMove { key: string; label: string; count: number }
export interface MergePlan {
  keep: MergeMember;
  drop: MergeMember;
  moves: MergeMove[];
  /** Why the merge can't run yet, in words for a parent. Empty when it can. */
  blockers: string[];
  /**
   * Both copies have their own sign-in: a member can only have one, so the
   * admin picks whose stays ("keep" or "drop"). The other sign-in is unlinked
   * (not deleted): it can still sign in, but isn't a family member any more.
   */
  needsSignInChoice: boolean;
  /** The sign-in that will be unlinked, with the choice made. */
  unlinks: MergeSignIn | null;
}

/**
 * A sign-in someone uses: it has a password and is signed in somewhere (an
 * unexpired session) or signed in within `ACTIVE_DAYS` days. Never unlinked
 * by a merge; only accounts that can't sign in, or are signed out, can be.
 */
export const ACTIVE_DAYS = 30;
export function isActiveSignIn(signIn: Pick<MergeSignIn, "hasPassword" | "lastSignIn" | "hasLiveSession">, now = Date.now()): boolean {
  if (!signIn.hasPassword) return false;
  return signIn.hasLiveSession || (!!signIn.lastSignIn && now - new Date(signIn.lastSignIn).getTime() < ACTIVE_DAYS * 24 * 60 * 60_000);
}

/** Whose sign-in stays on the kept member when both copies have one. */
export type SignInChoice = "keep" | "drop";
export interface MergeOptions { signIn?: SignInChoice; actorClerkId?: string }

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
  // Spend, Invest and Give (migration 0131): bucket entries move like wallet entries (their trigger allows a merge),
  // and Invest deposits and asks with them.
  { key: "walletBuckets", label: "Spend, Invest and Give", table: "wallet_bucket_entries", column: "member_id", scope: true },
  { key: "investLots", label: "Invest deposits", table: "wallet_invest_lots", column: "member_id", scope: true },
  { key: "screenSplits", label: "Wall-screen splits", table: "wallet_screen_splits", column: "member_id", scope: true },
  { key: "investAsks", label: "Asks to move Invest money", table: "wallet_invest_requests", column: "member_id", scope: true },
  // One bill per kid per year (migration 0146, which lets only a merge move or drop one). Both copies billed for a
  // year: the kept member's bill stays and the dropped copy's is dropped; the money it took stays taken (its wallet
  // row and entry move over above). Only one copy billed: that bill is (or stays) the kept member's, so the other
  // copy's earnings that year stay unbilled and are never billed later (the year has its bill). That only ever
  // taxes less, never twice; a parent can take the difference with "Add or take money".
  { key: "taxBills", label: "Yearly tax bills", table: "wallet_tax_bills", column: "member_id", sameAs: "tax_year", scope: true },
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
  // A taught voice moves with the person; if the kept copy has its own, the old copy's is dropped.
  { key: "wakeVoice", label: "Taught wall screen voice", table: "wake_voices", column: "family_member_id", sameAs: "household_id", scope: true },
  { key: "playlistTags", label: "Playlist tags", table: "spotify_playlist_tags", column: "family_member_id", sameAs: "playlist_id", scope: true },
  // A workout reminder setting moves with the person; if the kept copy has its own, the old copy's is dropped.
  { key: "workoutReminder", label: "Workout reminder", table: "workout_reminder_settings", column: "member_id", sameAs: "household_id", scope: true },
  // The couple's anniversary names both parents; a merged copy just moves to the kept one
  // (merging two copies that were both partners leaves the same id twice: loadAnniversary drops the repeat).
  { key: "anniversaryA", label: "Anniversary", table: "household_anniversaries", column: "partner_a_id", scope: true },
  { key: "anniversaryB", label: "Anniversary", table: "household_anniversaries", column: "partner_b_id", scope: true },
  // Phone alert switches move with the person the same way (migration 0121).
  { key: "parentAlerts", label: "Phone alert settings", table: "parent_alert_settings", column: "member_id", sameAs: "household_id", scope: true },
  // A photo avatar moves with the person; if the kept copy has its own, the old copy's is dropped (migration 0124).
  { key: "avatar", label: "Photo", table: "member_avatars", column: "family_member_id", sameAs: "household_id", scope: true },
  // Whose Hatch light (migration 0127): each light keeps one owner, so lights just move to the kept copy.
  { key: "hatchLights", label: "Hatch lights", table: "hatch_light_owners", column: "family_member_id", scope: true },
  // Home today (migration 0142): a day the kid stays home from school; if the kept copy is home that day too, the old copy's row is dropped.
  { key: "homeToday", label: "Home today", table: "kid_home_today", column: "family_member_id", sameAs: "on_date", scope: true },
  // Whose kids' maintenance job it is (migration 0147): each task keeps one, so it just moves to the kept copy.
  { key: "kidJobs", label: "Kids' home jobs", table: "maintenance_kid_jobs", column: "member_id", scope: true },
  // Personal bests at the gym (migration 0155): every score moves to the kept copy, so both copies' history counts
  // and the best is worked out again from all of it (scores are rows, never one best stored per kid).
  { key: "gymWorkoutLog", label: "Gym workouts done", table: "gym_kid_workout_log", column: "member_id", scope: true },
  { key: "exerciseScores", label: "Gym personal bests", table: "kid_exercise_scores", column: "member_id", scope: true },
  // Keep score choices per exercise: the kept copy's own choice wins where both have one for the same words.
  { key: "workoutWeights", label: "Logged gym weights", table: "workout_weights", column: "member_id", scope: true },
  // Who took part when each weight was logged: the kept copy counts once.
  { key: "workoutWeightSharers", label: "Gym weights shared with", table: "workout_weight_sharers", column: "member_id", sameAs: "weight_id" },
  { key: "exerciseScoreSettings", label: "Gym Keep score choices", table: "kid_exercise_score_settings", column: "member_id", sameAs: "exercise_key", scope: true },
];
const KNOWN = new Set(REFS.map(ref => `${ref.table}.${ref.column}`));

const ident = (name: string) => sql.raw(`"${name.replace(/"/g, "")}"`);

async function count(tx: any, query: ReturnType<typeof sql>): Promise<number> {
  const result = await tx.execute(query);
  return Number((result.rows[0] as { n: unknown }).n ?? 0);
}

/** REFS whose table exists (a newer table may wait for its migration, e.g. 0114). */
async function presentRefs(tx: any): Promise<Ref[]> {
  const result = await tx.execute(sql`SELECT t AS "table" FROM unnest(${`{${[...new Set(REFS.map(ref => ref.table))].join(",")}}`}::text[]) AS t WHERE to_regclass(t) IS NOT NULL`);
  const present = new Set((result.rows as Array<{ table: string }>).map(row => row.table));
  return REFS.filter(ref => present.has(ref.table));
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

async function loadMembers(tx: any, householdId: number, keepId: number, dropId: number, lock: boolean, actorClerkId?: string): Promise<{ keep: MergeMember; drop: MergeMember } | null> {
  const result = await tx.execute(sql`
    SELECT m.id, m.name, m.role, m.color
    FROM family_members m
    WHERE m.household_id = ${householdId} AND m.id IN (${keepId}, ${dropId})
    ${lock ? sql`FOR UPDATE OF m` : sql``}
  `);
  const rows = result.rows as Array<{ id: number; name: string; role: string; color: string }>;
  const keep = rows.find(row => Number(row.id) === keepId);
  const drop = rows.find(row => Number(row.id) === dropId);
  if (!keep || !drop) return null;
  // The household's sign-ins on either copy (one at most each: a unique index).
  const signIns = await tx.execute(sql`
    SELECT p.clerk_id, p.is_admin, p.linked_family_member_id AS member_id, c.email, c.password_hash IS NOT NULL AS has_password,
      (SELECT max(s.created_at) FROM user_sessions s WHERE s.clerk_id = p.clerk_id) AS last_sign_in,
      EXISTS (SELECT 1 FROM user_sessions s WHERE s.clerk_id = p.clerk_id AND s.expires_at > now()) AS has_live_session
    FROM user_profiles p LEFT JOIN user_credentials c ON c.clerk_id = p.clerk_id
    WHERE p.linked_family_member_id IN (${keepId}, ${dropId}) AND p.household_id = ${householdId}
    ${lock ? sql`FOR UPDATE OF p` : sql``}
  `);
  const byMember = new Map<number, MergeSignIn>();
  for (const row of signIns.rows as Array<{ clerk_id: string; is_admin: boolean; member_id: number; email: string | null; has_password: boolean; last_sign_in: Date | string | null; has_live_session: boolean }>) {
    byMember.set(Number(row.member_id), {
      clerkId: row.clerk_id,
      email: row.email ?? null,
      hasPassword: !!row.has_password,
      isAdmin: !!row.is_admin,
      lastSignIn: row.last_sign_in ? new Date(row.last_sign_in).toISOString() : null,
      hasLiveSession: !!row.has_live_session,
      isYou: !!actorClerkId && row.clerk_id === actorClerkId,
    });
  }
  const shape = (row: typeof keep): MergeMember => {
    const signIn = byMember.get(Number(row.id)) ?? null;
    return { id: Number(row.id), name: row.name, role: row.role, color: row.color, linked: !!signIn, signIn };
  };
  return { keep: shape(keep), drop: shape(drop) };
}

async function plan(tx: any, householdId: number, keepId: number, dropId: number, lock: boolean, options: MergeOptions = {}): Promise<MergePlan | null> {
  if (keepId === dropId) return null;
  const members = await loadMembers(tx, householdId, keepId, dropId, lock, options.actorClerkId);
  if (!members) return null;
  const { keep, drop } = members;
  const moves: MergeMove[] = [];
  for (const ref of await presentRefs(tx)) {
    const n = await count(tx, sql`SELECT count(*) AS n FROM ${ident(ref.table)} WHERE ${ident(ref.column)} = ${dropId}`);
    if (n > 0) moves.push({ key: ref.key, label: ref.label, count: n });
  }
  const calendar = await count(tx, sql`SELECT count(*) AS n FROM calendar_event_people WHERE household_id = ${householdId} AND ${dropId} = ANY(member_ids)`);
  if (calendar > 0) moves.push({ key: "calendar", label: "Calendar events they're on", count: calendar });

  const blockers: string[] = [];
  if (keep.role !== drop.role) blockers.push(`${keep.name} and ${drop.name} aren't the same kind of family member (${keep.role} and ${drop.role}).`);
  // Both have a sign-in: one stays with the kept member, the other is unlinked.
  const needsSignInChoice = !!keep.signIn && !!drop.signIn;
  const unlinks = needsSignInChoice && options.signIn
    ? (options.signIn === "keep" ? drop.signIn : keep.signIn)
    : null;
  if (needsSignInChoice) {
    // Two sign-ins only merge when it's one person twice ("AJ" / "AJ Pettersen"),
    // never two adults: that would hand one adult the other's private things.
    if (likelyDuplicates([keep, drop]).length === 0) {
      blockers.push(`${keep.name} and ${drop.name} each have their own sign-in and don't look like the same person, so they can't be merged.`);
    }
    if (unlinks?.isYou) blockers.push(`That would unlink your own sign-in. Keep yours, or ask the other adult to do the merge.`);
    // A sign-in someone really uses is never unlinked by a merge.
    if (unlinks && !unlinks.isYou && isActiveSignIn(unlinks)) {
      blockers.push(`The sign-in ${unlinks.email ?? "on that copy"} is still in use (signed in somewhere), so it isn't an old one. Keep that sign-in instead, or sign out of it on every device first.`);
    }
  }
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
  // With two sign-ins the choice above says what happens to them, not the list.
  const listed = needsSignInChoice ? moves.filter(move => move.key !== "signIn") : moves;
  return { keep, drop, moves: listed, blockers, needsSignInChoice, unlinks };
}

/** What merging would move, and anything stopping it. Null when the two aren't both in this household. */
export async function previewMemberMerge(householdId: number, keepId: number, dropId: number, runner: any = db, options: MergeOptions = {}): Promise<MergePlan | null> {
  return plan(runner, householdId, keepId, dropId, false, options);
}

export type MergeResult =
  | { status: "ok"; plan: MergePlan }
  | { status: "missing" }
  | { status: "blocked"; plan: MergePlan }
  | { status: "choose_sign_in"; plan: MergePlan };

/**
 * Moves everything from `dropId` to `keepId`, then deletes `dropId`. The kept
 * member keeps their own name and colour; a sign-in on the old copy moves
 * over. All or nothing.
 */
export async function mergeMembers(householdId: number, keepId: number, dropId: number, runner: any = db, options: MergeOptions = {}): Promise<MergeResult> {
  // `runner` lets tests run this inside their own rolled-back transaction (a savepoint here).
  return runner.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`merge-members:${householdId}`}))`);
    const found = await plan(tx, householdId, keepId, dropId, true, options);
    if (!found) return { status: "missing" } as const;
    if (found.blockers.length > 0) return { status: "blocked", plan: found } as const;
    if (found.needsSignInChoice && !found.unlinks) return { status: "choose_sign_in", plan: found } as const;

    // Both had a sign-in: unlink the one not chosen first (a member has one at
    // most), so the chosen one can move to, or stay on, the kept member.
    if (found.unlinks) {
      await tx.execute(sql`UPDATE user_profiles SET linked_family_member_id = NULL
        WHERE clerk_id = ${found.unlinks.clerkId} AND household_id = ${householdId} AND linked_family_member_id IN (${keepId}, ${dropId})`);
    }

    // Lets the wallet trigger allow moving entries between these two only (migration 0072).
    await tx.execute(sql`SELECT set_config('homehub.member_merge', ${`${dropId}>${keepId}`}, true)`);
    for (const ref of await presentRefs(tx)) {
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

const TABLE_WORDS: Record<string, string> = Object.fromEntries(REFS.map(ref => [ref.table, ref.label.toLowerCase()]));

/**
 * A failed merge in words for a parent (nothing was changed: it all rolls
 * back). Names a kind of record, never its contents.
 */
export function explainMergeError(err: unknown, keepName: string, dropName: string): string {
  const e = err as { code?: string; table?: string; message?: string; cause?: { code?: string; table?: string; message?: string } };
  const code = e?.code ?? e?.cause?.code;
  const table = e?.table ?? e?.cause?.table;
  const message = String(e?.message ?? e?.cause?.message ?? "");
  const words = (name?: string) => (name && TABLE_WORDS[name]) || (name ? name.replace(/_/g, " ") : "records");
  if (code === "23505") return `${keepName} and ${dropName} both have the same ${words(table)} entry, and HomeHub can't keep two. Remove one of them, then merge again. Nothing was changed.`;
  const leftover = /MEMBER_MERGE_LEFTOVER:([\w."]+)/.exec(message);
  if (leftover) return `${dropName} still has ${words(leftover[1].replace(/"/g, ""))} that couldn't be moved, so nothing was changed.`;
  if (code === "P0001" || /immutable/i.test(message)) return `${dropName}'s wallet entries couldn't be moved (HomeHub's database update 0072 may be missing). Nothing was changed.`;
  return "The merge didn't finish, so nothing was changed. Try again; if it keeps failing, the server log says why.";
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

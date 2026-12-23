// Merging duplicate family members and linking sign-ins to the member already
// there, against a real Postgres. Everything runs inside one transaction that
// is rolled back, so the database the test points at is left untouched (the
// wallet trigger from migration 0032 is created inside it too, if missing).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { explainMergeError, isActiveSignIn, mergeMembers, previewMemberMerge, likelyDuplicates } from "../src/lib/memberMerge";
import { findParentToLink, hasParentNamedLike, matchParent, parentHeldByDeadSignIn } from "../src/lib/memberLinking";

class Rollback extends Error {}

// Which existing parent a sign-in is.
const parents = [{ id: 19, name: "AJ" }, { id: 20, name: "Emily" }];
assert.equal(matchParent(parents, "AJ Pettersen")?.id, 19);
assert.equal(matchParent(parents, "emily pettersen")?.id, 20);
assert.equal(matchParent(parents, "Émily")?.id, 20);
assert.equal(matchParent(parents, "Grandma Jo"), null);
assert.equal(matchParent([{ id: 1, name: "Sam Lee" }, { id: 2, name: "Sam Park" }], "Sam Smith"), null, "two Sams: nobody guessed");
assert.equal(matchParent([{ id: 1, name: "Sam Lee" }, { id: 2, name: "Sam Park" }], "Sam Park")?.id, 2, "full name decides");
assert.equal(matchParent(parents, ""), null);
assert.deepEqual(likelyDuplicates([
  { id: 19, name: "AJ", role: "parent" }, { id: 22, name: "AJ Pettersen", role: "parent" },
  { id: 20, name: "Emily", role: "parent" }, { id: 23, name: "Emily Pettersen", role: "parent" },
  { id: 17, name: "Brody", role: "child" },
]), [[19, 22], [20, 23]]);

const migrations = path.resolve(process.cwd(), "../../lib/db/migrations");
const trigger0032 = (await readFile(path.join(migrations, "0032_paid_chores_wallets.sql"), "utf8"))
  .match(/DROP TRIGGER IF EXISTS wallet_transactions_immutable[\s\S]*?prevent_wallet_transaction_mutation\(\);/)?.[0];
const function0072 = (await readFile(path.join(migrations, "0072_member_merge_and_family_color.sql"), "utf8"))
  .match(/CREATE OR REPLACE FUNCTION prevent_wallet_transaction_mutation\(\)[\s\S]*?\$\$;/)?.[0];
// The yearly tax bills table and its guard (0146), made inside the rolled-back
// transaction when the database doesn't have them yet.
const bills0146 = (await readFile(path.join(migrations, "0146_wallet_taxes.sql"), "utf8"))
  .match(/CREATE TABLE IF NOT EXISTS "wallet_tax_bills"[\s\S]*?EXECUTE FUNCTION prevent_wallet_tax_bill_change\(\);/)?.[0];
assert.ok(trigger0032 && function0072 && bills0146, "migration text found");

const tag = crypto.randomUUID().slice(0, 8);
const one = async (tx: any, query: ReturnType<typeof sql>) => (await tx.execute(query)).rows[0] as Record<string, any>;
const n = async (tx: any, query: ReturnType<typeof sql>) => Number((await one(tx, query)).n);

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(function0072!));
    await tx.execute(sql.raw(trigger0032!));

    const { id: household } = await one(tx, sql`INSERT INTO households (name) VALUES (${`merge test ${tag}`}) RETURNING id`);
    const { id: property } = await one(tx, sql`INSERT INTO properties (household_id, name, type, icon) VALUES (${household}, 'Home', 'house', 'home') RETURNING id`);
    const member = async (name: string, role: string) => Number((await one(tx, sql`
      INSERT INTO family_members (household_id, name, role, color, avatar_initials) VALUES (${household}, ${name}, ${role}, '#4A90D9', ${name[0]}) RETURNING id`)).id);
    const aj = await member("AJ", "parent");
    const emily = await member("Emily", "parent");
    const kid = await member("Brody", "child");

    // A sign-in for "AJ Pettersen" links to the "AJ" who is already there.
    assert.equal(await findParentToLink(tx, household, "AJ Pettersen"), aj);
    const ajCopy = await member("AJ Pettersen", "parent");
    await tx.execute(sql`INSERT INTO user_profiles (clerk_id, role, is_admin, household_id, linked_family_member_id) VALUES (${`hh_test_${tag}`}, 'family', true, ${household}, ${ajCopy})`);
    assert.equal(await findParentToLink(tx, household, "AJ Pettersen"), aj, "the copy is taken by a sign-in, the original isn't");
    assert.equal(await findParentToLink(tx, household, "Emily Pettersen"), emily);

    // History on the copy, in every kind of table.
    const { id: chore } = await one(tx, sql`INSERT INTO chores (title, property_id, assignee_id) VALUES ('Trash', ${property}, ${ajCopy}) RETURNING id`);
    await tx.execute(sql`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by) VALUES (${household}, ${ajCopy}, 5, 'adjustment', 'test', 'test')`);
    await tx.execute(sql`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (${household}, ${ajCopy}, 250, 'manual_credit', 'test', 'test')`);
    await tx.execute(sql`INSERT INTO grocery_requests (household_id, member_id, text) VALUES (${household}, ${ajCopy}, 'Milk')`);
    await tx.execute(sql`INSERT INTO kiosk_reminders (household_id, title, time, days, family_member_id) VALUES (${household}, 'Call', '09:00', 2, ${ajCopy})`);
    await tx.execute(sql`INSERT INTO spotify_playlist_tags (household_id, playlist_id, family_member_id) VALUES (${household}, 'p1', ${ajCopy}), (${household}, 'p1', ${aj}), (${household}, 'p2', ${ajCopy})`);
    const { id: workout } = await one(tx, sql`INSERT INTO workouts (member_id, title, workout_date) VALUES (${ajCopy}, 'Run', '2026-12-01') RETURNING id`);
    await tx.execute(sql`INSERT INTO workout_participants (workout_id, member_id) VALUES (${workout}, ${ajCopy}), (${workout}, ${aj})`);
    await tx.execute(sql`INSERT INTO calendar_event_people (household_id, event_key, member_ids, assigned_by) VALUES
      (${household}, ${`k1${tag}`}, ARRAY[${ajCopy}, ${kid}]::int[], 'ai'),
      (${household}, ${`k2${tag}`}, ARRAY[${aj}, ${ajCopy}]::int[], 'parent')`);

    // Wallet entries still can't be edited outside a merge.
    await assert.rejects(
      tx.transaction(async inner => { await inner.execute(sql`UPDATE wallet_transactions SET member_id = ${aj} WHERE member_id = ${ajCopy}`); }),
      (err: any) => /immutable/.test(`${err?.message} ${err?.cause?.message}`),
    );

    // Blockers: different kinds of member, and two sign-ins.
    assert.match((await previewMemberMerge(household, aj, kid, tx))!.blockers.join(" "), /aren't the same kind/);
    await tx.execute(sql`INSERT INTO user_profiles (clerk_id, role, household_id, linked_family_member_id) VALUES (${`hh_test2_${tag}`}, 'family', ${household}, ${emily})`);
    const both = await mergeMembers(household, emily, ajCopy, tx, { signIn: "keep" });
    assert.equal(both.status, "blocked", "two different adults with sign-ins never merge");
    assert.match((both as { plan: { blockers: string[] } }).plan.blockers.join(" "), /don't look like the same person/);
    assert.equal(await previewMemberMerge(household, aj, aj, tx), null);
    assert.equal(await previewMemberMerge(household + 1_000_000, aj, ajCopy, tx), null, "another household's ids");

    // The preview counts what moves.
    const preview = (await previewMemberMerge(household, aj, ajCopy, tx))!;
    assert.deepEqual(preview.blockers, []);
    const moved = Object.fromEntries(preview.moves.map(move => [move.key, move.count]));
    assert.deepEqual(moved, {
      signIn: 1, chores: 1, points: 1, wallet: 1, groceryRequests: 1, reminders: 1, workouts: 1,
      workoutParticipants: 1, playlistTags: 2, calendar: 2,
    });

    // Merge: everything is the original's now, and the copy is gone.
    const result = await mergeMembers(household, aj, ajCopy, tx);
    assert.equal(result.status, "ok");
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM family_members WHERE id = ${ajCopy}`), 0);
    assert.equal((await one(tx, sql`SELECT linked_family_member_id AS id FROM user_profiles WHERE clerk_id = ${`hh_test_${tag}`}`)).id, aj, "the sign-in moved");
    assert.equal((await one(tx, sql`SELECT assignee_id AS id FROM chores WHERE id = ${chore}`)).id, aj);
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM point_transactions WHERE member_id = ${aj}`), 1, "points kept, not cascaded away");
    assert.equal(await n(tx, sql`SELECT sum(amount_cents) AS n FROM wallet_transactions WHERE member_id = ${aj}`), 250, "wallet kept");
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM grocery_requests WHERE member_id = ${aj}`), 1);
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM kiosk_reminders WHERE family_member_id = ${aj}`), 1);
    assert.deepEqual((await tx.execute(sql`SELECT playlist_id FROM spotify_playlist_tags WHERE household_id = ${household} ORDER BY 1`)).rows.map((r: any) => r.playlist_id), ["p1", "p2"]);
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM workout_participants WHERE workout_id = ${workout}`), 1);
    assert.equal((await one(tx, sql`SELECT member_id AS id FROM workouts WHERE id = ${workout}`)).id, aj);
    const calendar = (await tx.execute(sql`SELECT event_key, member_ids FROM calendar_event_people WHERE household_id = ${household} ORDER BY event_key`)).rows as Array<{ member_ids: number[] }>;
    assert.deepEqual(calendar.map(row => row.member_ids), [[aj, kid].sort((a, b) => a - b), [aj]]);

    // Production's shape: both copies of Emily have a sign-in (hers, and an old
    // one), and history on both. The admin (AJ) keeps Emily with her own sign-in.
    const emilyCopy = await member("Emily Pettersen", "parent");
    const herSignIn = `hh_test2_${tag}`;
    const oldSignIn = `user_test_old_${tag}`;
    await tx.execute(sql`INSERT INTO user_credentials (clerk_id, email, password_hash) VALUES (${herSignIn}, ${`emily-${tag}@example.test`}, 'x')`);
    await tx.execute(sql`INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES (${`t-${tag}`}, ${herSignIn}, now() + interval '1 day')`);
    await tx.execute(sql`INSERT INTO user_profiles (clerk_id, role, household_id, linked_family_member_id) VALUES (${oldSignIn}, 'family', ${household}, ${emilyCopy})`);
    const { id: mealPlan } = await one(tx, sql`INSERT INTO meal_plans (property_id, week_start, day_of_week, meal_type, meal) VALUES (${property}, '2026-12-07', 1, 'dinner', 'Tacos') RETURNING id`);
    await tx.execute(sql`INSERT INTO meal_ratings (meal_plan_id, member_id, rating) VALUES (${mealPlan}, ${emily}, 'love'), (${mealPlan}, ${emilyCopy}, 'ok')`);
    await tx.execute(sql`INSERT INTO chores (title, property_id, assignee_id) VALUES ('Dishes', ${property}, ${emily}), ('Laundry', ${property}, ${emilyCopy})`);
    await tx.execute(sql`INSERT INTO calendar_event_people (household_id, event_key, member_ids, assigned_by) VALUES (${household}, ${`k3${tag}`}, ARRAY[${emily}, ${emilyCopy}, ${kid}]::int[], 'ai')`);

    const asAdmin = { actorClerkId: `hh_test_${tag}` };
    const unchosen = (await previewMemberMerge(household, emily, emilyCopy, tx, asAdmin))!;
    assert.equal(unchosen.needsSignInChoice, true);
    assert.deepEqual(unchosen.blockers, [], "two sign-ins no longer block");
    assert.equal(unchosen.keep.signIn?.email, `emily-${tag}@example.test`);
    assert.ok(unchosen.keep.signIn?.lastSignIn, "when her sign-in was last used");
    assert.equal(unchosen.drop.signIn?.hasPassword, false);
    assert.equal((await mergeMembers(household, emily, emilyCopy, tx, asAdmin)).status, "choose_sign_in");
    // Emily herself can't unlink her own sign-in by keeping the old one.
    const own = (await previewMemberMerge(household, emily, emilyCopy, tx, { actorClerkId: herSignIn, signIn: "drop" }))!;
    assert.match(own.blockers.join(" "), /your own sign-in/);
    // Nor can the admin unlink her sign-in: it's in use (a password, signed in today).
    const active = (await previewMemberMerge(household, emily, emilyCopy, tx, { ...asAdmin, signIn: "drop" }))!;
    assert.match(active.blockers.join(" "), /isn't an old one/);

    const chosen = await mergeMembers(household, emily, emilyCopy, tx, { ...asAdmin, signIn: "keep" });
    assert.equal(chosen.status, "ok");
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM family_members WHERE id = ${emilyCopy}`), 0, "the copy is gone");
    assert.equal((await one(tx, sql`SELECT linked_family_member_id AS id FROM user_profiles WHERE clerk_id = ${herSignIn}`)).id, emily, "her sign-in stays");
    assert.equal((await one(tx, sql`SELECT linked_family_member_id AS id FROM user_profiles WHERE clerk_id = ${oldSignIn}`)).id, null, "the old sign-in is unlinked, not deleted");
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM chores WHERE assignee_id = ${emily}`), 2);
    assert.equal(await n(tx, sql`SELECT count(*) AS n FROM meal_ratings WHERE meal_plan_id = ${mealPlan}`), 1, "one rating per meal: hers kept");
    assert.deepEqual((await one(tx, sql`SELECT member_ids FROM calendar_event_people WHERE event_key = ${`k3${tag}`}`)).member_ids, [emily, kid].sort((a, b) => a - b));

    // Signing in again with the unlinked account never makes a third Emily.
    assert.equal(await findParentToLink(tx, household, "Emily Pettersen"), null);
    assert.equal(await hasParentNamedLike(tx, household, "Emily Pettersen"), true, "ensureBootstrapAdult stays unlinked instead of creating");
    assert.equal(await hasParentNamedLike(tx, household, "Grandma Jo"), false);

    // The other way round: keep the copy's sign-in on the person kept.
    const ajAgain = await member("AJ P", "parent");
    const newer = `hh_test3_${tag}`;
    await tx.execute(sql`INSERT INTO user_profiles (clerk_id, role, household_id, linked_family_member_id) VALUES (${newer}, 'family', ${household}, ${ajAgain})`);
    const flipped = await mergeMembers(household, aj, ajAgain, tx, { actorClerkId: newer, signIn: "drop" });
    assert.equal(flipped.status, "ok");
    assert.equal((await one(tx, sql`SELECT linked_family_member_id AS id FROM user_profiles WHERE clerk_id = ${newer}`)).id, aj);
    assert.equal((await one(tx, sql`SELECT linked_family_member_id AS id FROM user_profiles WHERE clerk_id = ${`hh_test_${tag}`}`)).id, null);

    // The owner's parent held by a dead sign-in is taken over, not copied; one in use isn't.
    const joe = await member("Joe", "parent");
    const deadSignIn = `user_test_dead_${tag}`;
    await tx.execute(sql`INSERT INTO user_profiles (clerk_id, role, household_id, linked_family_member_id) VALUES (${deadSignIn}, 'family', ${household}, ${joe})`);
    assert.deepEqual(await parentHeldByDeadSignIn(tx, household, "Joe Smith"), { memberId: joe, clerkId: deadSignIn });
    await tx.execute(sql`INSERT INTO user_credentials (clerk_id, email, password_hash) VALUES (${deadSignIn}, ${`joe-${tag}@example.test`}, 'x')`);
    await tx.execute(sql`INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES (${`tj-${tag}`}, ${deadSignIn}, now() + interval '1 day')`);
    assert.equal(await parentHeldByDeadSignIn(tx, household, "Joe Smith"), null, "an account someone uses keeps its parent");
    // Signed in long ago but still signed in (sessions last 180 days): still in use.
    await tx.execute(sql`UPDATE user_sessions SET created_at = now() - interval '120 days' WHERE clerk_id = ${deadSignIn}`);
    assert.equal(await parentHeldByDeadSignIn(tx, household, "Joe Smith"), null, "a live old session still counts");
    await tx.execute(sql`UPDATE user_sessions SET expires_at = now() - interval '1 day' WHERE clerk_id = ${deadSignIn}`);
    assert.deepEqual(await parentHeldByDeadSignIn(tx, household, "Joe Smith"), { memberId: joe, clerkId: deadSignIn }, "signed out everywhere and quiet for 90 days");

    const longAgo = new Date(Date.now() - 60 * 86_400_000).toISOString();
    assert.equal(isActiveSignIn({ hasPassword: true, lastSignIn: longAgo, hasLiveSession: true }), true, "signed in 60 days ago, still signed in: in use");
    assert.equal(isActiveSignIn({ hasPassword: true, lastSignIn: longAgo, hasLiveSession: false }), false);
    assert.equal(isActiveSignIn({ hasPassword: false, lastSignIn: new Date().toISOString(), hasLiveSession: true }), false, "no password: can't sign in");

    // Yearly tax bills (0146): one per kid per year and kept as written, so
    // only a merge moves one. Both copies billed for 2027: the kept kid's
    // stays. Only the copy billed for 2028: it moves over.
    await tx.execute(sql.raw(bills0146!));
    const kidCopy = await member("Brody P", "child");
    await tx.execute(sql`INSERT INTO wallet_tax_bills (household_id, member_id, tax_year, earned_cents, donated_cents, taxable_cents, rate_pct, bill_cents) VALUES
      (${household}, ${kid}, 2027, 100, 100, 0, 25, 0), (${household}, ${kidCopy}, 2027, 200, 200, 0, 25, 0), (${household}, ${kidCopy}, 2028, 300, 300, 0, 25, 0)`);
    await assert.rejects(
      tx.transaction(async inner => { await inner.execute(sql`UPDATE wallet_tax_bills SET member_id = ${kid} WHERE member_id = ${kidCopy} AND tax_year = 2028`); }),
      (err: any) => /yearly tax bills are kept/.test(`${err?.message} ${err?.cause?.message}`),
      "not outside a merge",
    );
    assert.equal((await previewMemberMerge(household, kid, kidCopy, tx))!.moves.find(move => move.key === "taxBills")?.count, 2);
    assert.equal((await mergeMembers(household, kid, kidCopy, tx)).status, "ok");
    const kidBills = (await tx.execute(sql`SELECT tax_year, earned_cents FROM wallet_tax_bills WHERE member_id = ${kid} ORDER BY tax_year`)).rows as Array<{ tax_year: number; earned_cents: number }>;
    assert.deepEqual(kidBills.map(row => [Number(row.tax_year), Number(row.earned_cents)]), [[2027, 100], [2028, 300]], "the kept kid's own 2027 bill, the copy's 2028 bill");

    // Failures say what blocked, never "something went wrong".
    assert.match(explainMergeError(Object.assign(new Error("dup"), { code: "23505", table: "meal_ratings" }), "AJ", "AJ P"), /same meal ratings entry/);
    assert.match(explainMergeError(new Error("MEMBER_MERGE_LEFTOVER:some_table"), "AJ", "AJ P"), /still has some table/);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("member merge tests passed");

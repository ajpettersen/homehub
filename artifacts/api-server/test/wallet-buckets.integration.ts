// Spend, Invest and Give (lib/walletBuckets.ts, migration 0131) against a real
// Postgres: everything runs inside one transaction, in a throwaway schema, and
// is rolled back at the end, so the database the test points at is untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool, rewardRequestsTable, rewardsTable } from "@workspace/db";
import { adjustPoints, balanceOf, setCentsPerPoint } from "../src/lib/chorePoints";
import {
  askToSpend,
  balancesFor,
  convertStarsAuto,
  decideInvestAsk,
  donateFromGive,
  kidHistory,
  kidsBuckets,
  moveFromSpend,
  moveInvestToSpend,
  moveReady,
  payInterestDue,
  recordManual,
  INTEREST_CEILING_CENTS,
  saveBucketSettings,
  settleScreenMatches,
  splitMoney,
  undoScreenSplit,
  checkWallMoveRule,
  movedAtWallRecently,
  saveWallMoveRule,
  wallMoveRule,
} from "../src/lib/walletBuckets";
import { moveAtWall } from "../src/lib/kioskMoneyMove";
import { checkExitPin, clearExitPinMisses, exitPinLocked } from "../src/lib/kioskExitPin";
import { hashPassword } from "../src/lib/passwords";
import { BUCKET_DEFAULTS } from "../src/lib/walletBucketMath";
import { matchSoonAt, settleMatchSoon } from "../src/lib/walletBucketJob";

class Rollback extends Error {}

const DAY = 24 * 60 * 60 * 1000;
const migrations = await Promise.all([
  "0058_chore_points.sql",
  "0064_kids_requests_and_points_cash.sql",
  "0093_kid_routines.sql",
  "0131_wallet_buckets.sql",
].map(name => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8")));
const moveMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0132_move_from_spend.sql"), "utf8");
const schemaName = `buckets_test_${crypto.randomUUID().replaceAll("-", "")}`;

async function rejects(tx: { transaction: typeof db.transaction }, statement: string, why: string) {
  // A savepoint, so the failure doesn't abort the test's transaction.
  await assert.rejects(tx.transaction(async inner => { await inner.execute(sql.raw(statement)); }), undefined, why);
}

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE properties (id serial PRIMARY KEY, household_id integer);
      CREATE TABLE family_members (
        id serial PRIMARY KEY,
        household_id integer NOT NULL REFERENCES households(id),
        name text NOT NULL,
        role text NOT NULL,
        color text NOT NULL DEFAULT '#000',
        birth_date date,
        CONSTRAINT family_members_id_household_key UNIQUE (id, household_id)
      );
      CREATE TABLE chores (id serial PRIMARY KEY, title text NOT NULL DEFAULT 'x', property_id integer);
      CREATE TABLE wallet_transactions (
        id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL,
        chore_id integer, occurrence_key text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT wallet_transactions_member_household_fk FOREIGN KEY (member_id, household_id)
          REFERENCES family_members(id, household_id) ON DELETE CASCADE
      );
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Sam', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Ava', 'child');
      -- Sam had $12.50 before buckets; Ava had nothing.
      INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by)
        VALUES (1, 1, 1500, 'manual_credit', 'Allowance', 'p'), (1, 1, -250, 'manual_debit', 'Candy', 'p');
    `));
    for (const migration of migrations) await tx.execute(sql.raw(migration));
    // Safe to run twice: the opening balance isn't put in again.
    await tx.execute(sql.raw(migrations[3]));

    const H = 1;
    const SAM = 1;
    const AVA = 4;
    const OTHER = 3;
    const by = "parent";
    const t0 = new Date();
    const later = (days: number) => new Date(t0.getTime() + days * DAY);
    const sam = async () => (await balancesFor(tx, H, [SAM])).get(SAM)!;

    // ── Existing balances land in Spend ───────────────────────────────────
    assert.deepEqual(await sam(), { total: 1250, spend: 1250, invest: 0, give: 0, toSplit: 0 }, "the old balance is Spend");
    const openings = await tx.execute(sql`SELECT count(*)::int AS n FROM wallet_bucket_entries WHERE kind = 'opening'`);
    assert.equal((openings.rows[0] as { n: number }).n, 1, "one opening, even after running the migration twice");

    // New money comes in to To split, the old ways (no bucket entry).
    const credit = await recordManual(tx, { householdId: H, memberId: SAM, amountCents: 2000, type: "manual_credit", description: "Birthday", bucket: "split", createdBy: by });
    assert.equal(credit.kind, "ok");
    assert.equal((await sam()).toSplit, 2000);

    // ── Splitting ─────────────────────────────────────────────────────────
    assert.equal((await splitMoney(tx, { householdId: H, memberId: SAM, split: { spend: 1500, invest: 600 }, createdBy: by })).kind, "invalid", "more than To split");
    assert.equal((await splitMoney(tx, { householdId: H, memberId: SAM, split: { spend: -100, invest: 200 }, createdBy: by })).kind, "invalid", "negative");
    assert.equal((await splitMoney(tx, { householdId: H, memberId: SAM, split: { spend: 1.5 }, createdBy: by })).kind, "invalid", "fractions of a cent");
    assert.equal((await splitMoney(tx, { householdId: H, memberId: SAM, split: {}, createdBy: by })).kind, "invalid", "nothing");
    assert.equal((await splitMoney(tx, { householdId: H, memberId: OTHER, split: { spend: 1 }, createdBy: by })).kind, "missing", "another household's kid");
    assert.equal((await splitMoney(tx, { householdId: H, memberId: 2, split: { spend: 1 }, createdBy: by })).kind, "missing", "a parent has no buckets");
    const split = await splitMoney(tx, { householdId: H, memberId: SAM, split: { spend: 500, invest: 1000, give: 500 }, createdBy: by });
    assert.deepEqual(split, { kind: "ok", split: { spend: 500, invest: 1000, give: 500 }, match: 500, total: 2000, splitId: null, matchPending: false }, "an app split is matched at once");
    assert.deepEqual(await sam(), { total: 3750, spend: 1750, invest: 1000, give: 1000, toSplit: 0 }, "Give got the 100% match; sums add up");

    // ── Give never leaves except as a donation ────────────────────────────
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 1, 'give', -100, 'split', 'x')`, "a negative split out of Give");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 1, 'give', -100, 'to_spend', 'x')`, "Give to Spend");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 1, 'give', -100, 'manual', 'x')`, "a manual take from Give");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by) VALUES (1, 1, 'give', -100, 'donation', ${credit.kind === "ok" ? credit.row.id : 0}, 'x')`, "a donation linked to a wallet row that isn't one");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, -5000, 'donation', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by) SELECT 1, 1, 'give', -5000, 'donation', id, 'x' FROM w`, "Give below zero");
    await rejects(tx, `UPDATE wallet_bucket_entries SET amount_cents = 1 WHERE bucket = 'give'`, "entries never change");
    await rejects(tx, `DELETE FROM wallet_bucket_entries WHERE bucket = 'give'`, "entries are never deleted");
    await rejects(tx, `INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, 100, 'donation', 'x', 'x')`, "a donation is money going out");
    assert.equal((await donateFromGive(tx, { householdId: H, memberId: SAM, cents: 1001, to: "Food shelf", createdBy: by })).kind, "notEnough");
    assert.equal((await donateFromGive(tx, { householdId: H, memberId: SAM, cents: 100, to: "see www.example.com", createdBy: by })).kind, "invalid", "plain words only");
    assert.equal((await donateFromGive(tx, { householdId: H, memberId: SAM, cents: 100, to: "", createdBy: by })).kind, "invalid", "say to whom");
    assert.deepEqual(await donateFromGive(tx, { householdId: H, memberId: SAM, cents: 400, to: "Food shelf", createdBy: by }), { kind: "ok", cents: 400, to: "Food shelf" }, "the cleaned words come back for Activity");
    assert.equal((await sam()).give, 600, "the match was never matched again");
    assert.equal((await sam()).total, 3350, "a donation leaves the wallet");
    // A parent's take from the wallet can't come out of Give: only To split or Spend, and no more than is there.
    assert.equal((await recordManual(tx, { householdId: H, memberId: SAM, amountCents: -2000, type: "manual_debit", description: "Toy", bucket: "spend", createdBy: by })).kind, "notEnough");
    assert.equal((await recordManual(tx, { householdId: H, memberId: SAM, amountCents: -250, type: "manual_debit", description: "Toy", bucket: "spend", createdBy: by })).kind, "ok");
    assert.equal((await sam()).spend, 1500);
    // Nor can a negative adjustment (or a debit) push To split below zero.
    assert.deepEqual(await recordManual(tx, { householdId: H, memberId: SAM, amountCents: -1, type: "adjustment", description: "Fix", bucket: "split", createdBy: by }), { kind: "notEnough", available: 0 }, "To split is empty");
    assert.equal((await recordManual(tx, { householdId: H, memberId: SAM, amountCents: -5000, type: "adjustment", description: "Fix", bucket: "spend", createdBy: by })).kind, "notEnough", "nor Spend below zero");
    assert.equal((await sam()).toSplit, 0);

    // ── Invest: locked, compounding, paid once per mark ───────────────────
    assert.deepEqual(await moveInvestToSpend(tx, { householdId: H, memberId: SAM, cents: 100, createdBy: by, now: later(10) }), { kind: "notEnough", unlocked: 0 }, "locked for 30 days");
    assert.equal((await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 100, source: "screen", now: later(10) })).kind, "notEnough", "can't even ask while locked");
    assert.deepEqual(await payInterestDue(tx, later(29)), [], "nothing before the first mark");
    const paid = await payInterestDue(tx, later(65));
    assert.deepEqual(paid, [{ householdId: H, memberId: SAM, cents: 210 }], "10% at day 30 ($1), then 10% of $11 at day 60 ($1.10)");
    assert.deepEqual(await payInterestDue(tx, later(65)), [], "a second run pays nothing");
    assert.deepEqual(await payInterestDue(tx, later(66)), [], "a second server pays nothing either");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, 100, 'interest', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT 1, 1, 'invest', 100, 'interest', (SELECT id FROM wallet_invest_lots LIMIT 1), 1, id, 'x' FROM w`, "the same mark can't be paid twice");
    assert.equal((await sam()).invest, 1210);
    // Rounded down to the cent: Ava's 5 cents earn nothing at 10%.
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: 5, type: "manual_credit", description: "Found", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: AVA, split: { invest: 5 }, createdBy: by });
    assert.deepEqual(await payInterestDue(tx, later(31)), [], "half a cent rounds down to nothing");

    // The database refuses money leaving a lot that's still locked.
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, created_by)
      SELECT 1, 1, 'invest', -1, 'to_spend', id, 'x' FROM wallet_invest_lots WHERE member_id = 1 LIMIT 1`, "a locked lot");
    // From here on the test acts 65 days later; the database's clock can't
    // move, so Sam's lots are marked unlocked by hand (test schema only).
    await tx.execute(sql.raw(`ALTER TABLE wallet_invest_lots DROP CONSTRAINT wallet_invest_lots_unlock_after_deposit;
      UPDATE wallet_invest_lots SET unlocks_at = now() - interval '1 second' WHERE member_id = 1`));

    // ── Asking and moving to Spend ────────────────────────────────────────
    const now = later(65);
    const [view] = (await kidsBuckets(tx, H, now)).filter(kid => kid.memberId === SAM);
    assert.equal(view.invest.unlocked, 1210);
    assert.equal(view.invest.askable, 1210);
    const ask = await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 1000, source: "screen", now });
    assert.equal(ask.kind, "ok");
    assert.deepEqual(await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 300, source: "screen", now }), { kind: "notEnough", askable: 210 }, "the first ask holds its money");
    assert.equal((await sam()).invest, 1210, "asking moves nothing");
    assert.equal((await kidsBuckets(tx, H, now)).find(kid => kid.memberId === SAM)!.askedCents, 1000);
    const approved = await decideInvestAsk(tx, { householdId: H, requestId: ask.kind === "ok" ? ask.id : 0, approve: true, decidedBy: by, now });
    assert.equal(approved.kind, "ok");
    assert.equal((await decideInvestAsk(tx, { householdId: H, requestId: ask.kind === "ok" ? ask.id : 0, approve: true, decidedBy: by, now })).kind, "notPending", "approved once");
    assert.equal((await decideInvestAsk(tx, { householdId: 2, requestId: ask.kind === "ok" ? ask.id : 0, approve: true, decidedBy: by, now })).kind, "missing", "another household can't decide it");
    assert.deepEqual({ spend: (await sam()).spend, invest: (await sam()).invest }, { spend: 2500, invest: 210 });
    const declined = await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 100, source: "app", now });
    await decideInvestAsk(tx, { householdId: H, requestId: declined.kind === "ok" ? declined.id : 0, approve: false, decidedBy: by, now });
    assert.equal((await sam()).invest, 210, "a declined ask moves nothing");
    // Taking money out lowers what later marks pay on: day 90 pays 10% of $2.10.
    assert.deepEqual(await payInterestDue(tx, later(95)), [{ householdId: H, memberId: SAM, cents: 21 }]);
    assert.equal((await moveInvestToSpend(tx, { householdId: H, memberId: SAM, cents: 1000, createdBy: by, now: later(95) })).kind, "notEnough");
    assert.equal((await moveInvestToSpend(tx, { householdId: H, memberId: SAM, cents: 231, createdBy: by, now: later(95) })).kind, "ok");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, created_by)
      SELECT 1, 1, 'invest', -1, 'to_spend', id, 'x' FROM wallet_invest_lots WHERE member_id = 1 LIMIT 1`, "a lot can't go below zero");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, created_by)
      SELECT 1, 1, 'invest', 5, 'split', id, 'x' FROM wallet_invest_lots WHERE member_id = 4 LIMIT 1`, "another kid's lot");

    const totals = await sam();
    assert.equal(totals.total, totals.spend + totals.invest + totals.give + totals.toSplit, "the buckets always add up to the wallet");
    const history = await kidHistory(tx, H, SAM);
    assert.ok(history.some(line => line.text === "Donated to Food shelf" && line.bucket === "give"));
    assert.ok(history.some(line => line.text === "Matched by Mom & Dad"));

    // ── Stars into money automatically ────────────────────────────────────
    await adjustPoints(tx, { householdId: H, memberId: AVA, points: 250, note: "Great week", createdBy: by });
    const [reward] = await tx.insert(rewardsTable).values({ householdId: H, title: "Movie", cost: 60, createdBy: by }).returning();
    await tx.insert(rewardRequestsTable).values({ householdId: H, memberId: AVA, rewardId: reward.id, title: "Movie", cost: 60, status: "pending", source: "screen" });
    assert.deepEqual(await convertStarsAuto(tx), [], "off until a parent sets a level");
    await saveBucketSettings(tx, H, { ...BUCKET_DEFAULTS, starsEvery: 100 }, by);
    assert.deepEqual(await convertStarsAuto(tx), [], "and stars have a dollar value");
    await setCentsPerPoint(tx, H, 10, by);
    const avaBefore = (await balancesFor(tx, H, [AVA])).get(AVA)!.toSplit;
    assert.deepEqual(await convertStarsAuto(tx), [{ householdId: H, memberId: AVA, points: 100, cents: 1000 }], "190 stars can be spent (60 held): one step of 100");
    assert.deepEqual(await convertStarsAuto(tx), [], "exactly once: 90 left is under the level");
    assert.deepEqual(await convertStarsAuto(tx, H), [], "nor for one household");
    assert.equal(await balanceOf(tx, H, AVA), 150, "the held 60 stars are still there");
    assert.equal((await balancesFor(tx, H, [AVA])).get(AVA)!.toSplit, avaBefore + 1000, "the money lands in To split");
    // Stars from a chore checked off in the last 20 s wait (the wall screen may still Undo it).
    await tx.execute(sql`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by, created_at)
      VALUES (${H}, ${AVA}, 100, 'chore', 'Dishes', 'wall-screen', ${t0.toISOString()}::timestamptz)`);
    assert.deepEqual(await convertStarsAuto(tx, H, new Date(t0.getTime() + 5_000)), [], "190 can be spent, but 100 are from a chore just done");
    assert.deepEqual(await convertStarsAuto(tx, H, new Date(t0.getTime() + 25_000)), [{ householdId: H, memberId: AVA, points: 100, cents: 1000 }], "once the Undo window has passed");
    // A take-back after that leaves stars negative (the owner's call); the money stays and nothing more converts.
    await adjustPoints(tx, { householdId: H, memberId: AVA, points: -200, note: "Chore undone", createdBy: by });
    assert.ok((await balanceOf(tx, H, AVA)) < 0, "stars can go negative");
    assert.deepEqual(await convertStarsAuto(tx, H, later(1)), [], "nothing converts while stars are negative");

    // ── Splits at the wall screen: Undo, and the match waits ──────────────
    const ava = async () => (await balancesFor(tx, H, [AVA])).get(AVA)!;
    const start = await ava();
    assert.ok(start.toSplit >= 2000);
    const wall = await splitMoney(tx, { householdId: H, memberId: AVA, split: { spend: 100, invest: 200, give: 300 }, createdBy: "wall-screen", source: "screen", now: t0 });
    assert.ok(wall.kind === "ok" && wall.splitId !== null && wall.matchPending && wall.match === 300);
    const wallId = wall.kind === "ok" ? wall.splitId! : 0;
    assert.equal((await ava()).give, start.give + 300, "no match yet");
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 5_000)), [], "the match waits out the Undo");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'give', -100, 'undo', ${wallId}, 'x')`, "an undo must be exactly what the split put in");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 1, 'give', -300, 'undo', ${wallId}, 'x')`, "another kid's split");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: 2, splitId: wallId, createdBy: "wall-screen" }), { kind: "missing" }, "another household's screen");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallId, createdBy: "wall-screen" }), { kind: "ok", memberId: AVA, total: 600, fromSpend: false });
    assert.deepEqual(await ava(), start, "the money is back in To split");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallId, createdBy: "wall-screen" }), { kind: "changed" }, "once");
    assert.deepEqual(await settleScreenMatches(tx, later(1)), [], "an undone split is never matched");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 4, 300, 'match', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, split_id, created_by) SELECT 1, 4, 'give', 300, 'match', id, ${wallId}, 'x' FROM w`, "nor by hand");

    const kept = await splitMoney(tx, { householdId: H, memberId: AVA, split: { give: 300 }, createdBy: "wall-screen", source: "screen", now: t0 });
    const keptId = kept.kind === "ok" ? kept.splitId! : 0;
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 21_000)), [{ householdId: H, memberId: AVA, cents: 300 }], "matched once the window passed");
    assert.deepEqual(await settleScreenMatches(tx, later(1)), [], "exactly once");
    assert.equal((await ava()).give, start.give + 600);
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: keptId, createdBy: "wall-screen" }), { kind: "changed" }, "too late once matched");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'give', -300, 'undo', ${keptId}, 'x')`, "the database agrees");

    // A split row only ever gets one outcome, once.
    await rejects(tx, `UPDATE wallet_screen_splits SET match_cents = 1 WHERE id = ${keptId}`, "a split's amounts never change");
    await rejects(tx, `UPDATE wallet_screen_splits SET matched_at = now() + interval '1 day' WHERE id = ${keptId}`, "matched once");
    await rejects(tx, `UPDATE wallet_screen_splits SET undone_at = now() WHERE id = ${keptId}`, "a matched split is never undone");
    await rejects(tx, `UPDATE wallet_screen_splits SET undone_at = now() + interval '1 day' WHERE id = ${wallId}`, "undone once");
    await rejects(tx, `DELETE FROM wallet_screen_splits WHERE id = ${wallId}`, "kept");
    // The database won't undo a split whose match entry exists, even if the row wasn't marked.
    const hand = await splitMoney(tx, { householdId: H, memberId: AVA, split: { give: 100 }, createdBy: "wall-screen", source: "screen", now: t0 });
    const handId = hand.kind === "ok" ? hand.splitId! : 0;
    await tx.execute(sql.raw(`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 4, 100, 'match', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, split_id, created_by) SELECT 1, 4, 'give', 100, 'match', id, ${handId}, 'x' FROM w`));
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'give', -100, 'undo', ${handId}, 'x')`, "a split with a match entry");

    const second = await splitMoney(tx, { householdId: H, memberId: AVA, split: { spend: 100 }, createdBy: "wall-screen", source: "screen", now: t0 });
    await splitMoney(tx, { householdId: H, memberId: AVA, split: { spend: 1 }, createdBy: by });
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: second.kind === "ok" ? second.splitId! : 0, createdBy: "wall-screen" }), { kind: "changed" }, "not once something else happened to the buckets");
    const third = await splitMoney(tx, { householdId: H, memberId: AVA, split: { spend: 100 }, createdBy: "wall-screen", source: "screen", now: t0 });
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: -50, type: "manual_debit", description: "Candy", bucket: "split", createdBy: by });
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: third.kind === "ok" ? third.splitId! : 0, createdBy: "wall-screen" }), { kind: "changed" }, "nor once money was taken out");
    const fourth = await splitMoney(tx, { householdId: H, memberId: AVA, split: { spend: 100 }, createdBy: "wall-screen", source: "screen", now: t0 });
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: 500, type: "manual_credit", description: "Gift", bucket: "split", createdBy: by });
    assert.equal((await undoScreenSplit(tx, { householdId: H, splitId: fourth.kind === "ok" ? fourth.splitId! : 0, createdBy: "wall-screen" })).kind, "ok", "money coming in doesn't stop it");
    const after = await ava();
    assert.equal(after.total, after.spend + after.invest + after.give + after.toSplit);
    assert.ok(after.toSplit >= 0);

    // The soon-timer: a second split while the first waits gets its own turn, not the 10-minute job.
    const base = Date.now();
    settleMatchSoon(987654, base);
    settleMatchSoon(987654, base + 8_000);
    settleMatchSoon(987654, base + 4_000);
    assert.deepEqual(matchSoonAt(987654), { at: base + 22_000, later: base + 30_000 }, "the first split's turn, then the latest's");

    // ── Move from Spend (migration 0132) ──────────────────────────────────
    assert.equal(await moveReady(tx), false, "off until 0132");
    assert.deepEqual(await wallMoveRule(tx, H), { rule: "none" }, "no limit before 0132");
    await tx.execute(sql.raw(moveMigration));
    await tx.execute(sql.raw(moveMigration));
    assert.equal(await moveReady(tx), true, "0132 is safe to run twice");
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: 1000, type: "manual_credit", description: "Gift", bucket: "spend", createdBy: by });
    const beforeMove = await ava();
    const S = beforeMove.spend;
    assert.ok(S >= 1000);
    const move = (m: Record<string, unknown>, extra: Partial<Parameters<typeof moveFromSpend>[1]> = {}) =>
      moveFromSpend(tx, { householdId: H, memberId: AVA, move: m, createdBy: by, source: "app", ...extra });
    assert.equal((await move({ invest: S + 1 })).kind, "invalid", "more than Spend");
    assert.equal((await move({ invest: S, give: 1 })).kind, "invalid", "more than Spend, together");
    assert.equal((await move({ invest: -1, give: 100 })).kind, "invalid", "negative");
    assert.equal((await move({ give: 1.5 })).kind, "invalid", "fractions of a cent");
    assert.equal((await move({})).kind, "invalid", "nothing");
    assert.equal((await moveFromSpend(tx, { householdId: H, memberId: OTHER, move: { give: 1 }, createdBy: by })).kind, "missing", "another household's kid");
    assert.equal((await moveFromSpend(tx, { householdId: H, memberId: 2, move: { give: 1 }, createdBy: by })).kind, "missing", "a parent");
    assert.deepEqual(await move({ invest: 100, give: 200 }), { kind: "ok", move: { invest: 100, give: 200 }, match: 200, total: 300, splitId: null, matchPending: false }, "in the app the match comes at once");
    assert.deepEqual(await ava(), {
      total: beforeMove.total + 200, spend: S - 300, invest: beforeMove.invest + 100, give: beforeMove.give + 400, toSplit: beforeMove.toSplit,
    }, "Spend down, Invest and Give up (matched), To split untouched");
    const [newLot] = (await tx.execute(sql`SELECT id, unlocks_at > now() + interval '29 days' AS locked FROM wallet_invest_lots WHERE member_id = ${AVA} ORDER BY id DESC LIMIT 1`)).rows as Array<{ id: number; locked: boolean }>;
    assert.ok(newLot.locked, "a new lot with a new 30-day lock");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, created_by) VALUES (1, 4, 'invest', -1, 'to_spend', ${newLot.id}, 'x')`, "it stays locked");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 4, 'give', -1, 'from_spend', 'x')`, "Give never leaves as a move");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 4, 'give', -1, 'spend_in', 'x')`, "nor as a negative move in");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 4, 'spend', 1, 'spend_in', 'x')`, "a move in is never into Spend");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 4, 'spend', -${S}, 'from_spend', 'x')`, "Spend can't go below zero");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by) VALUES (1, 4, 'invest', 5, 'spend_in', 'x')`, "Invest only as a lot");

    // At the wall screen: Undo for 15 s, and the match waits.
    const beforeWall = await ava();
    const wallMove = await move({ invest: 50, give: 100 }, { createdBy: "wall-screen", source: "screen", now: t0 });
    assert.ok(wallMove.kind === "ok" && wallMove.splitId !== null && wallMove.matchPending && wallMove.match === 100);
    const wallMoveId = wallMove.kind === "ok" ? wallMove.splitId! : 0;
    assert.equal((await ava()).give, beforeWall.give + 100, "no match yet");
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 5_000)), []);
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'spend', 100, 'undo', ${wallMoveId}, 'x')`, "an undo puts back exactly what moved");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallMoveId, createdBy: "wall-screen" }), { kind: "ok", memberId: AVA, total: 150, fromSpend: true });
    assert.deepEqual(await ava(), beforeWall, "back in Spend");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallMoveId, createdBy: "wall-screen" }), { kind: "changed" }, "once");
    assert.deepEqual(await settleScreenMatches(tx, later(1)), [], "an undone move is never matched");
    const keptMove = await move({ give: 100 }, { createdBy: "wall-screen", source: "screen", now: t0 });
    const keptMoveId = keptMove.kind === "ok" ? keptMove.splitId! : 0;
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 21_000)), [{ householdId: H, memberId: AVA, cents: 100 }], "matched once its Undo has passed");
    assert.deepEqual(await settleScreenMatches(tx, later(1)), [], "exactly once");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: keptMoveId, createdBy: "wall-screen" }), { kind: "changed" }, "never after the match");
    // A split's undo can't put money in Spend (only a move's can).
    const wallSplit = await splitMoney(tx, { householdId: H, memberId: AVA, split: { give: 50 }, createdBy: "wall-screen", source: "screen", now: t0 });
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'spend', 50, 'undo', ${wallSplit.kind === "ok" ? wallSplit.splitId : 0}, 'x')`, "not for a split");
    const moved = await ava();
    assert.equal(moved.total, moved.spend + moved.invest + moved.give + moved.toSplit, "still adds up");
    const lines = await kidHistory(tx, H, AVA, 50);
    assert.ok(lines.some(line => line.text === "Moved from Spend" && line.bucket === "give"));
    assert.ok(lines.some(line => line.text === "Moved out of Spend" && line.bucket === "spend"));

    // ── The wall screen's limit on moves out of Spend (0132) ──────────────
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: 5000, type: "manual_credit", description: "Gift", bucket: "spend", createdBy: by });
    const noPin = async () => { throw new Error("no PIN should be asked for"); };
    const hours = (n: number) => new Date(t0.getTime() + n * 60 * 60 * 1000);
    const atWall = (m: Record<string, unknown>, extra: { pin?: unknown; checkPin?: Parameters<typeof moveAtWall>[2]["checkPin"]; at?: Date } = {}) =>
      moveAtWall(tx, { householdId: H, memberId: AVA, move: m, pin: extra.pin, now: extra.at ?? t0 }, { checkPin: extra.checkPin ?? noPin });
    const undoWall = async (result: Awaited<ReturnType<typeof atWall>>) =>
      undoScreenSplit(tx, { householdId: H, splitId: result.kind === "ok" ? result.splitId! : 0, createdBy: "wall-screen" });
    assert.deepEqual(await wallMoveRule(tx, H), { rule: "none" }, "no limit by default (the owner's choice)");
    assert.equal((await atWall({ give: 2000 })).kind, "ok", "no limit: a big move needs nothing");
    assert.deepEqual(checkWallMoveRule({ rule: "cap" }), { ok: false, error: "Pick an amount from $1 to $1,000." });
    assert.deepEqual(checkWallMoveRule({ rule: "pin", limitCents: 99 }).ok, false, "at least $1");
    assert.deepEqual(checkWallMoveRule({ rule: "pin", limitCents: 100_001 }).ok, false, "at most $1,000");
    assert.deepEqual(checkWallMoveRule({ rule: "sometimes", limitCents: 500 }).ok, false);
    assert.deepEqual(checkWallMoveRule({ rule: "none", limitCents: 500 }), { ok: true, value: { rule: "none" } });

    // Cap: the kid's wall moves in the last 24 hours (not undone, not splits, not the app) count.
    const recent = await movedAtWallRecently(tx, H, AVA, t0);
    assert.equal(recent, 2100, "the kept $1 move and the $20 move; not the undone one or the split");
    await saveWallMoveRule(tx, H, { rule: "cap", limitCents: recent + 300 }, by);
    assert.deepEqual(await wallMoveRule(tx, H), { rule: "cap", limitCents: recent + 300 });
    await rejects(tx, `UPDATE wallet_bucket_settings SET wall_move_rule = 'pin', wall_move_limit_cents = NULL WHERE household_id = ${H}`, "a cap needs an amount");
    const first = await atWall({ give: 150 });
    assert.equal(first.kind, "ok", "under the cap");
    assert.equal((await atWall({ invest: 151 })).kind, "over_cap", "over the cap");
    assert.equal((await undoWall(first)).kind, "ok");
    assert.equal((await atWall({ invest: 300 })).kind, "ok", "an undone move doesn't count");
    assert.equal((await atWall({ give: 1 })).kind, "over_cap", "the cap is reached");
    assert.equal((await move({ give: 1000 })).kind, "ok", "the app is never limited");
    assert.equal((await splitMoney(tx, { householdId: H, memberId: AVA, split: { give: 50 }, createdBy: "wall-screen", source: "screen", now: t0 })).kind, "ok", "splits of To split aren't limited");
    assert.equal(await movedAtWallRecently(tx, H, AVA, t0), recent + 300, "nor counted");
    assert.equal((await atWall({ give: "x" })).kind, "invalid", "bad amounts still say so");
    // A rolling 24 hours, not the calendar day.
    assert.equal(await movedAtWallRecently(tx, H, AVA, hours(23)), recent + 300, "23 hours later it still counts");
    assert.equal((await atWall({ give: 1 }, { at: hours(23) })).kind, "over_cap", "still over 23 hours later");
    assert.equal(await movedAtWallRecently(tx, H, AVA, hours(24.5)), 0, "past 24 hours it doesn't");
    assert.equal((await atWall({ give: 100 }, { at: hours(24.5) })).kind, "ok", "room again a day later");
    assert.equal(await movedAtWallRecently(tx, H, AVA, hours(24.5)), 100);

    // Exit PIN once the kid's 24 hours pass the amount (this move included): checked in the
    // same request, with Exit's misses and lock. A fresh window, 3 days on.
    await saveWallMoveRule(tx, H, { rule: "pin", limitCents: 200 }, by);
    const P = hours(72);
    assert.equal(await movedAtWallRecently(tx, H, AVA, P), 0);
    assert.equal((await atWall({ give: 120 }, { at: P })).kind, "ok", "under the amount: no PIN");
    assert.equal((await atWall({ give: 80 }, { at: P })).kind, "ok", "up to the amount in a day: no PIN");
    assert.equal((await atWall({ give: 1 }, { at: P })).kind, "needs_pin", "small moves add up: past it, the PIN");
    assert.equal((await atWall({ give: 1 }, { at: P, pin: "1111", checkPin: async () => "wrong" })).kind, "pin_wrong");
    assert.equal((await atWall({ give: 1 }, { at: P, pin: "1111", checkPin: async () => "locked" })).kind, "pin_locked");
    assert.equal((await atWall({ give: 1 }, { at: P, pin: "1111", checkPin: async () => "not_set" })).kind, "pin_not_set", "no PIN set: refused");
    assert.equal(await movedAtWallRecently(tx, H, AVA, P), 200, "refused moves move nothing");
    const pinHash = await hashPassword("2468");
    const realPin = (h: number, pin: unknown) => checkExitPin(h, pin, async () => pinHash);
    clearExitPinMisses(H);
    assert.equal((await atWall({ give: 1 }, { at: P, pin: "2468", checkPin: realPin })).kind, "ok", "the right PIN");
    for (let i = 0; i < 4; i++) assert.equal((await atWall({ give: 1 }, { at: P, pin: "0000", checkPin: realPin })).kind, "pin_wrong");
    assert.equal((await atWall({ give: 1 }, { at: P, pin: "0000", checkPin: realPin })).kind, "pin_locked", "5 misses lock it, as for Exit");
    assert.equal((await atWall({ give: 1 }, { at: P, pin: "2468", checkPin: realPin })).kind, "pin_locked", "even the right PIN, for 15 minutes");
    assert.ok(exitPinLocked(H), "the same lock as leaving the wall screen");
    clearExitPinMisses(H);
    assert.equal((await atWall({ give: 201 }, { at: hours(120) })).kind, "needs_pin", "one move over the amount asks by itself");
    assert.equal((await atWall({ give: 1 }, { at: hours(120) })).kind, "ok", "a day later the small moves start over");
    assert.equal((await move({ give: 1000 })).kind, "ok", "the app never asks");
    await saveWallMoveRule(tx, H, { rule: "none" }, by);
    assert.deepEqual(await wallMoveRule(tx, H), { rule: "none" });
    const settled = await ava();
    assert.equal(settled.total, settled.spend + settled.invest + settled.give + settled.toSplit, "still adds up");

    // ── No interest on a lot over the ceiling ($1,000,000) ────────────────
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: INTEREST_CEILING_CENTS + 1, type: "manual_credit", description: "Lottery", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: AVA, split: { invest: INTEREST_CEILING_CENTS + 1 }, createdBy: by });
    assert.ok((await payInterestDue(tx, later(200))).every(item => item.memberId !== AVA || item.cents < 100_000), "the huge lot earns nothing (Ava's small lots still do)");

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("wallet buckets: ok");

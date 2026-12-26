// Spend, Invest and Give (lib/walletBuckets.ts, migrations 0131, 0132 and
// 0137) against a real
// Postgres: everything runs inside one transaction, in a throwaway schema, and
// is rolled back at the end, so the database the test points at is untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, pool, rewardRequestsTable, rewardsTable } from "@workspace/db";
import { adjustPoints, redeemReward, balanceOf, setCentsPerPoint } from "../src/lib/chorePoints";
import {
  askToSpend,
  balancesFor,
  bucketSettings,
  convertStarsAuto,
  dailyReady,
  decideInvestAsk,
  donateFromGive,
  historyTimeZone,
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
import { BUCKET_DEFAULTS, compoundDaily, creditCutoff } from "../src/lib/walletBucketMath";
import { matchSoonAt, settleMatchSoon } from "../src/lib/walletBucketJob";

class Rollback extends Error {}

const DAY = 24 * 60 * 60 * 1000;
const migrations = await Promise.all([
  "0058_chore_points.sql",
  "0064_kids_requests_and_points_cash.sql",
  "0093_kid_routines.sql",
  "0131_wallet_buckets.sql",
  "0157_money_rewards.sql",
].map(name => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8")));
const moveMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0132_move_from_spend.sql"), "utf8");
const dailyMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0137_invest_daily_interest.sql"), "utf8");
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

    // ── Invest: locked; interest only once 0137 is in (below) ─────────────
    assert.deepEqual(await moveInvestToSpend(tx, { householdId: H, memberId: SAM, cents: 100, createdBy: by, now: later(10) }), { kind: "notEnough", unlocked: 0 }, "locked for 30 days");
    assert.equal((await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 100, source: "screen", now: later(10) })).kind, "notEnough", "can't even ask while locked");
    assert.equal(await dailyReady(tx), false, "daily interest is off until 0137");
    assert.deepEqual(await payInterestDue(tx, later(65)), [], "no interest before 0137 (and the old 30-day marks are gone)");
    assert.equal((await bucketSettings(tx, H)).investDailyBp, BUCKET_DEFAULTS.investDailyBp, "the rate reads as the default");
    // What an older server did at Sam's lot's first 30-day mark ($1, 10%), before the switch.
    const [samLot] = (await tx.execute(sql`SELECT id FROM wallet_invest_lots WHERE member_id = ${SAM}`)).rows as Array<{ id: number }>;
    await tx.execute(sql`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by)
        VALUES (${H}, ${SAM}, 100, 'interest', 'Interest (10% for 30 days)', 'interest') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT ${H}, ${SAM}, 'invest', 100, 'interest', ${samLot.id}, 1, id, 'interest' FROM w`);
    await tx.execute(sql`UPDATE wallet_invest_lots SET paid_marks = 1 WHERE id = ${samLot.id}`);
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, 100, 'interest', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT 1, 1, 'invest', 100, 'interest', ${samLot.id}, 1, id, 'x' FROM w`, "the same mark can't be paid twice");
    assert.equal((await sam()).invest, 1100);
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: 5, type: "manual_credit", description: "Found", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: AVA, split: { invest: 5 }, createdBy: by });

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
    assert.equal(view.invest.unlocked, 1100);
    assert.equal(view.invest.askable, 1100);
    assert.deepEqual(view.invest.locked, [], "nothing locked any more");
    assert.equal(view.giveComing, null);
    const ask = await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 1000, source: "screen", now });
    assert.equal(ask.kind, "ok");
    assert.deepEqual(await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 300, source: "screen", now }), { kind: "notEnough", askable: 100 }, "the first ask holds its money");
    assert.equal((await sam()).invest, 1100, "asking moves nothing");
    assert.equal((await kidsBuckets(tx, H, now)).find(kid => kid.memberId === SAM)!.askedCents, 1000);
    const approved = await decideInvestAsk(tx, { householdId: H, requestId: ask.kind === "ok" ? ask.id : 0, approve: true, decidedBy: by, now });
    assert.equal(approved.kind, "ok");
    assert.equal((await decideInvestAsk(tx, { householdId: H, requestId: ask.kind === "ok" ? ask.id : 0, approve: true, decidedBy: by, now })).kind, "notPending", "approved once");
    assert.equal((await decideInvestAsk(tx, { householdId: 2, requestId: ask.kind === "ok" ? ask.id : 0, approve: true, decidedBy: by, now })).kind, "missing", "another household can't decide it");
    assert.deepEqual({ spend: (await sam()).spend, invest: (await sam()).invest }, { spend: 2500, invest: 100 });
    const declined = await askToSpend(tx, { householdId: H, memberId: SAM, amountCents: 100, source: "app", now });
    await decideInvestAsk(tx, { householdId: H, requestId: declined.kind === "ok" ? declined.id : 0, approve: false, decidedBy: by, now });
    assert.equal((await sam()).invest, 100, "a declined ask moves nothing");
    assert.equal((await moveInvestToSpend(tx, { householdId: H, memberId: SAM, cents: 1000, createdBy: by, now: later(95) })).kind, "notEnough");
    assert.equal((await moveInvestToSpend(tx, { householdId: H, memberId: SAM, cents: 50, createdBy: by, now: later(95) })).kind, "ok");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, created_by)
      SELECT 1, 1, 'invest', -51, 'to_spend', id, 'x' FROM wallet_invest_lots WHERE member_id = 1 LIMIT 1`, "a lot can't go below zero");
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
    const coming = async () => (await kidsBuckets(tx, H, t0)).find(kid => kid.memberId === AVA)!.giveComing;
    assert.deepEqual(await coming(), { put: 300, match: 300 }, "the screens show the match coming at once");
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 5_000)), [], "the match waits out the Undo");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'give', -100, 'undo', ${wallId}, 'x')`, "an undo must be exactly what the split put in");
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 1, 'give', -300, 'undo', ${wallId}, 'x')`, "another kid's split");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: 2, splitId: wallId, createdBy: "wall-screen" }), { kind: "missing" }, "another household's screen");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallId, createdBy: "wall-screen" }), { kind: "ok", memberId: AVA, total: 600, fromSpend: false, fromInvest: false });
    assert.deepEqual(await ava(), start, "the money is back in To split");
    assert.equal(await coming(), null, "an undone split has no match coming");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallId, createdBy: "wall-screen" }), { kind: "changed" }, "once");
    assert.deepEqual(await settleScreenMatches(tx, later(1)), [], "an undone split is never matched");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 4, 300, 'match', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, split_id, created_by) SELECT 1, 4, 'give', 300, 'match', id, ${wallId}, 'x' FROM w`, "nor by hand");

    const kept = await splitMoney(tx, { householdId: H, memberId: AVA, split: { give: 300 }, createdBy: "wall-screen", source: "screen", now: t0 });
    const keptId = kept.kind === "ok" ? kept.splitId! : 0;
    assert.deepEqual(await coming(), { put: 300, match: 300 });
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 21_000)), [{ householdId: H, memberId: AVA, cents: 300 }], "matched once the window passed");
    assert.equal(await coming(), null, "once it has landed it's in Give itself, not coming");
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
    assert.deepEqual(await coming(), { put: 100, match: 100 }, "a move from Spend shows its match coming too");
    assert.deepEqual(await settleScreenMatches(tx, new Date(t0.getTime() + 5_000)), []);
    await rejects(tx, `INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, split_id, created_by) VALUES (1, 4, 'spend', 100, 'undo', ${wallMoveId}, 'x')`, "an undo puts back exactly what moved");
    assert.deepEqual(await undoScreenSplit(tx, { householdId: H, splitId: wallMoveId, createdBy: "wall-screen" }), { kind: "ok", memberId: AVA, total: 150, fromSpend: true, fromInvest: false });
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

    // ── Daily interest (migration 0137) ───────────────────────────────────
    // Another household was at 25% per 30 days; H was saved before 0137 (10%).
    await tx.execute(sql`INSERT INTO wallet_bucket_settings (household_id, invest_rate_pct, invest_lock_days, give_match_pct, updated_by) VALUES (2, 25, 30, 100, 'p')`);
    // Lots already in Invest at the switch lose no partial month. Pip put $100
    // in 10 days ago (no 30-day mark yet); Rue put $100 in 40 days ago and was
    // paid her first mark (10%, $10) 10 days ago. Their dates are moved back by
    // hand (test schema only: entries are otherwise immutable).
    const PIP = 7;
    const RUE = 8;
    await tx.execute(sql`INSERT INTO family_members (id, household_id, name, role) VALUES (${PIP}, ${H}, 'Pip', 'child'), (${RUE}, ${H}, 'Rue', 'child')`);
    for (const kid of [PIP, RUE]) {
      await recordManual(tx, { householdId: H, memberId: kid, amountCents: 10_000, type: "manual_credit", description: "Birthday", bucket: "split", createdBy: by });
      await splitMoney(tx, { householdId: H, memberId: kid, split: { invest: 10_000 }, createdBy: by });
    }
    const backdate = async (memberId: number, days: number) => {
      await tx.execute(sql`ALTER TABLE wallet_bucket_entries DISABLE TRIGGER wallet_bucket_entries_immutable`);
      await tx.execute(sql`UPDATE wallet_bucket_entries SET created_at = created_at - make_interval(days => ${days}) WHERE member_id = ${memberId}`);
      await tx.execute(sql`UPDATE wallet_invest_lots SET deposited_at = deposited_at - make_interval(days => ${days}),
        unlocks_at = unlocks_at - make_interval(days => ${days}) WHERE member_id = ${memberId}`);
      await tx.execute(sql`ALTER TABLE wallet_bucket_entries ENABLE TRIGGER wallet_bucket_entries_immutable`);
    };
    await backdate(PIP, 10);
    await backdate(RUE, 40);
    const [rueLot] = (await tx.execute(sql`SELECT id FROM wallet_invest_lots WHERE member_id = ${RUE}`)).rows as Array<{ id: number }>;
    await tx.execute(sql`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
        VALUES (${H}, ${RUE}, 1000, 'interest', 'Interest (10% for 30 days)', 'interest', now() - interval '10 days') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by, created_at)
      SELECT ${H}, ${RUE}, 'invest', 1000, 'interest', ${rueLot.id}, 1, id, 'interest', now() - interval '10 days' FROM w`);
    await tx.execute(sql`UPDATE wallet_invest_lots SET paid_marks = 1 WHERE id = ${rueLot.id}`);
    await tx.execute(sql.raw(dailyMigration));
    assert.equal(await dailyReady(tx), true);
    assert.equal((await bucketSettings(tx, 2)).investDailyBp, 75, "25% a month became 0.75% a day");
    assert.equal((await bucketSettings(tx, H)).investDailyBp, 32, "10% a month became 0.32% a day");
    await saveBucketSettings(tx, H, { ...(await bucketSettings(tx, H)), investDailyBp: 75 }, by);
    await tx.execute(sql.raw(dailyMigration));
    assert.equal((await bucketSettings(tx, H)).investDailyBp, 75, "0137 is safe to run twice: a rate set since stays");
    await rejects(tx, `UPDATE wallet_bucket_settings SET invest_daily_bp = 201 WHERE household_id = 1`, "at most 2% a day");
    const T = new Date(String(((await tx.execute(sql`SELECT now() AS t`)).rows[0] as { t: unknown }).t));
    const at = (days: number) => new Date(T.getTime() + days * DAY);
    const daysBy = (from: Date, days: number) => Math.floor((creditCutoff(at(days)).getTime() - from.getTime()) / DAY);

    // The switch-over: the first run after 0137, late on its first day (so
    // exactly the 10 days since T − 10 have ended, whatever T's time of day).
    const lotNow = async (memberId: number) => ((await tx.execute(sql`SELECT l.accrued_days AS days,
        (SELECT sum(amount_cents)::int FROM wallet_bucket_entries WHERE lot_id = l.id) AS cents
      FROM wallet_invest_lots l WHERE member_id = ${memberId}`)).rows as Array<{ days: number; cents: number }>)[0];
    const switched = await payInterestDue(tx, new Date(T.getTime() + DAY - 1));
    assert.deepEqual(await lotNow(PIP), { days: 10, cents: compoundDaily(10_000, 75, 10) }, "a deposit 10 days in gets its 10 days, from the deposit");
    assert.deepEqual(await lotNow(RUE), { days: 10, cents: compoundDaily(11_000, 75, 10) }, "past a paid mark: only the 10 days since it, on the $110");
    assert.equal(switched.find(item => item.memberId === PIP)?.cents, compoundDaily(10_000, 75, 10) - 10_000);
    assert.equal(switched.find(item => item.memberId === RUE)?.cents, compoundDaily(11_000, 75, 10) - 11_000, "the $10 mark stays paid, never again");
    await assert.rejects(tx.transaction(async inner => {
      await inner.execute(sql`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (${H}, ${RUE}, 1100, 'interest', 'x', 'x') RETURNING id)
        INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
        SELECT ${H}, ${RUE}, 'invest', 1100, 'interest', ${rueLot.id}, 2, id, 'x' FROM w`);
    }), (error: { message?: string; cause?: { message?: string } }) => /earns daily interest now/.test(`${error.cause?.message ?? ""} ${error.message ?? ""}`),
    "an old server's next 30-day mark is refused once a day is paid");
    assert.deepEqual(await lotNow(PIP), { days: 10, cents: compoundDaily(10_000, 75, 10) }, "and nothing changed");
    // An older server passing a mark worth 0 cents skips the entry but still
    // moves paid_marks: refused once the lot has been paid a day (or its start
    // would jump 30 days and it would earn nothing for a month).
    const [pipLot] = (await tx.execute(sql`SELECT id FROM wallet_invest_lots WHERE member_id = ${PIP}`)).rows as Array<{ id: number }>;
    await assert.rejects(tx.transaction(async inner => {
      await inner.execute(sql`UPDATE wallet_invest_lots SET paid_marks = 1 WHERE id = ${pipLot.id}`);
    }), (error: { message?: string; cause?: { message?: string } }) => /earns daily interest now/.test(`${error.cause?.message ?? ""} ${error.message ?? ""}`),
    "an old server can't move a daily lot's marks");
    // A lot not yet paid a day can still be moved on by an old server's mark.
    class Undo extends Error {}
    await assert.rejects(tx.transaction(async inner => {
      await inner.execute(sql`INSERT INTO wallet_invest_lots (household_id, member_id, principal_cents, deposited_at, unlocks_at)
        VALUES (${H}, ${PIP}, 1, now(), now() + interval '30 days')`);
      await inner.execute(sql`UPDATE wallet_invest_lots SET paid_marks = 1 WHERE member_id = ${PIP} AND accrued_days = 0`);
      throw new Undo();
    }), Undo, "before its first day a lot's marks may still move");

    // Interest landing during a wall-screen Undo doesn't stop the Undo: it
    // only adds, and never to the split's own lot (under a day old).
    await recordManual(tx, { householdId: H, memberId: PIP, amountCents: 1_000, type: "manual_credit", description: "Allowance", bucket: "split", createdBy: by });
    const pipWall = await splitMoney(tx, { householdId: H, memberId: PIP, split: { spend: 100, give: 200 }, createdBy: "wall-screen", source: "screen", now: T });
    assert.ok(pipWall.kind === "ok" && pipWall.splitId !== null);
    const landed = await payInterestDue(tx, new Date(T.getTime() + 2 * DAY - 1));
    assert.ok((landed.find(item => item.memberId === PIP)?.cents ?? 0) > 0, "a day's interest landed meanwhile");
    assert.equal((await undoScreenSplit(tx, { householdId: H, splitId: pipWall.kind === "ok" ? pipWall.splitId! : 0, createdBy: "wall-screen" })).kind, "ok",
      "interest landing doesn't make it too late to undo");

    // Kit: one dollar into Invest, earning 0.75% a day.
    await tx.execute(sql`INSERT INTO family_members (id, household_id, name, role) VALUES (5, ${H}, 'Kit', 'child')`);
    const KIT = 5;
    await recordManual(tx, { householdId: H, memberId: KIT, amountCents: 100, type: "manual_credit", description: "Allowance", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: KIT, split: { invest: 100 }, createdBy: by });
    const kitLot = async () => ((await tx.execute(sql`SELECT id, accrued_days AS days, interest_carry AS carry FROM wallet_invest_lots WHERE member_id = ${KIT} ORDER BY id LIMIT 1`)).rows as Array<{ id: number; days: number; carry: number }>)[0];
    const kitPaid = (paid: Awaited<ReturnType<typeof payInterestDue>>) => paid.find(item => item.memberId === KIT)?.cents ?? 0;
    const kitRows = async () => ((await tx.execute(sql`SELECT count(*)::int AS n FROM wallet_transactions WHERE member_id = ${KIT} AND type = 'interest'`)).rows[0] as { n: number }).n;
    assert.equal(kitPaid(await payInterestDue(tx, at(0.5))), 0, "no day has ended");
    assert.deepEqual(await kitLot(), { id: (await kitLot()).id, days: 0, carry: 0 });
    // Day one: three quarters of a cent, kept as a fraction, not rounded away.
    assert.equal(daysBy(T, 2), 1);
    assert.equal(kitPaid(await payInterestDue(tx, at(2))), 0, "under a cent: nothing paid yet");
    assert.equal((await kitLot()).days, 1);
    assert.equal((await kitLot()).carry, 750_000, "the fraction is carried");
    assert.equal(await kitRows(), 0, "no wallet row for nothing");
    // Day two: the carry passes a cent.
    assert.equal(kitPaid(await payInterestDue(tx, at(3))), 1);
    assert.deepEqual({ days: (await kitLot()).days, carry: (await kitLot()).carry }, { days: 2, carry: 505_625 });
    assert.equal(kitPaid(await payInterestDue(tx, at(3))), 0, "a second run the same day pays nothing");
    assert.equal(kitPaid(await payInterestDue(tx, new Date(creditCutoff(at(3)).getTime() + 23 * 60 * 60 * 1000))), 0, "nor a second server later that day");
    // Thirty days: 25 cents, the same as all at once.
    const d30 = daysBy(T, 31);
    assert.equal(d30, 30);
    const kit30 = kitPaid(await payInterestDue(tx, at(31)));
    assert.equal(1 + kit30, compoundDaily(100, 75, 30) - 100, "paid in pieces = 30 days compounded daily");
    assert.equal((await balancesFor(tx, H, [KIT])).get(KIT)!.invest, 125);
    // One wallet row per kid per run, each lot its own share.
    assert.equal(await kitRows(), 2, "a row for each day that paid a cent or more (here two runs)");
    await recordManual(tx, { householdId: H, memberId: KIT, amountCents: 200, type: "manual_credit", description: "Allowance", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: KIT, split: { invest: 200 }, createdBy: by });
    const both = await payInterestDue(tx, at(61));
    assert.equal(both.find(item => item.memberId === KIT)?.lots, 2, "both lots earned");
    assert.equal(await kitRows(), 3, "one wallet row for both lots");
    const shares = (await tx.execute(sql`SELECT count(*)::int AS n, count(DISTINCT wallet_transaction_id)::int AS rows FROM wallet_bucket_entries WHERE member_id = ${KIT} AND kind = 'daily_interest'`)).rows[0] as { n: number; rows: number };
    assert.deepEqual(shares, { n: 4, rows: 3 }, "each lot its own share; the two shares from the last run share a row");
    // Catch-up after a long stop: a year a run, then the rest.
    const before = (await balancesFor(tx, H, [KIT])).get(KIT)!.invest;
    const firstGo = await payInterestDue(tx, at(600));
    assert.equal((await kitLot()).days, 60 + 366, "a year at most in one run");
    const secondGo = await payInterestDue(tx, at(600));
    assert.equal((await kitLot()).days, daysBy(T, 600), "the next run catches up the rest");
    assert.deepEqual(await payInterestDue(tx, at(600)), [], "and then nothing is due");
    const kitInvest = (await balancesFor(tx, H, [KIT])).get(KIT)!.invest;
    assert.equal(kitInvest - before, kitPaid(firstGo) + kitPaid(secondGo));
    const lotOne = await kitLot();
    const lotOneCents = Number(((await tx.execute(sql`SELECT sum(amount_cents)::int AS c FROM wallet_bucket_entries WHERE lot_id = ${lotOne.id}`)).rows[0] as { c: number }).c);
    assert.equal(lotOneCents, compoundDaily(100, 75, lotOne.days), "the first lot holds exactly its daily compounding, however it was paid");
    const lotTwo = ((await tx.execute(sql`SELECT l.id, l.accrued_days AS days, l.interest_carry AS carry, l.deposited_at AS "depositedAt",
        (SELECT sum(amount_cents)::int FROM wallet_bucket_entries WHERE lot_id = l.id) AS cents
      FROM wallet_invest_lots l WHERE member_id = ${KIT} ORDER BY id DESC LIMIT 1`)).rows as Array<{ days: number; carry: number; cents: number }>)[0];
    assert.equal(lotTwo.cents, compoundDaily(200, 75, lotTwo.days), "so does the second");
    assert.ok(lotTwo.carry >= 0 && lotTwo.carry < 1_000_000);

    // Exactly once in the database too: a lot's day is paid once, a kid's interest row is exactly its shares.
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, 5, 'interest', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT 1, 5, 'invest', 5, 'daily_interest', ${lotOne.id}, ${lotOne.days}, id, 'x' FROM w`, "the same day can't be paid twice");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, 5, 'interest', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT 1, 5, 'invest', 6, 'daily_interest', ${lotOne.id}, 9999, id, 'x' FROM w`, "shares never pass their row");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, 5, 'match', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT 1, 5, 'invest', 5, 'daily_interest', ${lotOne.id}, 9999, id, 'x' FROM w`, "a share belongs to an interest row");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, 5, 'interest', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, wallet_transaction_id, created_by)
      SELECT 1, 5, 'invest', 5, 'daily_interest', ${lotOne.id}, id, 'x' FROM w`, "a share says which day");
    await rejects(tx, `WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, 5, 'interest', 'x', 'x') RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by)
      SELECT 1, 5, 'invest', 5, 'interest', ${lotOne.id}, 40, id, 'x' FROM w`, "no old 30-day mark on a lot that earns daily");
    // An interest row with nothing behind it fails at commit (checked here at once, in a savepoint).
    await assert.rejects(tx.transaction(async inner => {
      await inner.execute(sql`SET CONSTRAINTS wallet_transactions_interest_shares IMMEDIATE`);
      await inner.execute(sql`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, 7, 'interest', 'x', 'x')`);
    }), undefined, "an interest row is exactly its shares");
    await tx.execute(sql`SET CONSTRAINTS wallet_transactions_interest_shares DEFERRED`);

    // The switch-over: Sam's lot was paid its first 30-day mark by the old
    // interest, so daily interest starts there (day 30), not at its deposit.
    const samDays = daysBy(new Date(T.getTime() + 30 * DAY), 45);
    const samRow = ((await tx.execute(sql`SELECT accrued_days AS days, (SELECT sum(amount_cents)::int FROM wallet_bucket_entries WHERE lot_id = ${samLot.id}) AS cents FROM wallet_invest_lots WHERE id = ${samLot.id}`)).rows as Array<{ days: number; cents: number }>)[0];
    assert.ok(samRow.days >= samDays, "days counted from the paid mark");
    assert.equal(samRow.days, daysBy(new Date(T.getTime() + 30 * DAY), 600), "from day 30, not from the deposit");
    assert.equal(samRow.cents, compoundDaily(50, 75, samRow.days), "the 50 cents left earn daily from there; the $1 mark stays paid, never again");
    // Sub-cent days of Ava's 5 cents add up too.
    const avaFive = ((await tx.execute(sql`SELECT l.accrued_days AS days, (SELECT sum(amount_cents)::int FROM wallet_bucket_entries WHERE lot_id = l.id) AS cents
      FROM wallet_invest_lots l WHERE member_id = ${AVA} AND principal_cents = 5`)).rows as Array<{ days: number; cents: number }>)[0];
    assert.equal(avaFive.cents, compoundDaily(5, 75, avaFive.days), "5 cents grow (0.75% a day since their deposit)");
    assert.ok(avaFive.cents > 5, "where flooring each day would have paid nothing");

    // Every interest row in this test is exactly its shares (the commit check, run now).
    await tx.execute(sql`SET CONSTRAINTS wallet_transactions_interest_shares IMMEDIATE`);
    await tx.execute(sql`SET CONSTRAINTS wallet_transactions_interest_shares DEFERRED`);
    const kitTotals = (await balancesFor(tx, H, [KIT])).get(KIT)!;
    assert.equal(kitTotals.total, kitTotals.spend + kitTotals.invest + kitTotals.give + kitTotals.toSplit, "the buckets still add up to the wallet");

    // History: interest is one line a week, not a row a day.
    const kitHistory = await kidHistory(tx, H, KIT, 20);
    const interestLines = kitHistory.filter(line => line.text === "Interest");
    assert.equal(interestLines.length, 1, "everything here was paid in the same week (the database's clock stands still in a test)");
    assert.equal(interestLines[0].cents, kitInvest - 300, "the week's line is the week's interest");
    assert.ok(interestLines[0].from, "with when the week's first interest came");
    await tx.execute(sql`INSERT INTO family_members (id, household_id, name, role) VALUES (6, ${H}, 'Lu', 'child')`);
    await recordManual(tx, { householdId: H, memberId: 6, amountCents: 1000, type: "manual_credit", description: "Allowance", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: 6, split: { invest: 1000 }, createdBy: by });
    const [luLot] = (await tx.execute(sql`SELECT id FROM wallet_invest_lots WHERE member_id = 6`)).rows as Array<{ id: number }>;
    // Days paid on a Monday, a Wednesday, a Sunday evening in Minnesota (Monday in UTC) and the next Wednesday.
    for (const [mark, when] of [[1, "2026-01-05T15:00:00Z"], [2, "2026-01-07T15:00:00Z"], [3, "2026-01-12T03:00:00Z"], [4, "2026-01-14T15:00:00Z"]] as const) {
      await tx.execute(sql`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
          VALUES (${H}, 6, ${mark}, 'interest', 'x', 'interest', ${when}::timestamptz) RETURNING id)
        INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by, created_at)
        SELECT ${H}, 6, 'invest', ${mark}, 'daily_interest', ${luLot.id}, ${mark}, id, 'interest', ${when}::timestamptz FROM w`);
    }
    const weeks = async (zone: string) => (await kidHistory(tx, H, 6, 20, zone)).filter(line => line.text === "Interest").map(line => ({ cents: line.cents, from: line.from, at: line.at }));
    assert.deepEqual(await weeks("UTC"), [
      { cents: 7, from: "2026-01-12T03:00:00.000Z", at: "2026-01-14T15:00:00.000Z" },
      { cents: 3, from: "2026-01-05T15:00:00.000Z", at: "2026-01-07T15:00:00.000Z" },
    ], "a line per week (Monday to Sunday)");
    assert.deepEqual(await weeks("America/Chicago"), [
      { cents: 4, from: "2026-01-14T15:00:00.000Z", at: "2026-01-14T15:00:00.000Z" },
      { cents: 6, from: "2026-01-05T15:00:00.000Z", at: "2026-01-12T03:00:00.000Z" },
    ], "on the family's own clock, Sunday evening is still the week before");
    assert.ok((await kidHistory(tx, H, 6, 20)).some(line => line.text === "Split from To split"), "other lines are still there");
    // Only a plain Region/City zone Postgres knows: anything else is UTC.
    assert.equal(await historyTimeZone(tx, "America/Chicago"), "America/Chicago");
    assert.equal(await historyTimeZone(tx, "America/Argentina/Buenos_Aires"), "America/Argentina/Buenos_Aires");
    assert.equal(await historyTimeZone(tx, "+05:30"), "UTC", "an offset means the opposite to Postgres");
    assert.equal(await historyTimeZone(tx, "Mars/Olympus_Mons"), "UTC", "a name Postgres doesn't know");
    assert.deepEqual(await weeks("+05:30"), await weeks("UTC"), "an offset folds in UTC, not the opposite offset");
    assert.deepEqual(await weeks("Mars/Olympus_Mons"), await weeks("UTC"), "an unknown zone doesn't fail the page");
    // Only the history: the wallet rows stay one a day.
    assert.equal(((await tx.execute(sql`SELECT count(*)::int AS n FROM wallet_transactions WHERE member_id = 6 AND type = 'interest'`)).rows[0] as { n: number }).n, 4);
    await tx.execute(sql`SET CONSTRAINTS wallet_transactions_interest_shares IMMEDIATE`);

    // ── No interest on a lot over the ceiling ($1,000,000) ────────────────
    await recordManual(tx, { householdId: H, memberId: AVA, amountCents: INTEREST_CEILING_CENTS + 1, type: "manual_credit", description: "Lottery", bucket: "split", createdBy: by });
    await splitMoney(tx, { householdId: H, memberId: AVA, split: { invest: INTEREST_CEILING_CENTS + 1 }, createdBy: by });
    assert.ok((await payInterestDue(tx, at(700))).every(item => item.memberId !== AVA || item.cents < 100_000), "the huge lot earns nothing (Ava's small lots still do)");

    // ── A money reward (migration 0157) lands in To split, and goes with its kid ──
    const CLEO = 99;
    await tx.execute(sql`INSERT INTO family_members (id, household_id, name, role) VALUES (${CLEO}, 1, 'Cleo', 'child')`);
    await adjustPoints(tx, { householdId: H, memberId: CLEO, points: 100, note: "Saved up", createdBy: by });
    const [tenDollars] = await tx.insert(rewardsTable).values({ householdId: H, title: "$10", cost: 100, walletCents: 1000, createdBy: by }).returning();
    assert.equal((await redeemReward(tx, { householdId: H, memberId: CLEO, rewardId: tenDollars.id, decidedBy: by })).kind, "ok");
    const cleo = async () => (await balancesFor(tx, H, [CLEO])).get(CLEO)!;
    assert.deepEqual(await cleo(), { total: 1000, spend: 0, invest: 0, give: 0, toSplit: 1000 });
    assert.equal((await splitMoney(tx, { householdId: H, memberId: CLEO, split: { spend: 700, invest: 300 }, createdBy: by })).kind, "ok");
    assert.deepEqual(await cleo(), { total: 1000, spend: 700, invest: 300, give: 0, toSplit: 0 });
    await tx.execute(sql`DELETE FROM family_members WHERE id = ${CLEO}`);
    assert.equal(((await tx.execute(sql`SELECT count(*)::int AS n FROM reward_requests WHERE member_id = ${CLEO}`)).rows[0] as { n: number }).n, 0);

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("wallet buckets: ok");

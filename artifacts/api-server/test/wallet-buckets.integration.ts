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
  moveInvestToSpend,
  payInterestDue,
  recordManual,
  saveBucketSettings,
  splitMoney,
} from "../src/lib/walletBuckets";
import { BUCKET_DEFAULTS } from "../src/lib/walletBucketMath";

class Rollback extends Error {}

const DAY = 24 * 60 * 60 * 1000;
const migrations = await Promise.all([
  "0058_chore_points.sql",
  "0064_kids_requests_and_points_cash.sql",
  "0093_kid_routines.sql",
  "0131_wallet_buckets.sql",
].map(name => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8")));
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
    assert.deepEqual(split, { kind: "ok", split: { spend: 500, invest: 1000, give: 500 }, match: 500, total: 2000 });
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
    assert.deepEqual(await donateFromGive(tx, { householdId: H, memberId: SAM, cents: 400, to: "Food shelf", createdBy: by }), { kind: "ok", cents: 400 });
    assert.equal((await sam()).give, 600, "the match was never matched again");
    assert.equal((await sam()).total, 3350, "a donation leaves the wallet");
    // A parent's take from the wallet can't come out of Give: only To split or Spend, and no more than is there.
    assert.equal((await recordManual(tx, { householdId: H, memberId: SAM, amountCents: -2000, type: "manual_debit", description: "Toy", bucket: "spend", createdBy: by })).kind, "notEnough");
    assert.equal((await recordManual(tx, { householdId: H, memberId: SAM, amountCents: -250, type: "manual_debit", description: "Toy", bucket: "spend", createdBy: by })).kind, "ok");
    assert.equal((await sam()).spend, 1500);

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

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("wallet buckets: ok");

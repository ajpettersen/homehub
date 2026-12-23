// Taxes on kids' wallets and opened Invest money into Give (migration 0146,
// lib/walletBuckets.ts, lib/walletYearTax.ts) against a real Postgres, in a
// throwaway schema that's dropped at the end. Unlike the other wallet tests
// it commits (each call is its own transaction, as in the app), so two
// connections can bill the same year at once. Nothing touches the database's
// own tables.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { db as appDb, pool } from "@workspace/db";
import {
  askToSpend,
  balancesFor,
  bucketSettings,
  decideInvestAsk,
  giveComingFor,
  kidHistory,
  kidsBuckets,
  moveFromSpend,
  moveInvestToGive,
  moveInvestToSpend,
  pendingAsks,
  recordManual,
  saveBucketSettings,
  saveWallMoveRule,
  settleScreenMatches,
  splitMoney,
  taxLotsFor,
  taxReady,
  undoScreenSplit,
} from "../src/lib/walletBuckets";
import { investToGiveAtWall } from "../src/lib/kioskMoneyMove";
import { billFinishedYears, billYear, taxesSoFarFor } from "../src/lib/walletYearTax";
import { BUCKET_DEFAULTS, growthIn } from "../src/lib/walletBucketMath";

const migrations = await Promise.all([
  "0058_chore_points.sql",
  "0064_kids_requests_and_points_cash.sql",
  "0093_kid_routines.sql",
  "0131_wallet_buckets.sql",
  "0132_move_from_spend.sql",
  "0137_invest_daily_interest.sql",
].map(name => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8")));
const taxMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0146_wallet_taxes.sql"), "utf8");
const schemaName = `wallet_tax_test_${crypto.randomUUID().replaceAll("-", "")}`;

// Three connections of our own, each looking only at the throwaway schema.
const clients = [await pool.connect(), await pool.connect(), await pool.connect()];
const [main, second, third] = clients.map(client => drizzle(client) as unknown as typeof appDb);
let created = false;

async function rejects(statement: string, why: string, pattern?: RegExp) {
  await assert.rejects(main.execute(sql.raw(statement)), (error: { message?: string; cause?: { message?: string } }) =>
    !pattern || pattern.test(`${error.cause?.message ?? ""} ${error.message ?? ""}`), why);
}

const one = async <T,>(query: ReturnType<typeof sql>) => (await main.execute(query)).rows[0] as T;

try {
  await clients[0].query(`CREATE SCHEMA "${schemaName}"`);
  created = true;
  for (const client of clients) await client.query(`SET search_path TO "${schemaName}"`);
  await main.execute(sql.raw(`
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
      (1, 1, 'Sam', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Ava', 'child'),
      (5, 1, 'Ben', 'child'), (7, 1, 'Cal', 'child');
  `));
  for (const migration of migrations) await main.execute(sql.raw(migration));

  const H = 1;
  const H2 = 2;
  const SAM = 1;
  const OTHER = 3;
  const AVA = 4;
  const BEN = 5;
  const CAL = 7;
  const by = "parent";
  const balances = async (memberId: number) => (await balancesFor(main, H, [memberId])).get(memberId)!;
  // Lots opened now (test schema only: a real lot waits its lock days).
  const openLots = async (memberId: number) => {
    await main.execute(sql`ALTER TABLE wallet_invest_lots DROP CONSTRAINT IF EXISTS wallet_invest_lots_unlock_after_deposit`);
    await main.execute(sql`UPDATE wallet_invest_lots SET unlocks_at = now() - interval '1 second' WHERE member_id = ${memberId}`);
  };
  const lotIds = async (memberId: number) =>
    ((await main.execute(sql`SELECT id FROM wallet_invest_lots WHERE member_id = ${memberId} ORDER BY deposited_at, id`)).rows as Array<{ id: number }>)
      .map(row => Number(row.id));
  // A day's interest on a lot, as the job writes it (a wallet row and its share for that day).
  let day = 0;
  const addInterest = async (householdId: number, memberId: number, lotId: number, cents: number, at = "now()") => {
    day += 1;
    await main.execute(sql.raw(`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
        VALUES (${householdId}, ${memberId}, ${cents}, 'interest', 'Interest', 'interest', ${at}) RETURNING id)
      INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, mark, wallet_transaction_id, created_by, created_at)
      SELECT ${householdId}, ${memberId}, 'invest', ${cents}, 'daily_interest', ${lotId}, ${day}, id, 'interest', ${at} FROM w`));
  };
  const invest = async (memberId: number, cents: number) => {
    await recordManual(main, { householdId: H, memberId, amountCents: cents, type: "manual_credit", description: "Birthday", bucket: "split", createdBy: by });
    assert.equal((await splitMoney(main, { householdId: H, memberId, split: { invest: cents }, createdBy: by })).kind, "ok");
  };

  // ── Before 0146: no tax, and no moving Invest money to Give ─────────────
  assert.equal(await taxReady(main), false);
  assert.equal((await bucketSettings(main, H)).investTaxPct, 0, "no tax before 0146");
  assert.deepEqual(await moveInvestToGive(main, { householdId: H, memberId: SAM, cents: 100, createdBy: by }), { kind: "notReady" });

  await main.execute(sql.raw(taxMigration));
  await main.execute(sql.raw(taxMigration));
  assert.equal(await taxReady(main), true, "0146 is in (and safe to run twice)");
  const settings = await bucketSettings(main, H);
  assert.equal(settings.investTaxPct, 25, "25% on growth by default");
  assert.equal(settings.incomeTaxPct, 25, "25% a year by default");

  // ── Settings ───────────────────────────────────────────────────────────
  await saveBucketSettings(main, H, { ...settings, investTaxPct: 30, incomeTaxPct: 10 }, by);
  assert.deepEqual(await bucketSettings(main, H), { ...BUCKET_DEFAULTS, investTaxPct: 30, incomeTaxPct: 10 }, "both rates saved, the rest kept");
  await main.execute(sql.raw(taxMigration));
  assert.equal((await bucketSettings(main, H)).investTaxPct, 30, "running 0146 again keeps a rate a parent set");
  await rejects(`UPDATE wallet_bucket_settings SET invest_tax_pct = 101 WHERE household_id = 1`, "at most 100%");
  await rejects(`UPDATE wallet_bucket_settings SET income_tax_pct = -1 WHERE household_id = 1`, "never below 0");
  await saveBucketSettings(main, H, { ...settings, investTaxPct: 25, incomeTaxPct: 25 }, by);

  // ── Growth tax: a kid's ask, approved ───────────────────────────────────
  await invest(SAM, 3000);
  await invest(SAM, 1000);
  await openLots(SAM);
  const [lotA, lotB] = await lotIds(SAM);
  await addInterest(H, SAM, lotA, 120);
  await addInterest(H, SAM, lotB, 40);
  let [sam] = (await kidsBuckets(main, H)).filter(kid => kid.memberId === SAM);
  assert.equal(sam.invest.growth, 160, "what Invest has earned and still holds");
  assert.deepEqual(sam.invest.open, [{ cents: 3120, growth: 120, carry: 0 }, { cents: 1040, growth: 40, carry: 0 }], "the open lots, oldest first");

  const ask1 = await askToSpend(main, { householdId: H, memberId: SAM, amountCents: 1560, source: "screen" });
  const ask2 = await askToSpend(main, { householdId: H, memberId: SAM, amountCents: 2000, source: "screen" });
  assert.ok(ask1.kind === "ok" && ask2.kind === "ok");
  let asks = await pendingAsks(main, H);
  assert.deepEqual(asks.map(ask => [ask.amountCents, ask.growthCents, ask.taxCents]), [
    [1560, 60, 15], // half of lot A: half its growth
    [2000, 76, 19], // the rest of A (60) and 440 of B (16.9 → 16)
  ], "each ask's estimate, as if the waiting asks were approved oldest first");
  [sam] = (await kidsBuckets(main, H)).filter(kid => kid.memberId === SAM);
  assert.deepEqual(sam.invest.open, [{ cents: 600, growth: 24, carry: 0 }], "what a move would take next, after the asks");

  const approved = await decideInvestAsk(main, { householdId: H, requestId: ask1.id, approve: true, decidedBy: by });
  assert.deepEqual(approved, { kind: "ok", memberId: SAM, amountCents: 1560, status: "approved", tax: 15, growth: 60 });
  assert.deepEqual(await balances(SAM), { total: 4160 - 15, spend: 1545, invest: 2600, give: 0, toSplit: 0 }, "$15.45 lands in Spend; the tax left the wallet");
  const taxRow = await one<{ cents: number; text: string; type: string }>(sql`
    SELECT w.amount_cents AS cents, w.description AS text, w.type FROM wallet_bucket_entries e
    JOIN wallet_transactions w ON w.id = e.wallet_transaction_id WHERE e.kind = 'tax' AND e.invest_request_id = ${ask1.id}`);
  assert.deepEqual(taxRow, { cents: -15, text: "Tax on growth", type: "tax" }, "the tax is its own wallet row, tied to the move");
  const history = await kidHistory(main, H, SAM, 20);
  const moveLine = history.find(line => line.text.startsWith("Moved $15.60 from Invest"));
  assert.equal(moveLine?.text, "Moved $15.60 from Invest · tax on growth $0.15");
  assert.equal(moveLine?.cents, 1545, "the line shows what landed");
  assert.ok(!history.some(line => line.text === "Tax on growth"), "the tax isn't a second line");

  // The database: one tax per move, never on its own, never in.
  await rejects(`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, -1, 'tax', 'x', 'x') RETURNING id)
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, invest_request_id, created_by)
    SELECT 1, 1, 'spend', -1, 'tax', id, ${ask1.id}, 'x' FROM w`, "a second tax on the same move", /wallet_bucket_entries_tax_unique/);
  await rejects(`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, -1, 'tax', 'x', 'x') RETURNING id)
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, invest_request_id, created_by)
    SELECT 1, 1, 'spend', -1, 'tax', id, ${ask2.id}, 'x' FROM w`, "a tax on a move not made", /does not fit its move/);
  await rejects(`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, -5, 'tax', 'x', 'x')`,
    "a tax row without its Spend entry", /exactly its Spend entry/);
  await rejects(`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 1, 5, 'tax', 'x', 'x')`,
    "a tax is money going out");
  await rejects(`INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, growth_cents, created_by)
    VALUES (1, 1, 'invest', -100, 'to_spend', ${lotB}, 50, 'x')`, "more growth than the lot earned", /more growth/);

  // The rate changed before the second ask was approved: approving works it out now.
  await saveBucketSettings(main, H, { ...settings, investTaxPct: 50 }, by);
  asks = await pendingAsks(main, H);
  assert.deepEqual(asks.map(ask => [ask.amountCents, ask.growthCents, ask.taxCents]), [[2000, 76, 38]], "the estimate follows the rate");
  const approved2 = await decideInvestAsk(main, { householdId: H, requestId: ask2.id, approve: true, decidedBy: by });
  assert.ok(approved2.kind === "ok" && approved2.tax === 38 && approved2.growth === 76);
  assert.equal((await balances(SAM)).spend, 1545 + 2000 - 38);

  // A parent's own move pays the same tax, tied to an approved ask of its own.
  const direct = await moveInvestToSpend(main, { householdId: H, memberId: SAM, cents: 300, createdBy: by });
  assert.deepEqual(direct, { kind: "ok", cents: 300, growth: 12, tax: 6 }, "half of what's left of lot B: half its 24 growth, at 50%");
  const appAsk = await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM wallet_invest_requests WHERE source = 'app' AND status = 'approved'`);
  assert.equal(appAsk.n, 1);
  assert.equal((await moveInvestToSpend(main, { householdId: H, memberId: SAM, cents: 301, createdBy: by })).kind, "notEnough");

  // Fractions of a cent wait in the lot. 25%: 75 of 300 (growth 12) is 3 of growth, 0.75 cents of tax.
  await saveBucketSettings(main, H, { ...settings, investTaxPct: 25 }, by);
  assert.deepEqual(await moveInvestToSpend(main, { householdId: H, memberId: SAM, cents: 75, createdBy: by }), { kind: "ok", cents: 75, growth: 3, tax: 0 });
  assert.equal((await one<{ carry: number }>(sql`SELECT tax_carry AS carry FROM wallet_invest_lots WHERE id = ${lotB}`)).carry, 750_000);
  assert.deepEqual(await moveInvestToSpend(main, { householdId: H, memberId: SAM, cents: 75, createdBy: by }), { kind: "ok", cents: 75, growth: 3, tax: 1 },
    "the next 0.75 makes a cent");
  assert.equal((await one<{ carry: number }>(sql`SELECT tax_carry AS carry FROM wallet_invest_lots WHERE id = ${lotB}`)).carry, 500_000);
  // 0% is off.
  await saveBucketSettings(main, H, { ...settings, investTaxPct: 0 }, by);
  assert.deepEqual(await moveInvestToSpend(main, { householdId: H, memberId: SAM, cents: 150, createdBy: by }), { kind: "ok", cents: 150, growth: 6, tax: 0 });
  assert.equal((await balances(SAM)).invest, 0, "every cent moved");
  const samLots = await taxLotsFor(main, H, [SAM], true);
  assert.deepEqual(samLots.map(lot => [lot.amountCents, lot.growthOut, growthIn(lot)]), [[0, 120, 0], [0, 40, 0]], "every cent of growth counted once");
  await saveBucketSettings(main, H, { ...settings, investTaxPct: 25 }, by);

  // ── Opened Invest money into Give: tax-free, matched, undoable at the wall ──
  await invest(AVA, 2000);
  await openLots(AVA);
  const [avaLot] = await lotIds(AVA);
  await addInterest(H, AVA, avaLot, 100);
  const avaAsk = await askToSpend(main, { householdId: H, memberId: AVA, amountCents: 500, source: "screen" });
  assert.equal(avaAsk.kind, "ok");
  assert.deepEqual(await moveInvestToGive(main, { householdId: H, memberId: AVA, cents: 1700, createdBy: by, source: "app" }),
    { kind: "notEnough", movable: 1600 }, "a waiting ask keeps its money");
  assert.equal((await moveInvestToGive(main, { householdId: H, memberId: AVA, cents: 1.5, createdBy: by })).kind, "invalid");
  assert.equal((await moveInvestToGive(main, { householdId: H, memberId: AVA, cents: 0, createdBy: by })).kind, "invalid");
  assert.equal((await moveInvestToGive(main, { householdId: H2, memberId: AVA, cents: 100, createdBy: by })).kind, "missing", "another household's kid");
  assert.deepEqual(await moveInvestToGive(main, { householdId: H, memberId: AVA, cents: 1050, createdBy: by, source: "app" }),
    { kind: "ok", cents: 1050, growth: 50, match: 1050, splitId: null, matchPending: false }, "in the app: matched at once, no tax");
  assert.deepEqual(await balances(AVA), { total: 2100 + 1050, spend: 0, invest: 1050, give: 2100, toSplit: 0 });
  assert.equal((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM wallet_transactions WHERE member_id = ${AVA} AND type = 'tax'`)).n, 0, "Give is tax-free");
  asks = await pendingAsks(main, H);
  assert.deepEqual(asks.map(ask => [ask.amountCents, ask.growthCents, ask.taxCents]), [[500, 23, 5]], "the ask's tax: on what's left of the growth");

  // At the wall: 15 s to undo, the match after that.
  const wall = await investToGiveAtWall(main, { householdId: H, memberId: AVA, cents: 300 });
  assert.ok(wall.kind === "ok" && wall.splitId !== null && wall.matchPending && wall.match === 300 && wall.growth === 14);
  assert.deepEqual((await giveComingFor(main, H, [AVA])).get(AVA), { put: 300, match: 300 }, "shown doubled at once");
  assert.equal((await one<{ source: string }>(sql`SELECT source FROM wallet_screen_splits WHERE id = ${wall.splitId}`)).source, "invest");
  // The parent's wall limit covers it too.
  await saveWallMoveRule(main, H, { rule: "cap", limitCents: 400 }, by);
  assert.deepEqual(await investToGiveAtWall(main, { householdId: H, memberId: AVA, cents: 200 }), { kind: "over_cap" });
  await saveWallMoveRule(main, H, { rule: "none" }, by);
  const undone = await undoScreenSplit(main, { householdId: H, splitId: wall.splitId!, createdBy: "wall-screen" });
  assert.deepEqual(undone, { kind: "ok", memberId: AVA, total: 300, fromSpend: false, fromInvest: true });
  assert.deepEqual(await balances(AVA), { total: 3150, spend: 0, invest: 1050, give: 2100, toSplit: 0 }, "back in Invest");
  const [avaAfter] = await taxLotsFor(main, H, [AVA], true);
  assert.equal(growthIn(avaAfter), 50, "with its growth: it's taxed if it later goes to Spend");
  assert.deepEqual(await undoScreenSplit(main, { householdId: H, splitId: wall.splitId!, createdBy: "wall-screen" }), { kind: "changed" }, "once");
  assert.deepEqual(await settleScreenMatches(main, new Date(Date.now() + 25_000), H), [], "an undone move is never matched");
  await rejects(`INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, split_id, growth_cents, created_by)
    VALUES (1, 4, 'invest', 10, 'undo', ${avaLot}, ${wall.splitId}, 0, 'x')`, "no second way back into the lot");
  const kept = await investToGiveAtWall(main, { householdId: H, memberId: AVA, cents: 200 });
  assert.ok(kept.kind === "ok" && kept.splitId !== null);
  assert.equal((await settleScreenMatches(main, new Date(Date.now() + 25_000), H)).find(item => item.memberId === AVA)?.cents, 200);
  assert.deepEqual(await undoScreenSplit(main, { householdId: H, splitId: kept.splitId!, createdBy: "wall-screen" }), { kind: "changed" }, "never after the match");
  assert.equal((await balances(AVA)).give, 2100 + 400);
  // Only opened money: a new lot is locked.
  await invest(AVA, 100);
  const locked = (await lotIds(AVA)).at(-1)!;
  await rejects(`INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, lot_id, growth_cents, created_by)
    VALUES (1, 4, 'invest', -10, 'to_give', ${locked}, 0, 'x')`, "a locked lot can't go to Give", /still locked/);
  assert.ok((await kidHistory(main, H, AVA, 20)).some(line => line.text === "Moved from Invest" && line.bucket === "give"));

  // ── The yearly tax ───────────────────────────────────────────────────────
  // Ben's year (the household's clock is Chicago's):
  const row = (memberId: number, cents: number, type: string, at: string, householdId = H) =>
    main.execute(sql.raw(`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
      VALUES (${householdId}, ${memberId}, ${cents}, '${type}', 'x', 'x', '${at}')`));
  await row(BEN, 2000, "chore_reward", "2027-03-01T12:00:00Z"); // counted: a paid chore
  await row(BEN, 1000, "points", "2027-06-01T12:00:00Z"); // counted: stars into money
  await row(BEN, 5000, "manual_credit", "2027-04-01T12:00:00Z"); // not: a parent's credit ("Allowance")
  await row(BEN, -500, "adjustment", "2027-08-01T12:00:00Z"); // not: a parent's fix
  await row(BEN, 700, "chore_reward", "2026-12-31T23:00:00Z"); // not: 2026
  await row(BEN, 400, "chore_reward", "2028-01-01T03:00:00Z"); // counted: still Dec 31 in Chicago
  await row(BEN, 900, "chore_reward", "2028-01-01T07:00:00Z"); // not: Jan 1 in Chicago
  await invest(BEN, 1000);
  await addInterest(H, BEN, (await lotIds(BEN))[0], 300, "'2027-05-01T12:00:00Z'"); // not: interest
  // Give: $8 of his own and the $8 match, then a $6 donation (half his own).
  await main.execute(sql.raw(`
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by, created_at)
      VALUES (1, 5, 'give', 800, 'split', 'x', '2027-02-01T12:00:00Z');
    WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
      VALUES (1, 5, 800, 'match', 'Matched', 'x', '2027-02-01T12:00:00Z') RETURNING id)
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by, created_at)
      SELECT 1, 5, 'give', 800, 'match', id, 'x', '2027-02-01T12:00:00Z' FROM w;
    WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
      VALUES (1, 5, -600, 'donation', 'Donated to the food shelf', 'x', '2027-07-01T12:00:00Z') RETURNING id)
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by, created_at)
      SELECT 1, 5, 'give', -600, 'donation', id, 'x', '2027-07-01T12:00:00Z' FROM w;
  `));
  const chicago = "America/Chicago";
  const soFar = await taxesSoFarFor(main, H, [BEN], chicago, new Date("2027-12-31T12:00:00Z"));
  assert.deepEqual(soFar.get(BEN), { year: 2027, earned: 3400, donated: 300, taxable: 3100, ratePct: 25, cents: 775 },
    "paid chores and stars, less his own half of the donation");
  assert.equal((await taxesSoFarFor(main, H, [BEN], "UTC", new Date("2027-12-31T12:00:00Z"))).get(BEN)?.earned, 3000,
    "on UTC's clock the 9 PM chore is next year's");
  assert.equal((await taxesSoFarFor(main, H, [BEN], chicago, new Date("2026-12-23T12:00:00Z"))).size, 0, "nothing before 2027");

  // Billed once Dec 31 has ended on the household's clock, from two connections at once.
  assert.deepEqual(await billYear(main, { householdId: H, memberId: BEN, year: 2027, timeZone: chicago, now: new Date("2028-01-01T03:00:00Z") }),
    { kind: "notDue" }, "still Dec 31 in Chicago");
  const after = new Date("2028-01-01T07:00:00Z");
  const both = await Promise.all([
    billYear(second, { householdId: H, memberId: BEN, year: 2027, timeZone: chicago, now: after }),
    billYear(third, { householdId: H, memberId: BEN, year: 2027, timeZone: chicago, now: after }),
  ]);
  assert.deepEqual(both.map(result => result.kind).sort(), ["billed", "exists"], "two runs at once bill it once");
  assert.equal((await billYear(main, { householdId: H, memberId: BEN, year: 2027, timeZone: chicago, now: after })).kind, "exists");
  const bills = await one<{ n: number; taxes: number }>(sql`SELECT
      (SELECT count(*)::int FROM wallet_tax_bills WHERE member_id = ${BEN}) AS n,
      (SELECT count(*)::int FROM wallet_transactions WHERE member_id = ${BEN} AND type = 'tax') AS taxes`);
  assert.deepEqual(bills, { n: 1, taxes: 1 });
  await rejects(`INSERT INTO wallet_tax_bills (household_id, member_id, tax_year, earned_cents, donated_cents, taxable_cents, rate_pct, bill_cents)
    VALUES (1, 5, 2027, 0, 0, 0, 25, 0)`, "one bill per kid per year", /wallet_tax_bills_once/);
  await rejects(`INSERT INTO wallet_tax_bills (household_id, member_id, tax_year, earned_cents, donated_cents, taxable_cents, rate_pct, bill_cents)
    VALUES (1, 5, 2026, 0, 0, 0, 25, 0)`, "no bill before 2027");
  // Taken from Spend, which had nothing: he owes it.
  assert.equal((await balances(BEN)).spend, -775, "Spend can go below zero");
  assert.equal((await moveFromSpend(main, { householdId: H, memberId: BEN, move: { give: 1 }, createdBy: by })).kind, "invalid", "nothing moves out of an empty Spend");
  const billLine = (await kidHistory(main, H, BEN, 30)).find(line => line.text.startsWith("2027 taxes"));
  assert.deepEqual([billLine?.text, billLine?.cents, billLine?.bucket], ["2027 taxes: 25% of $34.00 earned, less $3.00 donated", -775, "spend"]);
  await rejects(`WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by) VALUES (1, 5, -10, 'tax', 'x', 'x') RETURNING id)
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by)
    SELECT 1, 5, 'spend', -10, 'year_tax', id, 'x' FROM w`, "a year's tax without its bill", /does not match its bill/);

  // Cal gave more than he earned: nothing taxable, a $0 bill and no wallet row.
  await row(CAL, 1000, "chore_reward", "2027-05-01T12:00:00Z");
  await main.execute(sql.raw(`
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, created_by, created_at)
      VALUES (1, 7, 'give', 2000, 'split', 'x', '2027-05-02T12:00:00Z');
    WITH w AS (INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, created_by, created_at)
      VALUES (1, 7, -2000, 'donation', 'Donated to the zoo', 'x', '2027-06-01T12:00:00Z') RETURNING id)
    INSERT INTO wallet_bucket_entries (household_id, member_id, bucket, amount_cents, kind, wallet_transaction_id, created_by, created_at)
      SELECT 1, 7, 'give', -2000, 'donation', id, 'x', '2027-06-01T12:00:00Z' FROM w;
  `));
  // The other household has the yearly tax off.
  await saveBucketSettings(main, H2, { ...BUCKET_DEFAULTS, incomeTaxPct: 0 }, by);
  await row(OTHER, 1000, "chore_reward", "2027-05-01T12:00:00Z", H2);

  // The job: each household on its own clock (H in Chicago, H2 in UTC).
  const zonesFor = async (ids: number[]) => new Map(ids.map(id => [id, id === H ? chicago : "UTC"]));
  const early = await billFinishedYears(main, zonesFor, new Date("2028-01-01T03:00:00Z"));
  assert.deepEqual(early, [{ householdId: H2, memberId: OTHER, year: 2027, cents: 0 }], "only the household whose year has ended; 0% bills 0");
  const late = await billFinishedYears(main, zonesFor, new Date("2028-01-02T12:00:00Z"));
  assert.deepEqual(late, [{ householdId: H, memberId: CAL, year: 2027, cents: 0 }], "Ben's year was already billed");
  assert.deepEqual(await billFinishedYears(main, zonesFor, new Date("2028-01-02T13:00:00Z")), [], "and never again");
  const cal = await one<{ earned: number; donated: number; taxable: number; bill: number; wallet: number | null }>(sql`
    SELECT earned_cents AS earned, donated_cents AS donated, taxable_cents AS taxable, bill_cents AS bill, wallet_transaction_id AS wallet
    FROM wallet_tax_bills WHERE member_id = ${CAL}`);
  assert.deepEqual(cal, { earned: 1000, donated: 2000, taxable: 0, bill: 0, wallet: null }, "taxable never goes below zero");
  assert.equal((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM wallet_transactions WHERE member_id = ${CAL} AND type = 'tax'`)).n, 0);
  const otherBill = await one<{ rate: number; bill: number }>(sql`SELECT rate_pct AS rate, bill_cents AS bill FROM wallet_tax_bills WHERE member_id = ${OTHER}`);
  assert.deepEqual(otherBill, { rate: 0, bill: 0 }, "0% is off");

  // ── Bills are kept as written ───────────────────────────────────────────
  await rejects(`UPDATE wallet_tax_bills SET rate_pct = 0 WHERE member_id = ${BEN}`, "a bill never changes", /yearly tax bills are kept/);
  await rejects(`UPDATE wallet_tax_bills SET member_id = ${AVA} WHERE member_id = ${BEN}`, "nor moves to another kid", /yearly tax bills are kept/);
  await rejects(`DELETE FROM wallet_tax_bills WHERE member_id = ${BEN}`, "nor goes away", /yearly tax bills are kept/);
  // Only the member merge moves or drops one, under its setting (0072's
  // homehub.member_merge, 'dropped>kept'), with lib/memberMerge.ts's two statements.
  const DEE = 8;
  const DEE_COPY = 9;
  await main.execute(sql.raw(`
    INSERT INTO family_members (id, household_id, name, role) VALUES (${DEE}, 1, 'Dee', 'child'), (${DEE_COPY}, 1, 'Dee B', 'child');
    INSERT INTO wallet_tax_bills (household_id, member_id, tax_year, earned_cents, donated_cents, taxable_cents, rate_pct, bill_cents) VALUES
      (1, ${DEE}, 2027, 100, 100, 0, 25, 0), (1, ${DEE_COPY}, 2027, 200, 200, 0, 25, 0), (1, ${DEE_COPY}, 2028, 300, 300, 0, 25, 0);
  `));
  const merging = (setting: string, statements: string) => main.transaction(async tx => {
    await tx.execute(sql`SELECT set_config('homehub.member_merge', ${setting}, true)`);
    await tx.execute(sql.raw(statements));
  });
  const billKept = (error: { message?: string; cause?: { message?: string } }) =>
    /yearly tax bills are kept/.test(`${error.cause?.message ?? ""} ${error.message ?? ""}`);
  await assert.rejects(merging(`${DEE_COPY}>${DEE}`, `DELETE FROM wallet_tax_bills WHERE member_id = ${DEE_COPY} AND tax_year = 2028`), billKept,
    "the kept kid has no 2028 bill: the copy's isn't dropped");
  await assert.rejects(merging(`${DEE}>${DEE_COPY}`, `DELETE FROM wallet_tax_bills WHERE member_id = ${DEE_COPY} AND tax_year = 2027`), billKept,
    "only the dropped copy's bill");
  await assert.rejects(merging(`${DEE_COPY}>${CAL}`, `UPDATE wallet_tax_bills SET member_id = ${DEE} WHERE member_id = ${DEE_COPY} AND tax_year = 2028`), billKept,
    "only to the kid the merge keeps");
  await assert.rejects(merging(`${DEE_COPY}>${DEE}`, `UPDATE wallet_tax_bills SET member_id = ${DEE}, rate_pct = 0 WHERE member_id = ${DEE_COPY} AND tax_year = 2028`), billKept,
    "the kid and nothing else");
  await merging(`${DEE_COPY}>${DEE}`, `
    DELETE FROM wallet_tax_bills d WHERE d.member_id = ${DEE_COPY}
      AND EXISTS (SELECT 1 FROM wallet_tax_bills k WHERE k.member_id = ${DEE} AND k.tax_year = d.tax_year);
    UPDATE wallet_tax_bills SET member_id = ${DEE} WHERE member_id = ${DEE_COPY} AND household_id = 1;
  `);
  const deeBills = (await main.execute(sql`SELECT member_id, tax_year, earned_cents FROM wallet_tax_bills WHERE member_id IN (${DEE}, ${DEE_COPY}) ORDER BY tax_year`)).rows as
    Array<{ member_id: number; tax_year: number; earned_cents: number }>;
  assert.deepEqual(deeBills.map(bill => [bill.member_id, bill.tax_year, bill.earned_cents]), [[DEE, 2027, 100], [DEE, 2028, 300]],
    "both billed for 2027: the kept kid's stays; only the copy billed for 2028: it moves");
  await rejects(`UPDATE wallet_tax_bills SET member_id = ${DEE_COPY} WHERE member_id = ${DEE}`, "the setting ends with the merge", /yearly tax bills are kept/);
  // Removing the kid removes their bills.
  await main.execute(sql`DELETE FROM family_members WHERE id IN (${DEE}, ${DEE_COPY})`);
  assert.equal((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM wallet_tax_bills WHERE member_id = ${DEE}`)).n, 0);
} finally {
  if (created) await clients[0].query(`DROP SCHEMA "${schemaName}" CASCADE`);
  for (const client of clients) client.release();
  await pool.end();
}
console.log("wallet taxes: ok");

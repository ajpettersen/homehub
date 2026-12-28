// The chore points ledger against a real Postgres: everything runs inside one
// transaction, in a throwaway schema built from migration 0058, and is rolled
// back at the end, so the database the test points at is left untouched.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, pool, choresTable, rewardRequestsTable } from "@workspace/db";
import {
  adjustPoints,
  approveRewardRequest,
  awardChorePoints,
  balanceOf,
  childPointSummaries,
  declineRewardRequest,
  MAX_PENDING_PER_KID,
  parseChorePoints,
  parseRewardFields,
  parseRewardWalletCents,
  redeemReward,
  requestReward,
  starsEarnedLately,
  takeBackChorePoints,
  updateReward,
} from "../src/lib/chorePoints";

import { completeChoreTx } from "../src/routes/chores";

class Rollback extends Error {}

// Pure parsing first.
assert.deepEqual(parseChorePoints(undefined), { ok: true, value: undefined });
assert.deepEqual(parseChorePoints(15), { ok: true, value: 15 });
assert.equal(parseChorePoints(-1).ok, false);
assert.equal(parseChorePoints(2.5).ok, false);
assert.equal(parseChorePoints(1001).ok, false);
assert.equal(parseChorePoints(null).ok, false);
assert.deepEqual(parseRewardFields("  Pick   dinner ", "100"), { ok: true, title: "Pick dinner", cost: 100 });
assert.equal(parseRewardFields("", 10).ok, false);
assert.equal(parseRewardFields("x".repeat(61), 10).ok, false);
assert.equal(parseRewardFields("Movie", 0).ok, false);
assert.deepEqual(parseRewardWalletCents(undefined), { ok: true, value: undefined });
assert.deepEqual(parseRewardWalletCents(null), { ok: true, value: null });
assert.deepEqual(parseRewardWalletCents(1000), { ok: true, value: 1000 });
for (const bad of [0, -5, 1.5, 100_001, "1000", "", true]) assert.equal(parseRewardWalletCents(bad).ok, false);

const schemaName = `points_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(
  path.resolve(process.cwd(), "../../lib/db/migrations/0058_chore_points.sql"),
  "utf8",
);
// 0064 adds the wallet link to the same ledger; the schema code expects it.
const migration0064 = await readFile(
  path.resolve(process.cwd(), "../../lib/db/migrations/0064_kids_requests_and_points_cash.sql"),
  "utf8",
);
// 0093 adds kids' routines and their column on the ledger; the schema code expects it.
const migration0093 = await readFile(
  path.resolve(process.cwd(), "../../lib/db/migrations/0093_kid_routines.sql"),
  "utf8",
);
// 0126 adds chores' start dates.
const migration0126 = await readFile(
  path.resolve(process.cwd(), "../../lib/db/migrations/0126_chore_start_date.sql"),
  "utf8",
);
// 0077 adds the up-for-grabs columns to chores.
const migration0077 = await readFile(
  path.resolve(process.cwd(), "../../lib/db/migrations/0077_chores_up_for_grabs.sql"),
  "utf8",
);
// 0157 lets a reward pay the wallet.
const migration0157 = await readFile(
  path.resolve(process.cwd(), "../../lib/db/migrations/0157_money_rewards.sql"),
  "utf8",
);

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
      CREATE TABLE chores (
        id serial PRIMARY KEY,
        title text NOT NULL,
        assignee_id integer,
        property_id integer NOT NULL,
        frequency text NOT NULL DEFAULT 'weekly',
        due_date date,
        completed_at timestamptz,
        completed_by text,
        points integer NOT NULL DEFAULT 10,
        reward_cents integer NOT NULL DEFAULT 0,
        bundle_items jsonb NOT NULL DEFAULT '[]',
        status text NOT NULL DEFAULT 'open',
        completion_note text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO households (id) VALUES (1), (2);
      INSERT INTO properties (id, household_id) VALUES (1, 1);
      INSERT INTO family_members (id, household_id, name, role) VALUES
        (1, 1, 'Sam', 'child'), (2, 1, 'Mom', 'parent'), (3, 2, 'Other kid', 'child'), (4, 1, 'Ava', 'child');
    `));
    await tx.execute(sql.raw(`
      CREATE TABLE wallet_transactions (
        id serial PRIMARY KEY, household_id integer NOT NULL, member_id integer NOT NULL,
        amount_cents integer NOT NULL, type text NOT NULL, description text NOT NULL,
        chore_id integer, occurrence_key text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE kiosk_reminders (id serial PRIMARY KEY, household_id integer NOT NULL);
      CREATE TABLE grocery_lists (id serial PRIMARY KEY);
    `));
    await tx.execute(sql.raw(migration));
    await tx.execute(sql.raw(migration0064));
    await tx.execute(sql.raw(migration0077));
    await tx.execute(sql.raw(migration0093));
    await tx.execute(sql.raw(migration0126));
    await tx.execute(sql.raw(migration0157));
    await tx.execute(sql.raw(migration0157)); // safe to run twice

    const H = 1;
    const SAM = 1;
    const by = "parent";

    async function completeChore(id: number, at: Date) {
      const [chore] = await tx.update(choresTable)
        .set({ completedAt: at, status: "approved" })
        .where(eq(choresTable.id, id)).returning();
      return chore;
    }

    // ── A chore that hasn't started can't be checked off (0126) ───────────
    const [piano] = await tx.insert(choresTable).values({
      title: "Piano", assigneeId: SAM, propertyId: 1, points: 7, frequency: "daily",
      dueDate: "2026-12-14", startDate: "2026-12-14",
    }).returning();
    const early = await completeChoreTx(piano.id, { householdId: H, propertyIds: [1] }, "Sam", null, "2026-12-13", tx);
    assert.deepEqual(early, { kind: "conflict", error: "That chore hasn't started yet" });
    assert.equal(await balanceOf(tx, H, SAM), 0, "no stars before it starts");
    const onTime = await completeChoreTx(piano.id, { householdId: H, propertyIds: [1] }, "Sam", null, "2026-12-14", tx);
    assert.equal(onTime.kind, "ok");
    assert.equal(onTime.kind === "ok" && onTime.pointsEarned, 7);
    await tx.execute(sql.raw(`DELETE FROM point_transactions WHERE chore_id = ${piano.id}; DELETE FROM chores WHERE id = ${piano.id}`));

        // ── Chore points: earned once per completion ──────────────────────────
    const [dishes] = await tx.insert(choresTable).values({
      title: "Dishes", assigneeId: SAM, propertyId: 1, points: 10,
    }).returning();
    const first = await completeChore(dishes.id, new Date("2026-12-01T10:00:00Z"));
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: first, createdBy: by }), 10);
    // Approving / retrying the same completion credits nothing more.
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: first, createdBy: by }), 0);
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: first, createdBy: by }), 0);
    assert.equal(await balanceOf(tx, H, SAM), 10);

    // Points never go to a parent, another household's kid, or for 0-point chores.
    const [adultChore] = await tx.insert(choresTable).values({ title: "Taxes", assigneeId: 2, propertyId: 1 }).returning();
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: await completeChore(adultChore.id, new Date()), createdBy: by }), 0);
    const [foreignChore] = await tx.insert(choresTable).values({ title: "Sneaky", assigneeId: 3, propertyId: 1 }).returning();
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: await completeChore(foreignChore.id, new Date()), createdBy: by }), 0);
    const [freeChore] = await tx.insert(choresTable).values({ title: "Free", assigneeId: SAM, propertyId: 1, points: 0 }).returning();
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: await completeChore(freeChore.id, new Date()), createdBy: by }), 0);
    assert.equal(await balanceOf(tx, H, SAM), 10);

    // ── Un-approve (take back): once, and the chore reopens ─────────────
    const [earned] = await tx.execute<{ id: number }>(sql`SELECT id FROM point_transactions WHERE chore_id = ${dishes.id} AND type = 'chore'`)
      .then(result => result.rows);
    const back = await takeBackChorePoints(tx, { householdId: H, transactionId: earned.id, createdBy: by });
    assert.equal(back.kind, "ok");
    assert.equal(back.kind === "ok" && back.reopened, true);
    assert.equal((await takeBackChorePoints(tx, { householdId: H, transactionId: earned.id, createdBy: by })).kind, "already");
    assert.equal(await balanceOf(tx, H, SAM), 0);
    const [reopened] = await tx.select().from(choresTable).where(eq(choresTable.id, dishes.id));
    assert.equal(reopened.status, "open");
    assert.equal(reopened.completedAt, null);
    // Another household can't take back Sam's points.
    assert.equal((await takeBackChorePoints(tx, { householdId: 2, transactionId: earned.id, createdBy: by })).kind, "missing");

    // Doing it again for real is a new completion and earns again, once.
    const second = await completeChore(dishes.id, new Date("2026-12-02T10:00:00Z"));
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: second, createdBy: by }), 10);
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: second, createdBy: by }), 0);
    assert.equal(await balanceOf(tx, H, SAM), 10);

    // Taking back an older completion leaves the current one done.
    const third = await completeChore(dishes.id, new Date("2026-12-03T10:00:00Z"));
    await awardChorePoints(tx, { householdId: H, chore: third, createdBy: by });
    const [secondRow] = await tx.execute<{ id: number }>(sql`SELECT id FROM point_transactions WHERE chore_id = ${dishes.id} AND type = 'chore' AND occurrence_key = ${String(second.completedAt!.getTime())}`)
      .then(result => result.rows);
    const olderBack = await takeBackChorePoints(tx, { householdId: H, transactionId: secondRow.id, createdBy: by });
    assert.equal(olderBack.kind === "ok" && olderBack.reopened, false);
    assert.equal(await balanceOf(tx, H, SAM), 10);

    // A paid chore keeps its money approval separate: taking back its points
    // doesn't reopen it.
    const [paid] = await tx.insert(choresTable).values({
      title: "Mow", assigneeId: SAM, propertyId: 1, points: 40, rewardCents: 500,
    }).returning();
    const paidDone = await completeChore(paid.id, new Date("2026-12-04T10:00:00Z"));
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: paidDone, createdBy: by }), 40);
    assert.equal(await awardChorePoints(tx, { householdId: H, chore: paidDone, createdBy: by }), 0);
    assert.equal(await balanceOf(tx, H, SAM), 50);

    // ── The past week's stars, for the family news: what was taken back, spent, given or is older isn't in it ──
    const lately = () => starsEarnedLately(tx, H).then(kids => kids.filter(kid => kid.memberId === String(SAM)));
    assert.deepEqual(await lately(), [{ memberId: String(SAM), earned: 50 }]);
    await tx.execute(sql`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by, created_at) VALUES
      (1, ${SAM}, 70, 'chore', 'Old one', 'p', now() - interval '8 days'), (1, ${SAM}, -70, 'adjustment', 'Evened out', 'p', now())`);
    assert.deepEqual(await lately(), [{ memberId: String(SAM), earned: 50 }]);
    assert.ok((await starsEarnedLately(tx, H)).every(kid => kid.earned > 0 && kid.memberId !== "3"), "nobody from another household, nobody with nothing");
    assert.equal(await balanceOf(tx, H, SAM), 50);

    // ── Rewards: a request can never take the balance below zero ─────────
    const [movie] = await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, created_by) VALUES (1, 'Movie night', 30, 'p') RETURNING id`).then(r => r.rows);
    const [dinner] = await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, created_by) VALUES (1, 'Pick dinner', 30, 'p') RETURNING id`).then(r => r.rows);
    const [big] = await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, created_by) VALUES (1, 'Theme park', 500, 'p') RETURNING id`).then(r => r.rows);
    const [otherHouse] = await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, created_by) VALUES (2, 'Not yours', 1, 'p') RETURNING id`).then(r => r.rows);

    const tooBig = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: big.id, source: "screen" });
    assert.deepEqual(tooBig, { kind: "notEnough", available: 50, cost: 500 });
    assert.equal((await requestReward(tx, { householdId: H, memberId: SAM, rewardId: otherHouse.id, source: "screen" })).kind, "missing");
    assert.equal((await requestReward(tx, { householdId: H, memberId: 2, rewardId: movie.id, source: "screen" })).kind, "missing");
    assert.equal((await requestReward(tx, { householdId: H, memberId: 3, rewardId: movie.id, source: "screen" })).kind, "missing");

    const movieReq = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: movie.id, source: "screen" });
    assert.equal(movieReq.kind, "ok");
    assert.equal(movieReq.kind === "ok" && movieReq.already, false);
    // Requesting spends nothing.
    assert.equal(await balanceOf(tx, H, SAM), 50);
    // A second tap is the same request.
    const again = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: movie.id, source: "screen" });
    assert.equal(again.kind === "ok" && again.already, true);
    // 50 points with 30 already asked for: another 30 doesn't fit.
    assert.deepEqual(
      await requestReward(tx, { householdId: H, memberId: SAM, rewardId: dinner.id, source: "screen" }),
      { kind: "notEnough", available: 20, cost: 30 },
    );
    const [summary] = (await childPointSummaries(tx, H)).filter(kid => kid.memberId === SAM);
    assert.equal(summary.balance, 50);
    assert.equal(summary.pendingPoints, 30);

    // Approve spends exactly once.
    const requestId = movieReq.kind === "ok" ? movieReq.request.id : 0;
    assert.equal((await approveRewardRequest(tx, { householdId: 2, requestId, decidedBy: by })).kind, "missing");
    assert.equal((await approveRewardRequest(tx, { householdId: H, requestId, decidedBy: by })).kind, "ok");
    assert.equal((await approveRewardRequest(tx, { householdId: H, requestId, decidedBy: by })).kind, "ok");
    assert.equal(await balanceOf(tx, H, SAM), 20);
    assert.equal((await declineRewardRequest(tx, { householdId: H, requestId, decidedBy: by })).kind, "notPending");

    // A parent taking points back after a request was made: approval then
    // refuses rather than going below zero.
    const dinnerReq = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: dinner.id, source: "screen" });
    assert.equal(dinnerReq.kind, "notEnough");
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: 15, note: "Helped Grandma", createdBy: by });
    const dinnerReq2 = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: dinner.id, source: "screen" });
    assert.equal(dinnerReq2.kind, "ok");
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: -20, note: "Fibbed about homework", createdBy: by });
    assert.equal(await balanceOf(tx, H, SAM), 15);
    const refused = await approveRewardRequest(tx, { householdId: H, requestId: dinnerReq2.kind === "ok" ? dinnerReq2.request.id : 0, decidedBy: by });
    assert.deepEqual(refused, { kind: "notEnough", available: 15, cost: 30 });
    assert.equal(await balanceOf(tx, H, SAM), 15);
    assert.equal((await declineRewardRequest(tx, { householdId: H, requestId: dinnerReq2.kind === "ok" ? dinnerReq2.request.id : 0, decidedBy: by })).kind, "ok");

    // Direct redeem checks the balance too, and spends once.
    assert.deepEqual(
      await redeemReward(tx, { householdId: H, memberId: SAM, rewardId: movie.id, decidedBy: by }),
      { kind: "notEnough", available: 15, cost: 30 },
    );
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: 15, note: "Bonus", createdBy: by });
    assert.equal((await redeemReward(tx, { householdId: H, memberId: SAM, rewardId: movie.id, decidedBy: by })).kind, "ok");
    assert.equal(await balanceOf(tx, H, SAM), 0);

    // Adjustments only for this household's kids.
    assert.equal((await adjustPoints(tx, { householdId: H, memberId: 3, points: 5, note: "x", createdBy: by })).kind, "missing");
    assert.equal((await adjustPoints(tx, { householdId: H, memberId: 2, points: 5, note: "x", createdBy: by })).kind, "missing");

    // At most a few waiting requests per kid.
    const AVA = 4;
    await adjustPoints(tx, { householdId: H, memberId: AVA, points: 1000, note: "Start", createdBy: by });
    const rewardIds: number[] = [];
    for (let i = 0; i <= MAX_PENDING_PER_KID; i++) {
      const [row] = await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, created_by) VALUES (1, ${`R${i}`}, 1, 'p') RETURNING id`).then(r => r.rows);
      rewardIds.push(row.id);
    }
    for (let i = 0; i < MAX_PENDING_PER_KID; i++) {
      assert.equal((await requestReward(tx, { householdId: H, memberId: AVA, rewardId: rewardIds[i], source: "screen" })).kind, "ok");
    }
    assert.equal((await requestReward(tx, { householdId: H, memberId: AVA, rewardId: rewardIds[MAX_PENDING_PER_KID], source: "screen" })).kind, "tooManyPending");

    // Money rewards: asking pays nothing, declining pays nothing, approving spends the stars and pays the wallet once.
    const wallet = async () => (await tx.execute<{ amount_cents: number; type: string; description: string; member_id: number }>(
      sql`SELECT member_id, amount_cents, type, description FROM wallet_transactions ORDER BY id`)).rows;
    assert.deepEqual(await wallet(), []); // every approval above was for a reward that isn't money
    const [ten] = (await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, wallet_cents, created_by) VALUES (1, '$10', 100, 1000, 'p') RETURNING id`)).rows;
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: 300, note: "Saved up", createdBy: by });
    const ask = async () => {
      const result = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: ten.id, source: "screen" });
      assert.equal(result.kind, "ok");
      return result.kind === "ok" ? result.request.id : 0;
    };
    const declined = await ask();
    assert.equal(await balanceOf(tx, H, SAM), 300);
    assert.equal((await declineRewardRequest(tx, { householdId: H, requestId: declined, decidedBy: by })).kind, "ok");
    assert.equal(await balanceOf(tx, H, SAM), 300);
    assert.deepEqual(await wallet(), []);
    const asked = await ask();
    // The reward changes after the ask: the kid gets what they asked for.
    await tx.execute(sql`UPDATE rewards SET wallet_cents = 500 WHERE id = ${ten.id}`);
    for (let i = 0; i < 2; i++) {
      const paid = await approveRewardRequest(tx, { householdId: H, requestId: asked, decidedBy: by });
      assert.ok(paid.kind === "ok" && paid.request.walletTransactionId !== null);
      assert.equal(paid.kind === "ok" && !!paid.already, i === 1, "a second approve says it was already done");
    }
    assert.equal(await balanceOf(tx, H, SAM), 200);
    assert.deepEqual(await wallet(), [{ member_id: SAM, amount_cents: 1000, type: "points", description: "Reward: $10" }]);
    // Not enough stars any more: nothing spent and nothing paid.
    const short = await ask();
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: -150, note: "Oops", createdBy: by });
    assert.equal((await approveRewardRequest(tx, { householdId: H, requestId: short, decidedBy: by })).kind, "notEnough");
    assert.equal((await wallet()).length, 1);
    assert.equal((await declineRewardRequest(tx, { householdId: H, requestId: short, decidedBy: by })).kind, "ok");
    // Given straight away: paid too, at the reward's amount now.
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: 50, note: "Back", createdBy: by });
    assert.equal((await redeemReward(tx, { householdId: H, memberId: SAM, rewardId: ten.id, decidedBy: by })).kind, "ok");
    assert.equal(await balanceOf(tx, H, SAM), 0);
    assert.deepEqual((await wallet()).map(row => row.amount_cents), [1000, 500]);
    // Asked for before the reward was money: setting the amount reaches the waiting request; a later change doesn't.
    const [five] = (await tx.execute<{ id: number }>(sql`INSERT INTO rewards (household_id, title, cost, created_by) VALUES (1, '$5', 50, 'p') RETURNING id`)).rows;
    await adjustPoints(tx, { householdId: H, memberId: SAM, points: 50, note: "More", createdBy: by });
    const askedEarly = await requestReward(tx, { householdId: H, memberId: SAM, rewardId: five.id, source: "screen" });
    assert.ok(askedEarly.kind === "ok" && askedEarly.request.walletCents === null);
    const edit = (walletCents: number | null | undefined, householdId = H) => updateReward(tx, { householdId, rewardId: five.id, title: "$5", cost: 50, walletCents });
    assert.equal(await edit(500, 2), null, "another household's");
    assert.equal((await edit(500))?.walletCents, 500);
    assert.equal((await edit(undefined))?.walletCents, 500, "left out, it stays");
    await edit(900);
    const earlyPaid = await approveRewardRequest(tx, { householdId: H, requestId: askedEarly.kind === "ok" ? askedEarly.request.id : 0, decidedBy: by });
    assert.ok(earlyPaid.kind === "ok" && earlyPaid.request.walletCents === 500);
    assert.deepEqual((await wallet()).map(row => row.amount_cents), [1000, 500, 500]);
    assert.equal((await edit(null))?.walletCents, null);
    // The database refuses a payment on a request that wasn't approved.
    await tx.execute(sql.raw("SAVEPOINT unpaid"));
    await assert.rejects(tx.execute(sql`UPDATE reward_requests SET wallet_transaction_id = 1 WHERE id = ${declined}`));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT unpaid"));

    // The database itself refuses a second spend for one request.
    const [approved] = await tx.select().from(rewardRequestsTable).where(eq(rewardRequestsTable.id, requestId));
    await tx.execute(sql.raw("SAVEPOINT dup"));
    await assert.rejects(tx.execute(sql`INSERT INTO point_transactions (household_id, member_id, points, type, description, reward_request_id, created_by) VALUES (1, 1, -30, 'reward', 'dup', ${approved.id}, 'p')`));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT dup"));
    // ...and a second credit for one chore completion.
    await tx.execute(sql.raw("SAVEPOINT dup2"));
    await assert.rejects(tx.execute(sql`INSERT INTO point_transactions (household_id, member_id, points, type, description, chore_id, occurrence_key, created_by) VALUES (1, 1, 10, 'chore', 'dup', ${dishes.id}, ${String(third.completedAt!.getTime())}, 'p')`));
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT dup2"));

    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}

console.log("chore points ledger tests passed");

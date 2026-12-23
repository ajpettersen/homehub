// "Up for grabs" bonus chores running out, being dropped and posted again
// (lib/choreGrabs.ts, routes/kioskGrabs.ts, routes/chores.ts; migration 0145),
// on real Postgres:
// - before 0145 grabbing works as it did, nothing runs out and Drop answers
//   "not ready"; 0145 applies twice;
// - dropping is free within 2 minutes of grabbing, else half the stars rounded
//   down (15 → 7), checked against what the screen showed; only the kid's own
//   open copy in the screen's household; the kid can take it again;
// - a copy not done 24 hours after the grab runs out exactly once, even with
//   two runs at once; done copies and paid ones waiting for approval don't;
//   copies from before 0145 never do; its Activity item is adults-only;
// - each cost is one ledger row, and a parent can give it back once;
// - the limits (security review, 2026-12-23: the screen can't tell who taps):
//   a kid loses stars at most once per posting in 24 hours and twice a
//   household day, so taking a sibling's spot and dropping it again and again
//   costs once; a kid holds at most 3 copies still to do, even when two are
//   taken at once; a copy that can't run out doesn't stop the others;
// - a parent reopening a copy gives it a fresh 24 hours (the screen's own
//   Undo doesn't);
// - Post again: parents only, only once every spot is taken and done, and any
//   kid (including those who did it) can take the new one;
// - the wall-screen route is behind the screen's pairing.
//
// A throwaway schema copied from the database DATABASE_URL points at (tables,
// indexes and foreign keys, no rows), dropped at the end, so two runs can
// really happen at once on two connections. Signed-in scopes are set by a test
// middleware (no sessions or cookies); no screen is paired.
// Run: pnpm --filter @workspace/api-server run test:chore-grab-expiry
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import type PgModule from "pg";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `chore_grab_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0145_chore_grab_expiry_drop.sql"), "utf8");
const ZONE = "America/Chicago";
const todayIn = (zone: string, now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'chore_grab_deadlines'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text <> 'chore_grab_deadlines'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  // Household 1: AJ (parent), Holden and Daphne (kids). Household 2: a neighbour's kid.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Grabs test'), (2, 'Neighbors test');
    INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Home'), (2, 2, 'Next door');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials, birth_date) VALUES
      (1, 1, 'AJ', 'parent', 'AJ', NULL),
      (3, 1, 'Holden', 'child', 'H', '2015-04-02'), (4, 1, 'Daphne', 'child', 'D', '2019-09-30'),
      (11, 2, 'Neighbor kid', 'child', 'K', NULL);
  `);
  // The household's clock is set to about noon, so the daily limit can't cross midnight mid-test.
  const noonOffset = new Date().getUTCHours() - 12;
  const HOUSE_ZONE = noonOffset === 0 ? "Etc/GMT" : `Etc/GMT${noonOffset > 0 ? "+" : "-"}${Math.abs(noonOffset)}`;
  await admin.query(`INSERT INTO household_notification_preferences (household_id, timezone) VALUES (1, $1)`, [HOUSE_ZONE]);

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  // A pairing key so the wall-screen route can answer "not paired" (no screen is paired here).
  process.env.KIOSK_PAIRING_KEY = crypto.randomBytes(16).toString("hex");
  const { default: express } = await import("express");
  const { pool, db, choresTable } = await import("@workspace/db");
  const { eq } = await import("drizzle-orm");
  const { default: choresRouter } = await import("../src/routes/chores");
  const { default: kioskGrabsRouter } = await import("../src/routes/kioskGrabs");
  const grabs = await import("../src/lib/choreGrabs");
  const { balanceOf, canTakeBack, takeBackChorePoints, awardChorePoints, WALL_SCREEN_BY } = await import("../src/lib/chorePoints");
  const { choreIsOverdue } = await import("../src/lib/choreRecurrence");
  const { activityText, onActivityError } = await import("../src/lib/householdActivity");
  onActivityError((what, name) => { throw new Error(`${what}: ${name}`); });
  closePool = () => pool.end();

  const base = { householdId: 1, clerkId: "user_test_grabs", propertyIds: [1], isAdmin: false };
  const SCOPES: Record<string, unknown> = {
    parent: { ...base, role: "family", isAdmin: true, linkedFamilyMemberId: 1 },
    kid: { ...base, role: "family", linkedFamilyMemberId: null },
    neighbor: { ...base, householdId: 2, propertyIds: [2], role: "family", linkedFamilyMemberId: null },
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => undefined, warn: () => undefined, info: () => undefined };
    res.locals.homeHubScope = SCOPES[req.header("x-who") ?? "parent"];
    next();
  });
  app.use(kioskGrabsRouter);
  app.use(choresRouter);
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, route: string, who: string, body?: unknown) => {
    const response = await fetch(`${url}${route}`, { method, headers: { "x-who": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const expect = async (method: string, route: string, who: string, status: number, body?: unknown) => {
    const result = await call(method, route, who, body);
    assert.equal(result.status, status, `${method} ${route} as ${who}: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const listChores = async (who = "parent") => await expect("GET", `/chores?timezone=${encodeURIComponent(ZONE)}`, who, 200) as Array<Record<string, unknown>>;
  const today = todayIn(ZONE);
  const scope = { householdId: 1, propertyIds: [1] };
  const q = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows;
  const post = async (title: string, points: number, limit: number, rewardCents = 0) =>
    Number((await q(`INSERT INTO chores (title, property_id, frequency, points, reward_cents, up_for_grabs, grab_limit) VALUES ($1, 1, 'weekly', $2, $3, true, $4) RETURNING id`, [title, points, rewardCents, limit]))[0].id);
  const grab = async (postingId: number, memberId: number) => {
    const result = await grabs.grabChore({ ...scope, postingId, memberId, today });
    assert.equal(result.kind, "ok", `grab ${postingId} for ${memberId}: ${result.kind}`);
    return (result as { choreId: number }).choreId;
  };
  const grabbedAt = async (copyId: number) => new Date((await q(`SELECT created_at FROM chores WHERE id = $1`, [copyId]))[0].created_at);
  const exists = async (copyId: number) => (await q(`SELECT 1 FROM chores WHERE id = $1`, [copyId])).length === 1;
  const costRows = async (copyId: number) => await q(`SELECT points, description, created_by, chore_id FROM point_transactions WHERE type = 'grab_cost' AND occurrence_key = $1`, [`grab:${copyId}`]);
  const spotsLeft = async (postingId: number) => (await grabs.openPostings([1], today)).find(posting => posting.id === String(postingId))?.spotsLeft ?? 0;
  const setDeadline = (copyId: number, endsAt: Date) => q(`UPDATE chore_grab_deadlines SET ends_at = $2 WHERE chore_id = $1`, [copyId, endsAt]);
  const deadlineOf = async (copyId: number) => {
    const [row] = await q(`SELECT ends_at FROM chore_grab_deadlines WHERE chore_id = $1`, [copyId]);
    return row ? new Date(row.ends_at) : null;
  };

  // --- The rules themselves ---------------------------------------------------------------------------------
  assert.equal(grabs.grabCost(15), 7, "half, rounded down");
  assert.equal(grabs.grabCost(10), 5);
  assert.equal(grabs.grabCost(1), 0, "a 1-star chore costs nothing");
  assert.equal(grabs.grabCost(0), 0);
  const at = new Date("2026-12-23T18:00:00Z");
  assert.equal(grabs.dropCostAt({ points: 15, createdAt: at }, new Date(at.getTime() + 119_999)), 0, "free for 2 minutes");
  assert.equal(grabs.dropCostAt({ points: 15, createdAt: at }, new Date(at.getTime() + 120_000)), 7, "then half");
  assert.equal(grabs.grabCostDetail(7), "−7 stars");
  assert.equal(grabs.grabCostDetail(1), "−1 star");
  assert.equal(grabs.grabCostDetail(0), "free");
  assert.equal(grabs.grabCostDetail(7, null, "at the wall screen"), "−7 stars · at the wall screen");
  assert.equal(grabs.grabCostDetail(0, "posting", "at the wall screen"), "free (stars already taken for it today) · at the wall screen");
  assert.equal(grabs.grabCostDetail(0, "daily"), "free (2 already today)");
  // The limits, as rules: once per posting in 24 hours, twice a household day.
  const chicagoNoon = new Date("2026-12-23T18:00:00Z");
  const ago = (ms: number) => new Date(chicagoNoon.getTime() - ms);
  assert.equal(grabs.grabCostWaived([], 5, chicagoNoon, ZONE), null);
  assert.equal(grabs.grabCostWaived([{ choreId: 5, createdAt: ago(23 * HOUR) }], 5, chicagoNoon, ZONE), "posting", "the same posting within 24 hours");
  assert.equal(grabs.grabCostWaived([{ choreId: 5, createdAt: ago(25 * HOUR) }], 5, chicagoNoon, ZONE), null, "a day later, it costs again");
  assert.equal(grabs.grabCostWaived([{ choreId: 6, createdAt: ago(HOUR) }], 5, chicagoNoon, ZONE), null, "one cost today: another may come");
  assert.equal(grabs.grabCostWaived([{ choreId: 6, createdAt: ago(HOUR) }, { choreId: null, createdAt: ago(11 * HOUR) }], 5, chicagoNoon, ZONE), "daily", "two today (a deleted posting's too)");
  // Chicago's day began at 6:00 UTC: two costs late last night (Chicago) don't count today.
  assert.equal(grabs.grabCostWaived([{ choreId: 6, createdAt: ago(13 * HOUR) }, { choreId: 7, createdAt: ago(14 * HOUR) }], 5, chicagoNoon, ZONE), null, "yesterday's, on the household's clock");
  assert.equal(grabs.grabCostWaived([{ choreId: 6, createdAt: ago(13 * HOUR) }, { choreId: 7, createdAt: ago(14 * HOUR) }], 5, chicagoNoon, "UTC"), "daily", "but today's in UTC");
  assert.equal(choreIsOverdue({ frequency: "once", dueDate: "2026-12-22", grabbedFromId: 5 }, "2026-12-23"), false, "a copy grabbed last night isn't overdue this morning");
  assert.equal(choreIsOverdue({ frequency: "once", dueDate: "2026-12-22", grabbedFromId: null }, "2026-12-23"), true);
  assert.equal(canTakeBack({ type: "grab_cost", createdBy: "wall-screen", points: -7 }), true);

  // --- Before 0145: grabbing works, nothing runs out, Drop isn't ready ------------------------------------------
  const early = await post("Sweep the porch", 10, 1);
  const earlyCopy = await grab(early, 3);
  assert.equal((await grabs.dropGrabbedChore({ ...scope, choreId: earlyCopy, memberId: 3, expectedCost: 0 })).kind, "notReady");
  assert.deepEqual(await grabs.expireGrabbedChores(), []);
  assert.equal((await grabs.screenGrabInfo(1, [{ id: earlyCopy, grabbedFromId: early, assigneeId: 3, points: 10, createdAt: new Date() }])).size, 0, "the screen offers no Drop yet");

  // --- 0145, twice ------------------------------------------------------------------------------------------------
  await admin.query(migration);
  await admin.query(migration);
  assert.equal(await deadlineOf(earlyCopy), null, "a copy from before 0145 has no 24 hours");
  await assert.rejects(q(`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by) VALUES (1, 3, 5, 'grab_cost', 'x', 'x')`), /sign_check/, "a cost is negative");
  await assert.rejects(q(`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by) VALUES (1, 3, 5, 'bogus', 'x', 'x')`), /violates check constraint/, "no unknown types");
  // Only a give-back of a cost (its "grab:" key) may be a positive take-back; nothing here is kept.
  for (const [key, ok] of [["1766512800000", false], [null, false], ["grab:99", true]] as const) {
    await admin.query("BEGIN");
    try {
      const [adjustment] = (await admin.query(`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by) VALUES (1, 3, -5, 'adjustment', 'x', 'x') RETURNING id`)).rows;
      const undo = admin.query(`INSERT INTO point_transactions (household_id, member_id, points, type, description, created_by, reverses_id, occurrence_key) VALUES (1, 3, 5, 'chore_undo', 'x', 'x', $1, $2)`, [adjustment.id, key]);
      if (ok) await undo; else await assert.rejects(undo, /sign_check/, `a positive take-back keyed ${key}`);
    } finally {
      await admin.query("ROLLBACK");
    }
  }

  // --- Dropping -------------------------------------------------------------------------------------------------
  const rake = await post("Rake leaves", 15, 2);
  let holdens = await grab(rake, 3);
  const window = await deadlineOf(holdens);
  assert.ok(window, "grabbing starts the 24 hours");
  assert.equal(window!.getTime() - (await grabbedAt(holdens)).getTime(), 24 * HOUR);
  const info = await grabs.screenGrabInfo(1, [{ id: holdens, grabbedFromId: rake, assigneeId: 3, points: 15, createdAt: await grabbedAt(holdens) }], new Date((await grabbedAt(holdens)).getTime() + 30_000));
  assert.deepEqual(info.get(holdens), { freeUntil: new Date((await grabbedAt(holdens)).getTime() + 2 * MINUTE).toISOString(), cost: 7, waived: null });
  assert.equal(await spotsLeft(rake), 1, "one of two spots taken (the screen used to say 2 left)");

  // Free within 2 minutes: no ledger row, the spot is back.
  let result = await grabs.dropGrabbedChore({ ...scope, choreId: holdens, memberId: 3, expectedCost: 0, now: new Date((await grabbedAt(holdens)).getTime() + MINUTE) });
  assert.deepEqual(result, { kind: "ok", title: "Rake leaves", cost: 0, memberId: 3, waived: null });
  assert.equal(await exists(holdens), false);
  assert.deepEqual(await costRows(holdens), []);
  assert.equal(await spotsLeft(rake), 2);
  assert.equal(await balanceOf(db, 1, 3), 0);

  // He can take it again, and this time drop it late: half of 15 is 7.
  holdens = await grab(rake, 3);
  const late = new Date((await grabbedAt(holdens)).getTime() + 3 * MINUTE);
  result = await grabs.dropGrabbedChore({ ...scope, choreId: holdens, memberId: 3, expectedCost: 0, now: late });
  assert.deepEqual(result, { kind: "costChanged", cost: 7 }, "the screen showed free, but the minutes ran out: ask again");
  assert.equal(await exists(holdens), true, "nothing happened");
  result = await grabs.dropGrabbedChore({ ...scope, choreId: holdens, memberId: 3, expectedCost: 7, now: late });
  assert.deepEqual(result, { kind: "ok", title: "Rake leaves", cost: 7, memberId: 3, waived: null });
  assert.deepEqual(await costRows(holdens), [{ points: -7, description: 'Dropped "Rake leaves"', created_by: "wall-screen", chore_id: rake }], "the posting is the row's chore");
  assert.equal(await balanceOf(db, 1, 3), -7, "stars may go negative (the owner's call)");
  assert.equal(await exists(holdens), false);

  // Only the kid's own open copy, in this household.
  holdens = await grab(rake, 3);
  const daphnes = await grab(rake, 4);
  assert.equal((await grabs.dropGrabbedChore({ ...scope, choreId: holdens, memberId: 4, expectedCost: 100 })).kind, "notKid", "not Daphne's");
  assert.equal((await grabs.dropGrabbedChore({ householdId: 2, propertyIds: [2], choreId: holdens, memberId: 3, expectedCost: 100 })).kind, "missing", "another household's screen");
  assert.equal((await grabs.dropGrabbedChore({ householdId: 2, propertyIds: [1], choreId: holdens, memberId: 3, expectedCost: 100 })).kind, "notKid", "a kid of another household");
  assert.equal((await grabs.dropGrabbedChore({ ...scope, choreId: rake, memberId: 3, expectedCost: 100 })).kind, "missing", "never the posting");
  const ordinary = Number((await q(`INSERT INTO chores (title, property_id, assignee_id, frequency, points) VALUES ('Feed the dog', 1, 3, 'daily', 5) RETURNING id`))[0].id);
  assert.equal((await grabs.dropGrabbedChore({ ...scope, choreId: ordinary, memberId: 3, expectedCost: 100 })).kind, "missing", "never an ordinary chore");
  await q(`UPDATE chores SET status = 'pending', completed_at = now() WHERE id = $1`, [daphnes]);
  assert.equal((await grabs.dropGrabbedChore({ ...scope, choreId: daphnes, memberId: 4, expectedCost: 100 })).kind, "done", "waiting for a parent: can't drop");
  await q(`UPDATE chores SET status = 'open', completed_at = NULL WHERE id = $1`, [daphnes]);
  // Dropping "Rake leaves" again today costs nothing more, and the screen says why (the screen can't
  // tell who taps; security review, 2026-12-23). Two drops at once: one wins.
  const fiveOn = () => new Date(Date.now() + 5 * MINUTE);
  const loopInfo = await grabs.screenGrabInfo(1, [{ id: holdens, grabbedFromId: rake, assigneeId: 3, points: 15, createdAt: await grabbedAt(holdens) }], fiveOn());
  assert.deepEqual(loopInfo.get(holdens), { freeUntil: null, cost: 0, waived: "posting" });
  const both = await Promise.all([1, 2].map(() => grabs.dropGrabbedChore({ ...scope, choreId: holdens, memberId: 3, expectedCost: 0, now: fiveOn() })));
  assert.deepEqual(both.map(drop => drop.kind).sort(), ["missing", "ok"]);
  assert.deepEqual(both.find(drop => drop.kind === "ok"), { kind: "ok", title: "Rake leaves", cost: 0, memberId: 3, waived: "posting" });
  assert.deepEqual(await costRows(holdens), []);
  // The drain: take a sibling's spot, wait out the free minutes, drop, again and again. Still one cost.
  for (let round = 0; round < 4; round++) {
    const copy = await grab(rake, 3);
    const dropped = await grabs.dropGrabbedChore({ ...scope, choreId: copy, memberId: 3, expectedCost: 0, now: fiveOn() });
    assert.deepEqual(dropped, { kind: "ok", title: "Rake leaves", cost: 0, memberId: 3, waived: "posting" }, `round ${round}`);
  }
  assert.equal(Number((await q(`SELECT count(*) AS n FROM point_transactions WHERE type = 'grab_cost' AND member_id = 3 AND chore_id = $1`, [rake]))[0].n), 1);
  assert.equal(await balanceOf(db, 1, 3), -7);

  // At most twice a household day in all: a second posting costs (two drops at once charge once), a third is free.
  const firewood = await post("Stack firewood", 20, 1);
  const wood = await grab(firewood, 3);
  const twice = await Promise.all([1, 2].map(() => grabs.dropGrabbedChore({ ...scope, choreId: wood, memberId: 3, expectedCost: 10, now: fiveOn() })));
  assert.deepEqual(twice.map(drop => drop.kind).sort(), ["missing", "ok"]);
  assert.deepEqual(await costRows(wood), [{ points: -10, description: 'Dropped "Stack firewood"', created_by: "wall-screen", chore_id: firewood }]);
  assert.equal(await balanceOf(db, 1, 3), -17);
  const recycling = await post("Sort the recycling", 12, 1);
  const bins = await grab(recycling, 3);
  const binsInfo = await grabs.screenGrabInfo(1, [{ id: bins, grabbedFromId: recycling, assigneeId: 3, points: 12, createdAt: await grabbedAt(bins) }], fiveOn());
  assert.deepEqual(binsInfo.get(bins), { freeUntil: null, cost: 0, waived: "daily" });
  assert.deepEqual(await grabs.dropGrabbedChore({ ...scope, choreId: bins, memberId: 3, expectedCost: 0, now: fiveOn() }),
    { kind: "ok", title: "Sort the recycling", cost: 0, memberId: 3, waived: "daily" });
  assert.deepEqual(await costRows(bins), []);
  assert.equal(await balanceOf(db, 1, 3), -17);
  // Daphne's day is her own.
  const daphneInfo = await grabs.screenGrabInfo(1, [{ id: daphnes, grabbedFromId: rake, assigneeId: 4, points: 15, createdAt: await grabbedAt(daphnes) }], fiveOn());
  assert.deepEqual(daphneInfo.get(daphnes), { freeUntil: null, cost: 7, waived: null });

  // A kid holds at most 3 still to do (Holden still has the copy from before 0145).
  const postings: number[] = [];
  for (const title of ["Fold the towels", "Water the plants", "Dust the shelves", "Tidy the pens", "Stack the cups"]) postings.push(await post(title, 6, 1));
  const [towels, plants, dust, pens, cups] = postings;
  const towelsCopy = await grab(towels, 3);
  const plantsCopy = await grab(plants, 3);
  assert.equal((await grabs.grabChore({ ...scope, postingId: dust, memberId: 3, today })).kind, "tooMany");
  assert.equal(await spotsLeft(dust), 1, "nothing taken");
  // Done or waiting for a parent doesn't count.
  await q(`UPDATE chores SET status = 'pending', completed_at = now() WHERE id = $1`, [towelsCopy]);
  const dustCopy = await grab(dust, 3);
  // Running out past the daily limit costs nothing either.
  await setDeadline(dustCopy, new Date(Date.now() - MINUTE));
  assert.deepEqual(await grabs.expireGrabbedChores(), [{ householdId: 1, copyId: dustCopy, memberId: 3, title: "Dust the shelves", cost: 0, waived: "daily" }]);
  assert.deepEqual(await costRows(dustCopy), []);
  // Holding 2 (the early copy, the plants), two taps at once on two postings: only one gets through.
  const raced = await Promise.all([pens, cups].map(postingId => grabs.grabChore({ ...scope, postingId, memberId: 3, today })));
  assert.deepEqual(raced.map(one => one.kind).sort(), ["ok", "tooMany"]);
  const racedCopy = (raced.find(one => one.kind === "ok") as { choreId: number }).choreId;
  await q(`DELETE FROM chores WHERE id = ANY($1::int[])`, [[towelsCopy, plantsCopy, racedCopy]]);

  // The wall-screen route is behind the screen's pairing (test:kiosk-screens checks it's home-only).
  const unpaired = await call("POST", `/kiosk/chores/${daphnes}/drop`, "parent", { memberId: 4, expectedCost: 0 });
  assert.equal(unpaired.status, 401);
  assert.equal(unpaired.body.code, "needs_pairing");
  assert.equal(await exists(daphnes), true);

  // --- Running out ------------------------------------------------------------------------------------------------
  // Daphne's copy (15 stars) is 24 hours old; two runs at once take 7 stars once.
  // Grabbed last night (due yesterday), still inside its 24 hours: on the list, not overdue.
  const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 24 * HOUR).toISOString().slice(0, 10);
  await q(`UPDATE chores SET due_date = $2 WHERE id = $1`, [daphnes, yesterday]);
  assert.equal((await listChores()).find(chore => chore.id === String(daphnes))?.isOverdue, false, "a copy is never overdue before its 24 hours are up");
  await setDeadline(daphnes, new Date(Date.now() - MINUTE));
  const runs = await Promise.all([grabs.expireGrabbedChores(), grabs.expireGrabbedChores()]);
  assert.equal(runs.flat().length, 1, "exactly once");
  assert.deepEqual(runs.flat()[0], { householdId: 1, copyId: daphnes, memberId: 4, title: "Rake leaves", cost: 7, waived: null });
  assert.deepEqual(await costRows(daphnes), [{ points: -7, description: 'Didn\'t finish "Rake leaves" in time', created_by: "wall-screen", chore_id: rake }]);
  assert.equal(await exists(daphnes), false);
  assert.equal(await deadlineOf(daphnes), null);
  assert.equal(await spotsLeft(rake), 2, "its spot is back");
  assert.deepEqual(await grabs.expireGrabbedChores(), [], "and nothing more");

  // Not yet 24 hours: stays. Done, or paid and waiting for a parent: stays.
  const leaves2 = await grab(rake, 4);
  assert.deepEqual(await grabs.expireGrabbedChores(), []);
  const car = await post("Wash the car", 20, 3, 500);
  const paidCopy = await grab(car, 3);
  const doneCopy = await grab(car, 4);
  await q(`UPDATE chores SET status = 'pending', completed_at = now() WHERE id = $1`, [paidCopy]);
  await q(`UPDATE chores SET status = 'approved', completed_at = now() WHERE id = $1`, [doneCopy]);
  await setDeadline(paidCopy, new Date(Date.now() - MINUTE));
  await setDeadline(doneCopy, new Date(Date.now() - MINUTE));
  assert.deepEqual(await grabs.expireGrabbedChores(), []);
  assert.equal(await exists(paidCopy), true);
  assert.equal(await exists(doneCopy), true);
  assert.ok(await deadlineOf(paidCopy), "kept for now (the screen's Undo, a parent rejecting)");
  // An hour after the check-off, the row is tidied away; the copy stays.
  await q(`UPDATE chores SET completed_at = now() - interval '2 hours' WHERE id = $1`, [doneCopy]);
  assert.deepEqual(await grabs.expireGrabbedChores(), []);
  assert.equal(await deadlineOf(doneCopy), null);
  assert.equal(await exists(doneCopy), true);
  // A copy from before 0145 has no deadline row, so no run ever picks it (checked again at the end).
  assert.equal(await deadlineOf(earlyCopy), null);
  assert.equal(await exists(earlyCopy), true);

  // A parent rejecting the paid work gives a fresh 24 hours.
  await expect("POST", `/chores/${paidCopy}/reject`, "parent", 200);
  const fresh = await deadlineOf(paidCopy);
  assert.ok(fresh && Math.abs(fresh.getTime() - (Date.now() + 24 * HOUR)) < MINUTE, "reject restarts the 24 hours");

  // A parent taking back a copy's stars (it reopens) gives a fresh 24 hours; the screen's own Undo doesn't.
  const moreLeaves = await post("Pull weeds", 10, 2);
  const weeds = await grab(moreLeaves, 3);
  await setDeadline(weeds, new Date(Date.now() + HOUR));
  await q(`UPDATE chores SET status = 'approved', completed_at = now(), completed_by = 'Holden' WHERE id = $1`, [weeds]);
  const [weedsRow] = await db.select().from(choresTable).where(eq(choresTable.id, weeds));
  assert.equal(await awardChorePoints(db, { householdId: 1, chore: weedsRow, createdBy: "Holden" }), 10);
  const [weedsCredit] = await q(`SELECT id FROM point_transactions WHERE type = 'chore' AND chore_id = $1`, [weeds]);
  const undoneByScreen = await takeBackChorePoints(db, { householdId: 1, transactionId: weedsCredit.id, createdBy: WALL_SCREEN_BY });
  assert.equal(undoneByScreen.kind === "ok" && undoneByScreen.reopened, true);
  assert.ok(Math.abs((await deadlineOf(weeds))!.getTime() - (Date.now() + HOUR)) < MINUTE, "the screen's Undo leaves the 24 hours alone");
  await q(`UPDATE chores SET status = 'approved', completed_at = now() WHERE id = $1`, [weeds]);
  const [weedsAgain] = await db.select().from(choresTable).where(eq(choresTable.id, weeds));
  await awardChorePoints(db, { householdId: 1, chore: weedsAgain, createdBy: "Holden" });
  const [secondCredit] = await q(`SELECT id FROM point_transactions WHERE type = 'chore' AND chore_id = $1 ORDER BY id DESC LIMIT 1`, [weeds]);
  const byParent = await takeBackChorePoints(db, { householdId: 1, transactionId: secondCredit.id, createdBy: "user_test_grabs" });
  assert.equal(byParent.kind === "ok" && byParent.reopened, true);
  assert.ok(Math.abs((await deadlineOf(weeds))!.getTime() - (Date.now() + 24 * HOUR)) < MINUTE, "a parent's take-back restarts it");
  // Done again, so Holden isn't holding three (MAX_GRABS_HELD) for what follows.
  await q(`UPDATE chores SET status = 'approved', completed_at = now() WHERE id = $1`, [weeds]);

  // Running out through the app's chore list records an adults-only Activity item. Daphne already lost
  // stars for "Rake leaves" today, so this one is free, and it says so.
  await setDeadline(leaves2, new Date(Date.now() - MINUTE));
  const list = await listChores();
  assert.equal(list.some(item => item.id === String(leaves2)), false, "gone from the list");
  assert.deepEqual(await costRows(leaves2), []);
  const [expiredItem] = await q(`SELECT kind, actor_member_id, target, detail, audience, link, count FROM household_activity WHERE kind = 'chore.expired'`);
  assert.deepEqual(expiredItem, {
    kind: "chore.expired", actor_member_id: 4, target: "Rake leaves", detail: "free (stars already taken for it today) · taken at the wall screen",
    audience: "adults", link: "/kids?view=points", count: 1,
  });
  assert.equal(activityText({ kind: "chore.expired", count: 1, target: "Rake leaves", detail: "−7 stars", subjectName: null }), "didn't finish the bonus chore “Rake leaves” in 24 hours · −7 stars");
  assert.equal(activityText({ kind: "chore.dropped", count: 1, target: "Rake leaves", detail: "free", subjectName: null }), "dropped the bonus chore “Rake leaves” · free");
  assert.equal(activityText({ kind: "chore.grabbed", count: 1, target: "Rake leaves", detail: "at the wall screen", subjectName: null }), "took the bonus chore “Rake leaves” · at the wall screen");
  assert.equal(activityText({ kind: "chore.grabbed", count: 1, target: "Rake leaves", detail: null, subjectName: null }), "took the bonus chore “Rake leaves”", "older items read as before");

  // --- Giving a cost back -----------------------------------------------------------------------------------------
  const balanceBefore = await balanceOf(db, 1, 4);
  const [daphneCost] = await q(`SELECT id FROM point_transactions WHERE type = 'grab_cost' AND member_id = 4 ORDER BY id LIMIT 1`);
  const given = await takeBackChorePoints(db, { householdId: 1, transactionId: daphneCost.id, createdBy: "user_test_grabs" });
  assert.deepEqual(given, { kind: "ok", points: -7, reopened: false });
  assert.equal(await balanceOf(db, 1, 4), balanceBefore + 7);
  const [undo] = await q(`SELECT points, type, description FROM point_transactions WHERE reverses_id = $1`, [daphneCost.id]);
  assert.deepEqual(undo, { points: 7, type: "chore_undo", description: 'Didn\'t finish "Rake leaves" in time' });
  assert.equal((await takeBackChorePoints(db, { householdId: 1, transactionId: daphneCost.id, createdBy: "user_test_grabs" })).kind, "already", "once");
  assert.equal((await takeBackChorePoints(db, { householdId: 2, transactionId: daphneCost.id, createdBy: "x" })).kind, "missing", "never another household's");
  // The cost's chore is the posting: giving it back never touches the posting.
  assert.deepEqual((await q(`SELECT status, completed_at FROM chores WHERE id = $1`, [rake]))[0], { status: "open", completed_at: null });

  // --- Post again ---------------------------------------------------------------------------------------------------
  // "Wash the car": 3 spots, Holden's (paid, reopened above) still to do, Daphne's done, one spot open.
  let carRow = (await listChores()).find(item => item.id === String(car))!;
  assert.equal(carRow.grabsTaken, 2);
  assert.equal(carRow.grabsDone, 1);
  assert.equal(carRow.grabFinished, false);
  await expect("POST", `/chores/${car}/post-again`, "parent", 409);
  // A one-spot posting, taken and done (waiting for a parent counts as done).
  const shelves = await post("Clean the garage shelves", 30, 1);
  const shelvesCopy = await grab(shelves, 3);
  await q(`UPDATE chores SET status = 'pending', completed_at = now() WHERE id = $1`, [shelvesCopy]);
  const shelvesRow = (await listChores()).find(item => item.id === String(shelves))!;
  assert.deepEqual([shelvesRow.grabsTaken, shelvesRow.grabsDone, shelvesRow.grabFinished], [1, 1, true]);
  assert.equal(await spotsLeft(shelves), 0);
  await expect("POST", `/chores/${shelves}/post-again`, "kid", 403);
  await expect("POST", `/chores/${shelves}/post-again`, "neighbor", 403);
  const again = await expect("POST", `/chores/${shelves}/post-again?timezone=${encodeURIComponent(ZONE)}`, "parent", 201);
  assert.equal(again.title, "Clean the garage shelves");
  assert.equal(again.upForGrabs, true);
  assert.equal(again.points, 30);
  assert.equal(again.grabLimit, 1);
  assert.equal(again.grabsTaken, 0);
  assert.notEqual(again.id, String(shelves));
  await expect("POST", `/chores/${shelves}/post-again`, "parent", 404);
  const afterList = await listChores();
  assert.equal(afterList.some(item => item.id === String(shelves)), false, "the old posting is history");
  assert.equal(await spotsLeft(Number(again.id)), 1);
  // The same kid can take the new one; the old copy still says who did the old one.
  const shelvesAgain = await grab(Number(again.id), 3);
  assert.equal(Number((await q(`SELECT count(*) AS n FROM chores WHERE grabbed_from_id = $1 AND assignee_id = 3`, [shelves]))[0].n), 1);
  assert.ok(shelvesAgain);
  await q(`DELETE FROM chores WHERE id = $1`, [shelvesAgain]);
  // The old posting never comes back as a repeating chore (it's "done").
  await q(`UPDATE chores SET completed_at = now() - interval '30 days' WHERE id = $1`, [shelves]);
  assert.equal((await listChores()).some(item => item.id === String(shelves)), false);
  assert.equal((await q(`SELECT status FROM chores WHERE id = $1`, [shelves]))[0].status, "approved");
  const [repostItem] = await q(`SELECT kind, target, audience FROM household_activity WHERE kind = 'chore.reposted'`);
  assert.deepEqual(repostItem, { kind: "chore.reposted", target: "Clean the garage shelves", audience: "everyone" });

  // --- Lock order: posting, then copy (lockPostingOf) ------------------------------------------------------------
  // A transaction holding the posting FOR UPDATE (a grab, or a parent deleting it) makes a drop wait before it
  // locks the copy, and makes a run-out skip the copy for now; neither can deadlock with it.
  const hose = await post("Coil the hose", 8, 2);
  const hoseCopy = await grab(hose, 4);
  await setDeadline(hoseCopy, new Date(Date.now() - MINUTE));
  const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(`SELECT id FROM chores WHERE id = $1 FOR UPDATE`, [hose]);
    assert.deepEqual(await grabs.expireGrabbedChores(), [], "the posting is busy: skipped this run");
    assert.equal(await exists(hoseCopy), true);
    const copyLocked = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await copyLocked.connect();
    try {
      const dropping = grabs.dropGrabbedChore({ ...scope, choreId: hoseCopy, memberId: 4, expectedCost: 4, now: new Date(Date.now() + 5 * MINUTE) });
      await new Promise(resolve => setTimeout(resolve, 300));
      // The drop waits on the posting, so the copy isn't locked yet.
      await copyLocked.query("BEGIN");
      assert.equal((await copyLocked.query(`SELECT id FROM chores WHERE id = $1 FOR UPDATE NOWAIT`, [hoseCopy])).rows.length, 1, "the drop hasn't locked the copy while it waits");
      await copyLocked.query("ROLLBACK");
      await holder.query("COMMIT");
      assert.equal((await dropping).kind, "ok");
    } finally {
      await copyLocked.end();
    }
  } finally {
    await holder.query("ROLLBACK").catch(() => undefined);
    await holder.end();
  }
  assert.equal(await exists(hoseCopy), false);

  // --- One copy that can't run out doesn't stop the others -----------------------------------------------------------
  // A wallet row still points at Holden's copy (ON DELETE RESTRICT), so deleting it fails; Daphne's still runs out.
  const mop = await post("Mop the mudroom", 4, 2);
  const stuck = await grab(mop, 3);
  const mopDaphne = await grab(mop, 4);
  await q(`INSERT INTO wallet_transactions (household_id, member_id, amount_cents, type, description, chore_id, occurrence_key, created_by) VALUES (1, 3, 100, 'chore_reward', 'x', $1, '1', 'x')`, [stuck]);
  await setDeadline(stuck, new Date(Date.now() - 2 * MINUTE));
  await setDeadline(mopDaphne, new Date(Date.now() - MINUTE));
  const failures: string[] = [];
  const ranOut = await grabs.expireGrabbedChores({ onError: err => failures.push((err as Error).name) });
  assert.deepEqual(ranOut.map(item => item.copyId), [mopDaphne], "the other copy still runs out");
  assert.equal(failures.length, 1);
  assert.equal(await exists(stuck), true);
  assert.ok(Math.abs((await deadlineOf(stuck))!.getTime() - (Date.now() + HOUR)) < MINUTE, "looked at again in an hour, not every run");
  assert.deepEqual(await costRows(stuck), [], "its cost went with the failed attempt");
  assert.deepEqual(await grabs.expireGrabbedChores(), []);

  // After every run above, the copy from before 0145 is still there.
  assert.equal(await exists(earlyCopy), true, "a copy from before 0145 never runs out");
  console.log("chore grab expiry: ok");
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  server?.close();
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(err => console.error("Couldn't drop the test schema", err));
  await admin.end();
  if (failed) process.exit(1);
}

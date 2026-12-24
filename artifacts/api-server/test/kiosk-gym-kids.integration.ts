// Kids' workouts on the gym screen end to end, through the real app (AJ,
// 2026-12-24: "Can we add kids workouts with stars to the little homie?"):
// a parent makes a routine "Shows on: Gym screen" in Kids → Routines (for
// several kids at once, and "Copy to…"), the gym screen reads today's and
// marks sets, and the kitchen never sees one. Covers: before 0151 the
// kitchen's routines work as they did, the gym screen has none and a gym
// routine can't be saved (503); only parents make them; the gym screen's kids
// work while its PIN keeps the parents' workouts locked; oldest kid first,
// first names only, nothing about the parents; sets in order, the last one
// done taken back, the last set paying the stars once with no approval and
// one Activity item; another household's or a kitchen routine is "gone";
// the kitchen's summary, Kids → Routines and Homie's read leave every gym
// routine out, and its ticks and Start refuse one; each screen only its own
// routes.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// No session, screen or pairing row is written anywhere else.
// Run: pnpm --filter @workspace/api-server run test:kiosk-gym-kids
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
const schema = `kiosk_gym_kids_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = (name: string) => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8");
const [m0144, m0148, m0151] = await Promise.all(["0144_kid_routine_starts.sql", "0148_gym_screen_settings.sql", "0151_gym_kid_workouts.sql"].map(migration));

const PAIRING_KEY = `gym-kids-test-key-${crypto.randomBytes(8).toString("hex")}`;
const ZONE = "America/Chicago";
const EVERY_DAY = 127;

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  // Copied without what 0148 and 0151 make, so both run here as on a database that hasn't had them.
  const skip = `tablename NOT LIKE 'kiosk_gym%' AND tablename <> 'kid_routine_sets'`;
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND ${skip}`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text NOT LIKE 'kiosk_gym%' AND conrelid::regclass::text <> 'kid_routine_sets'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  await admin.query(`
    ALTER TABLE kid_routines DROP CONSTRAINT IF EXISTS kid_routines_shows_on_check, DROP CONSTRAINT IF EXISTS kid_routines_sets_range;
    ALTER TABLE kid_routines DROP COLUMN IF EXISTS shows_on, DROP COLUMN IF EXISTS sets;
  `);
  await admin.query(m0144);
  await admin.query(m0148);
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Gym kids test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials, birth_date) VALUES
      (1, 1, 'Parent', 'parent', 'P', NULL), (2, 1, 'Other parent', 'parent', 'O', NULL),
      (3, 1, 'Holden Pettersen', 'child', 'H', '2013-04-02'), (4, 1, 'Brody', 'child', 'B', '2015-08-09'),
      (5, 1, 'Daphne', 'child', 'D', '2019-11-20'),
      (10, 2, 'Neighbor', 'parent', 'N', NULL), (11, 2, 'Neighbor kid', 'child', 'K', NULL);
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_parent', 1, 'family', true, 1), ('user_kid', 1, 'family', false, 3), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_parent', 'parent@gym-kids-test.example'), ('user_kid', 'kid@gym-kids-test.example'), ('user_neighbor', 'n@gym-kids-test.example');
  `);
  const tokens: Record<string, string> = {};
  for (const who of ["parent", "kid", "neighbor"]) {
    tokens[who] = crypto.randomBytes(32).toString("base64url");
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(tokens[who]).digest("hex"), `user_${who}`],
    );
  }

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.KIOSK_GYM_KIDS_TEST_LOG ?? "silent";
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  delete process.env.HOMEHUB_AGENT_API_KEY;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { readHouseholdTopic } = await import("../src/lib/voiceHouseholdData");
  const { dateInMaintenanceTimeZone } = await import("../src/lib/maintenanceDates");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const today = dateInMaintenanceTimeZone(ZONE);

  type Who = "parent" | "kid" | "neighbor" | "none" | { screen: string };
  const call = async (method: string, url: string, body?: unknown, who: Who = "parent") => {
    const headers: Record<string, string> = {};
    if (typeof who === "object") headers.cookie = `homehub_kiosk=${who.screen}`;
    else if (who !== "none") headers.cookie = `homehub_session=${tokens[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, body: parsed, text };
  };
  const ok = (result: { status: number; body: unknown }, status: number, what: string) => {
    assert.equal(result.status, status, `${what}: ${result.status} ${JSON.stringify(result.body)?.slice(0, 300)}`);
    return result.body as any;
  };
  const pair = async () => {
    const response = await fetch(`${base}/kiosk/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: PAIRING_KEY }) });
    assert.equal(response.status, 200, "pairing");
    const cookie = response.headers.getSetCookie().find(line => line.startsWith("homehub_kiosk="));
    assert.ok(cookie, "a pairing cookie");
    return cookie.split(";")[0].slice("homehub_kiosk=".length);
  };
  const gymCookie = await pair();
  const homeCookie = await pair();
  const gym = { screen: gymCookie };
  const home = { screen: homeCookie };
  const gymId = decodeURIComponent(gymCookie).split(".")[1];
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "workout", memberIds: [1, 2] }), 200, "make it the gym screen");
  // The PIN locks the parents' workouts; the kids' must keep working.
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }), 200, "set the gym PIN");

  const kitchenRoutine = { memberId: 4, name: "After school", days: EVERY_DAY, startsAt: "15:00", endsAt: "16:30", points: 2, steps: [{ text: "Unpack", icon: "backpack" }] };
  const strong = { memberIds: [3, 4], name: "Strong boys", days: EVERY_DAY, showsOn: "gym", steps: [{ text: "Burpee-a-thon", icon: "jump" }, { text: "Wall sit", icon: "timer" }] };
  const kidsAt = async () => ok(await call("GET", `/kiosk/gym/kids?timezone=${ZONE}`, undefined, gym), 200, "the gym screen's kids").workouts as Array<{
    id: string; kidName: string; name: string; sets: number; setsDone: number; finished: boolean; points: number; exercises: Array<{ text: string; icon: string }>;
  }>;

  // --- Before 0151: the kitchen's routines as they were; no gym ones --------------------------
  {
    const made = ok(await call("POST", "/routines", kitchenRoutine), 201, "a kitchen routine before 0151");
    assert.equal(made.showsOn, "kitchen");
    ok(await call("POST", "/routines", strong), 503, "a gym routine before 0151");
    assert.deepEqual(await kidsAt(), [], "the gym screen has none");
    const kitchen = ok(await call("GET", `/kiosk/routines?timezone=${ZONE}`, undefined, home), 200, "the kitchen's routines");
    assert.deepEqual(kitchen.routines.map((routine: { name: string }) => routine.name), ["After school"]);
    const listed = ok(await call("GET", "/routines"), 200, "the app's list");
    assert.deepEqual(listed.map((routine: { showsOn: string; sets: number }) => [routine.showsOn, routine.sets]), [["kitchen", 3]]);
  }
  await admin.query(m0151);
  await admin.query(m0151); // safe to run twice

  // --- Kids → Routines: parents make them, for several kids at once -----------------------------
  ok(await call("POST", "/routines", strong, "kid"), 403, "a kid's account can't make one");
  ok(await call("POST", "/routines", strong, "none"), 401, "nobody signed in");
  const made = ok(await call("POST", "/routines", strong), 201, "for Holden and Brody");
  assert.equal(made.copies.length, 1, "one routine each");
  assert.deepEqual([made, ...made.copies].map((r: any) => [r.memberId, r.showsOn, r.sets, r.points]), [["3", "gym", 3, 1], ["4", "gym", 3, 1]], "3 sets and 1 star unless a parent says");
  const holdenGym: string = made.id;
  const brodyGym: string = made.copies[0].id;
  const daphne = ok(await call("POST", "/routines", { memberIds: [5], name: "Daphne's moves", days: EVERY_DAY, showsOn: "gym", sets: 2, points: 3, steps: [{ text: "Frog jumps", icon: "jump" }] }), 201, "Daphne's own");
  assert.equal(daphne.copies, undefined, "one kid: no copies");
  ok(await call("PUT", `/routines/${holdenGym}`, { ...strong, memberIds: [3, 5] }), 400, "a change is for one kid");
  ok(await call("POST", `/routines/${holdenGym}/copy`, { memberIds: [5] }, "kid"), 403, "a kid's account can't copy one");
  ok(await call("POST", `/routines/${holdenGym}/copy`, { memberIds: [] }), 400, "no kids");
  ok(await call("POST", `/routines/${holdenGym}/copy`, { memberIds: [1] }), 400, "a parent isn't a kid");
  ok(await call("POST", `/routines/${holdenGym}/copy`, { memberIds: [11] }, "neighbor"), 404, "another household's routine");
  const copied = ok(await call("POST", `/routines/${holdenGym}/copy`, { memberIds: [4, 5] }), 201, "Copy to Brody and Daphne");
  assert.deepEqual(copied.made.map((r: any) => [r.memberId, r.name, r.showsOn]), [["5", "Strong boys", "gym"]]);
  assert.deepEqual(copied.skipped, [{ memberId: "4", why: "has" }], "Brody has it already");
  const daphneStrong: string = copied.made[0].id;
  const again = ok(await call("POST", `/routines/${holdenGym}/copy`, { memberIds: [5] }), 200, "again");
  assert.deepEqual([again.made, again.skipped], [[], [{ memberId: "5", why: "has" }]]);
  const neighbors = ok(await call("POST", "/routines", { ...strong, memberIds: [11] }, "neighbor"), 201, "another household's gym routine");

  // --- The kitchen never sees a gym routine ------------------------------------------------------
  {
    const gymWords = ["Strong boys", "Daphne's moves", "Burpee-a-thon", "Wall sit", "Frog jumps"];
    const routines = await call("GET", `/kiosk/routines?timezone=${ZONE}`, undefined, home);
    ok(routines, 200, "the kitchen's Kids → Routines");
    assert.deepEqual(routines.body.routines.map((routine: { name: string }) => routine.name), ["After school"]);
    const summary = await call("GET", `/kiosk/summary?timezone=${ZONE}`, undefined, home);
    ok(summary, 200, "the kitchen's summary");
    assert.deepEqual(summary.body.routines.map((routine: { name: string }) => routine.name), ["After school"], "Home's pills, Today, the school morning, pop-ups and cheers");
    for (const words of gymWords) assert.ok(!summary.text.includes(words) && !routines.text.includes(words), `the kitchen never says "${words}"`);
    const said = await readHouseholdTopic({ householdId: 1, householdName: "Gym kids test", propertyIds: [], screen: null, role: "home" }, "routines", null, today, ZONE);
    assert.ok(said.includes("After school"), "Homie reads the kitchen's routines");
    for (const words of gymWords) assert.ok(!said.includes(words), `Homie never reads "${words}"`);
    // Nor ticks or starts one.
    const step = made.steps[0].id;
    ok(await call("POST", `/kiosk/routines/${holdenGym}/steps/${step}`, { timezone: ZONE, done: true }, home), 404, "a kitchen tick on a gym routine");
    ok(await call("POST", `/kiosk/routines/${holdenGym}/start`, { timezone: ZONE }, home), 404, "Start on a gym routine");
    // And stars earned at the gym are the kitchen's stars too: one ledger (checked after Holden finishes).
  }

  // --- Each screen its own routes ------------------------------------------------------------------
  ok(await call("GET", `/kiosk/gym/kids?timezone=${ZONE}`, undefined, home), 403, "the kitchen on the gym's kids");
  ok(await call("POST", `/kiosk/gym/kids/${holdenGym}/sets/1`, { timezone: ZONE, done: true }, home), 403, "the kitchen marking a set");
  ok(await call("GET", `/kiosk/gym/kids?timezone=${ZONE}`, undefined, "none"), 401, "no screen");
  ok(await call("POST", `/kiosk/gym/kids/${holdenGym}/sets/1`, { timezone: ZONE, done: true }, "parent"), 401, "a sign-in isn't a screen");
  ok(await call("GET", `/kiosk/routines?timezone=${ZONE}`, undefined, gym), 403, "the gym on the kitchen's routines");

  // --- The gym screen, locked: the kids' workouts work; the parents' stay behind the PIN ------------
  ok(await call("GET", `/kiosk/workout/today?timezone=${ZONE}`, undefined, gym), 423, "the parents' workouts are locked");
  {
    const response = await call("GET", `/kiosk/gym/kids?timezone=${ZONE}`, undefined, gym);
    const workouts = ok(response, 200, "the kids' workouts while locked").workouts;
    assert.deepEqual(workouts.map((w: any) => [w.kidName, w.name, w.sets, w.setsDone, w.finished, w.points]), [
      ["Holden", "Strong boys", 3, 0, false, 1],
      ["Brody", "Strong boys", 3, 0, false, 1],
      ["Daphne", "Daphne's moves", 2, 0, false, 3],
      ["Daphne", "Strong boys", 3, 0, false, 1],
    ], "oldest kid first, each kid's in the order made");
    assert.deepEqual(workouts[0].exercises, [{ id: made.steps[0].id, text: "Burpee-a-thon", icon: "jump" }, { id: made.steps[1].id, text: "Wall sit", icon: "timer" }]);
    for (const words of ["Pettersen", "Parent", "After school", "memberId", "Neighbor"]) assert.ok(!response.text.includes(words), `nothing about "${words}"`);
  }
  const mark = (id: string, set: number | string, done: unknown = true, timezone = ZONE) => call("POST", `/kiosk/gym/kids/${id}/sets/${set}`, { timezone, done }, gym);
  for (const set of ["0", "6", "x", "1.5"]) ok(await mark(holdenGym, set), 400, `set ${set}`);
  ok(await mark(holdenGym, 1, "yes"), 400, "done is true or false");
  ok(await mark(holdenGym, 1, true, "Not/AZone"), 400, "a bad timezone");
  ok(await mark("abc", 1), 400, "a bad id");
  ok(await mark(neighbors.id, 1), 404, "another household's");
  const kitchenId = (ok(await call("GET", "/routines"), 200, "list").find((r: any) => r.name === "After school")).id;
  ok(await mark(kitchenId, 1), 404, "a kitchen routine has no sets");
  assert.equal(ok(await mark(holdenGym, 2), 409, "set 2 first").code, "order");
  assert.equal(ok(await mark(holdenGym, 1), 200, "set 1").setsDone, 1);
  assert.equal(ok(await mark(holdenGym, 1), 200, "a double tap").setsDone, 1);
  assert.equal(ok(await mark(holdenGym, 1, false), 200, "taken back").setsDone, 0);
  ok(await mark(holdenGym, 1), 200, "set 1 again");
  ok(await mark(holdenGym, 2), 200, "set 2");
  const before = await admin.query(`SELECT count(*)::int AS n FROM point_transactions WHERE member_id = 3`);
  assert.equal(before.rows[0].n, 0, "nothing paid before the last set");
  const finished = ok(await mark(holdenGym, 3), 200, "the last set");
  assert.deepEqual(finished, { ok: true, sets: 3, setsDone: 3, finished: true, justFinished: true, pointsEarned: 1 });
  const twice = ok(await mark(holdenGym, 3), 200, "tapped again");
  assert.deepEqual([twice.finished, twice.justFinished, twice.pointsEarned], [true, false, 0], "paid once a day");
  assert.equal(ok(await mark(holdenGym, 3, false), 409, "taking one back after").code, "finished");
  const paid = await admin.query(`SELECT points, type, description, created_by FROM point_transactions WHERE member_id = 3`);
  assert.deepEqual(paid.rows, [{ points: 1, type: "routine", description: "Gym workout: Strong boys", created_by: "wall-screen" }], "no parent's approval");
  const activity = await admin.query(`SELECT kind, actor_member_id, actor_label, target, detail, link, audience FROM household_activity WHERE household_id = 1 AND kind LIKE 'workout.%'`);
  assert.deepEqual(activity.rows, [{ kind: "workout.kid_done", actor_member_id: 3, actor_label: null, target: "Strong boys", detail: "at the gym screen", link: "/kids?view=routines", audience: "everyone" }]);
  {
    const workouts = await kidsAt();
    assert.deepEqual(workouts.map(w => [w.kidName, w.setsDone, w.finished]), [["Holden", 3, true], ["Brody", 0, false], ["Daphne", 0, false], ["Daphne", 0, false]]);
    // The kitchen's stars line counts it: one ledger.
    const summary = ok(await call("GET", `/kiosk/summary?timezone=${ZONE}`, undefined, home), 200, "the kitchen's summary");
    const holden = summary.points?.kids?.find((kid: { name?: string; memberId?: string }) => kid.memberId === "3");
    assert.equal(holden?.balance, 1, "Holden's star shows in the kitchen");
  }
  // Two sets: Daphne's own; then the copy is its own routine.
  ok(await mark(daphne.id, 1), 200, "Daphne set 1");
  assert.equal(ok(await mark(daphne.id, 2), 200, "Daphne set 2").pointsEarned, 3);
  assert.equal(ok(await mark(daphneStrong, 1), 200, "Daphne's copy").setsDone, 1);

  // Deleting a kid's workout takes it off the gym screen; the stars stay.
  ok(await call("DELETE", `/routines/${brodyGym}`), 204, "delete Brody's");
  assert.ok(!(await kidsAt()).some(w => w.id === brodyGym));

  console.log("kiosk gym kids integration tests passed");
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(error => { console.error("Couldn't drop the test schema", error); failed = true; });
  await admin.end();
}
if (failed) process.exit(1);

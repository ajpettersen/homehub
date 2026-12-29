// The gym screen's workout in parts, end to end through the real app (owner,
// 2026-12-29; migration 0162): before 0162 everything works as it did and what
// needs it answers 503; 0162 twice; section and perSide through the agent API;
// checking and unchecking parts, the last one completing the workout at the
// time of the tap and putting it back; the unlock outliving a restart; a kids'
// game once at the end, its star paid exactly once; the kids' progress, for
// parents and the owner's key only; and which day "today" is.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// No session, screen or pairing row is written anywhere else.
// Run: pnpm --filter @workspace/api-server run test:gym-sections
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
const schema = `gym_sections_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = (name: string) => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8");
const [before, m0162] = await Promise.all([
  Promise.all(["0112_agent_api.sql", "0144_kid_routine_starts.sql", "0148_gym_screen_settings.sql", "0151_gym_kid_workouts.sql", "0154_gym_kid_workouts_api.sql", "0155_kid_exercise_bests.sql"].map(migration)),
  migration("0162_gym_sections.sql"),
]);
const AGENT_KEY = crypto.randomBytes(32).toString("hex");

const PAIRING_KEY = `gym-sections-test-key-${crypto.randomBytes(8).toString("hex")}`;
const ZONE = "America/Chicago";
const EVERY_DAY = 127;

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  // What 0162 makes is left out (or dropped), so it runs here as on a database that hasn't had it.
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('workout_section_checks', 'gym_kid_workout_log')`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text NOT IN ('workout_section_checks', 'gym_kid_workout_log')
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  for (const sql of before) await admin.query(sql);
  await admin.query(`
    ALTER TABLE workout_exercises DROP COLUMN IF EXISTS section, DROP COLUMN IF EXISTS per_side;
    ALTER TABLE kid_routine_steps DROP COLUMN IF EXISTS once_at_end;
    ALTER TABLE kiosk_gym_settings DROP COLUMN IF EXISTS unlocked_until;
  `);
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Gym kids test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials, birth_date) VALUES
      (1, 1, 'Parent', 'parent', 'P', NULL), (2, 1, 'Other parent', 'parent', 'O', NULL),
      (3, 1, 'Riley Sample', 'child', 'R', '2013-04-02'), (4, 1, 'Jordan', 'child', 'J', '2015-08-09'),
      (5, 1, 'Casey', 'child', 'C', '2019-11-20'),
      (10, 2, 'Neighbor', 'parent', 'N', NULL), (11, 2, 'Neighbor kid', 'child', 'K', NULL);
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_parent', 1, 'family', true, 1), ('user_kid', 1, 'family', false, 3), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_parent', 'parent@gym-sections-test.example'), ('user_kid', 'kid@gym-sections-test.example'), ('user_neighbor', 'n@gym-sections-test.example');
  `);
  // The household's real zone, and Workouts' own column at its default.
  await admin.query(`INSERT INTO household_notification_preferences (household_id, timezone) VALUES (1, 'America/Chicago')`);
  await admin.query(`INSERT INTO workout_preferences (household_id, timezone) VALUES (1, 'UTC')`);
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
  process.env.LOG_LEVEL = process.env.GYM_SECTIONS_TEST_LOG ?? "silent";
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  process.env.HOMEHUB_AGENT_API_KEY = AGENT_KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = "parent@gym-sections-test.example";
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { workoutToday } = await import("../src/lib/workoutReminders");
  const { forgetGymLocks, unlocksStored } = await import("../src/lib/gymScreen");
  const { dateInMaintenanceTimeZone } = await import("../src/lib/maintenanceDates");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const today = dateInMaintenanceTimeZone(ZONE);

  type Who = "parent" | "kid" | "neighbor" | "none" | "agent" | { screen: string };
  const call = async (method: string, url: string, body?: unknown, who: Who = "parent") => {
    const headers: Record<string, string> = {};
    if (typeof who === "object") headers.cookie = `homehub_kiosk=${who.screen}`;
    else if (who === "agent") headers.authorization = `Bearer ${AGENT_KEY}`;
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
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }), 200, "set the gym PIN");


  type Section = { section: string; checkedAt: string | null };
  const lift = {
    title: "Lower body day", workoutDate: today, participantIds: ["1", "2"], status: "scheduled",
    exercises: [
      { name: "Box jump", sets: 2, reps: 6, section: "warmup" },
      { name: "Goblet squat", sets: 3, reps: 10, section: "weights" },
      { name: "Split squat", sets: 3, reps: 10, section: "weights", perSide: true },
      { name: "Hip flexor stretch", durationSeconds: 30, section: "stretch", perSide: true },
    ],
  };
  const plain = { ...lift, title: "Plain day", exercises: [{ name: "Box jump", sets: 2, reps: 6 }, { name: "Single-leg deadlift", sets: 3, reps: 10 }, { name: "Pigeon pose", durationSeconds: 30 }] };
  const put = (externalId: string, body: unknown, who: Who = "agent") => call("PUT", `/workout-sessions/by-external-id/${externalId}`, body, who);
  const onScreen = async () => ok(await call("GET", `/kiosk/workout/today?timezone=${ZONE}`, undefined, gym), 200, "the gym's workouts").workouts as Array<{
    id: string; title: string; done: boolean; sections: Section[]; exercises: Array<{ name: string; section: string; perSide: boolean }>;
  }>;
  const check = (workoutId: string | number, section: string, done: boolean, extra: object = {}, who: Who = gym) =>
    call("POST", `/kiosk/workout/${workoutId}/sections/${section}`, { timezone: ZONE, done, ...extra }, who);
  const rowOf = async (workoutId: string | number) => (await admin.query(`SELECT session_status, completed_at FROM "${schema}".workouts WHERE id = $1`, [workoutId])).rows[0] as { session_status: string; completed_at: Date | null };
  const stars = async (memberId: number) => Number((await admin.query(`SELECT coalesce(sum(points), 0) AS n FROM "${schema}".point_transactions WHERE member_id = $1`, [memberId])).rows[0].n);
  const unlock = async () => ok(await call("POST", "/kiosk/gym/unlock", { pin: "2468" }, gym), 200, "unlock");

  const hoops = { memberIds: [3], title: "Hoops workout", date: today, sets: 2, stars: 1, exercises: [{ text: "10 defensive slides" }, { text: "Free throws in a minute", icon: "hoop", keepScore: "highest", onceAtEnd: true }] };
  const kidPut = (externalId: string, body: unknown, who: Who = "agent") => call("PUT", `/gym-kid-workouts/by-external-id/${externalId}`, body, who);
  const tap = (id: string, set: number, done = true) => call("POST", `/kiosk/gym/kids/${id}/sets/${set}`, { timezone: ZONE, done }, gym);
  const kidCard = async (id: string) => (ok(await call("GET", `/kiosk/gym/kids?timezone=${ZONE}`, undefined, gym), 200, "the kids").workouts as Array<{ id: string; sets: number; setsDone: number; finished: boolean; exercises: Array<{ id: string; atEnd?: boolean }> }>).find(item => item.id === id)!;
  const progress = (query = "", who: Who = "parent") => call("GET", `/gym-kid-workouts/progress${query}`, undefined, who);

  // --- Before 0162: as it was; what needs it says 503 ------------------------------------------
  const oldKid = ok(await kidPut("old-hoops", { ...hoops, memberIds: [5], title: "Old hoops", exercises: [{ text: "10 defensive slides" }] }), 201, "a kids' workout before 0162").workouts[0];
  {
    ok(await put("early", lift), 503, "sections before 0162");
    ok(await put("plain", plain), 201, "a workout without them");
    await unlock();
    const [workout] = await onScreen();
    assert.deepEqual(workout.sections, [{ section: "warmup", checkedAt: null }, { section: "weights", checkedAt: null }, { section: "stretch", checkedAt: null }], "worked out from the words");
    const refused = ok(await check(workout.id, "warmup", true), 503, "a check before 0162");
    assert.equal(refused.code, "not_ready");
    assert.equal(ok(await check(workout.id, "stretch", true), 200, "the last part still completes it").done, true);
    assert.equal(ok(await check(workout.id, "stretch", false), 200, "and puts it back").done, false);
    ok(await kidPut("early-hoops", hoops), 503, "an end game before 0162");
    ok(await progress(), 503, "progress before 0162");
    for (const set of [1, 2]) ok(await tap(oldKid.id, set), 200, `set ${set} before 0162`);
    assert.equal(await stars(5), 1);
  }

  // --- 0162, twice ------------------------------------------------------------------------------
  await admin.query(`SET search_path TO "${schema}"`);
  await admin.query(m0162);
  await admin.query(m0162);
  {
    const kid = ok(await progress(), 200, "progress").kids.find((item: { memberId: string }) => item.memberId === "5");
    assert.deepEqual([kid.workoutsFinished, kid.setsDone, kid.starsEarned], [1, 2, 1], "what was done before is filled in");
  }

  // --- The fields through the agent API ----------------------------------------------------------
  const made = ok(await put("lift", lift), 201, "a workout with sections");
  assert.deepEqual(made.exercises.map((item: any) => [item.section, item.perSide]), [["warmup", false], ["weights", false], ["weights", true], ["stretch", true]]);
  ok(await put("lift", { ...lift, exercises: [{ name: "Squat", section: "legs" }] }), 400, "not a section");
  ok(await put("lift", { ...lift, exercises: [{ name: "Squat", perSide: "yes" }] }), 400, "not a side");
  const guessed = ok(await call("GET", "/workout-sessions/by-external-id/plain", undefined, "agent"), 200, "one without fields");
  assert.deepEqual(guessed.exercises.map((item: any) => [item.section, item.sectionGuessed, item.perSide]), [["warmup", true, false], ["weights", true, true], ["stretch", true, false]]);

  // --- Checking parts at the screen -----------------------------------------------------------------
  const id = made.id as number;
  {
    const now = async () => (await onScreen()).find(item => item.id === String(id))!;
    const first = ok(await check(id, "warmup", true), 200, "check the warm-up");
    assert.equal(first.done, false);
    const at = first.sections[0].checkedAt;
    assert.ok(at);
    assert.equal(ok(await check(id, "warmup", true), 200, "a double tap").sections[0].checkedAt, at, "keeps the first time");
    assert.equal((await now()).sections[0].checkedAt, at, "a reload has it");
    assert.equal(ok(await check(id, "warmup", false), 200, "uncheck").sections[0].checkedAt, null);
    assert.equal((await rowOf(id)).session_status, "scheduled");
    // Stretching completes it with the time of the tap, whatever the others say.
    const tapped = new Date(Date.now() - 20 * 60_000).toISOString();
    const last = ok(await check(id, "stretch", true, { at: tapped }), 200, "stretching");
    assert.equal(last.done, true);
    const row = await rowOf(id);
    assert.equal(row.session_status, "completed");
    assert.equal(row.completed_at?.toISOString(), tapped, "completed when it was tapped");
    const api = ok(await call("GET", "/workout-sessions/by-external-id/lift", undefined, "agent"), 200, "the agent reads the checks");
    assert.deepEqual(api.sections, [{ section: "warmup", checkedAt: null }, { section: "weights", checkedAt: null }, { section: "stretch", checkedAt: tapped }]);
    assert.equal(ok(await check(id, "stretch", false), 200, "uncheck stretching").done, false);
    assert.deepEqual(await rowOf(id), { session_status: "scheduled", completed_at: null }, "back to scheduled");
    // Completed in the app reads the same at the screen, and the old buttons' routes still work.
    ok(await call("POST", `/workout-sessions/${id}/complete`, {}), 200, "completed in the app");
    assert.ok((await now()).sections[2].checkedAt);
    ok(await call("POST", `/kiosk/workout/${id}/reopen`, { timezone: ZONE }, gym), 200, "reopen");
    assert.equal((await now()).sections[2].checkedAt, null);
    ok(await call("POST", `/kiosk/workout/${id}/complete`, { timezone: ZONE }, gym), 200, "complete");
    ok(await call("POST", `/kiosk/workout/${id}/reopen`, { timezone: ZONE }, gym), 200, "reopen again");
    ok(await check(id, "finisher", true), 404, "a part it doesn't have");
    ok(await check(id, "legs", true), 400, "not a part");
    ok(await check(999_999, "warmup", true), 404, "not a workout");
    ok(await check(id, "warmup", true, {}, home), 403, "the kitchen can't");
    ok(await check(id, "warmup", true, {}, "none"), 401, "nor a stranger");
    const tomorrow = ok(await put("tomorrow", { ...lift, title: "Tomorrow", workoutDate: new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10) }), 201, "tomorrow's");
    ok(await check(tomorrow.id, "warmup", true), 404, "only today's");
  }

  // --- The unlock outlives a restart; locking ends it ----------------------------------------------
  {
    await unlock();
    await unlocksStored();
    forgetGymLocks();
    ok(await call("GET", `/kiosk/workout/today?timezone=${ZONE}`, undefined, gym), 200, "still open after a restart");
    ok(await call("POST", "/kiosk/gym/lock", {}, gym), 200, "lock");
    await unlocksStored();
    forgetGymLocks();
    ok(await check(id, "warmup", true), 423, "locked, after a restart too");
  }

  // --- Once at the end: the game alone after the last set, the star once ----------------------------
  {
    ok(await kidPut("hoops", { ...hoops, exercises: [{ text: "Free throws", onceAtEnd: true }] }), 400, "something has to stay in the sets");
    const routine = ok(await kidPut("hoops", hoops), 201, "with an end game").workouts[0];
    assert.deepEqual(routine.exercises.map((item: any) => item.onceAtEnd), [false, true]);
    assert.deepEqual((await kidCard(routine.id)).exercises.map(item => !!item.atEnd), [false, true]);
    ok(await tap(routine.id, 3), 409, "the game waits for the sets");
    for (const set of [1, 2]) assert.equal(ok(await tap(routine.id, set), 200, `set ${set}`).finished, false, "the last set doesn't finish it");
    assert.equal(await stars(3), 0, "nothing paid yet");
    assert.equal(ok(await tap(routine.id, 2, false), 200, "take set 2 back").setsDone, 1);
    ok(await tap(routine.id, 2), 200, "set 2 again");
    // The replace the assistant does each day leaves the setting alone when it isn't said.
    ok(await kidPut("hoops", { ...hoops, exercises: hoops.exercises.map(({ onceAtEnd: _, ...item }) => item) }), 200, "replaced without the flag");
    assert.equal((await kidCard(routine.id)).exercises.some(item => item.atEnd), true, "kept");
    const [one, two] = await Promise.all([tap(routine.id, 3), tap(routine.id, 3)]);
    assert.deepEqual([one.status, two.status], [200, 200]);
    assert.deepEqual([one.body.justFinished, two.body.justFinished].sort(), [false, true], "two taps at once finish it once");
    ok(await tap(routine.id, 3), 200, "again");
    assert.equal(await stars(3), 1, "one star, once");
    ok(await tap(routine.id, 3, false), 409, "finished stays finished");
    ok(await tap(oldKid.id, 6), 400, "no such set");
    const game = (await kidCard(routine.id)).exercises.find(item => item.atEnd)!;
    for (const value of [7, 11, 9]) ok(await call("POST", `/kiosk/gym/kids/${routine.id}/exercises/${game.id}/score`, { timezone: ZONE, value }, gym), 200, `a score of ${value}`);
    assert.equal(await stars(3), 1, "scores pay nothing");
  }

  // --- Progress: parents and the key only ------------------------------------------------------------
  {
    const kids = ok(await progress(`?from=${today}&to=${today}`, "agent"), 200, "the key reads progress").kids as any[];
    assert.deepEqual(kids.map(kid => kid.name), ["Riley", "Jordan", "Casey"], "first names, oldest first");
    const riley = kids[0];
    assert.deepEqual([riley.workoutsStarted, riley.workoutsFinished, riley.setsDone, riley.starsEarned], [1, 1, 2, 1]);
    assert.equal(riley.workouts[0].externalId, "hoops");
    assert.ok(riley.workouts[0].finishedAt && riley.workouts[0].startedAt);
    assert.deepEqual(riley.scores.map((score: any) => [score.value, score.personalBest]), [[7, false], [11, true], [9, false]]);
    assert.deepEqual(riley.personalBests.map((best: any) => [best.best, best.kind]), [[11, "highest"]]);
    assert.deepEqual([kids[1].workouts, kids[1].scores], [[], []]);
    // It outlives the workout.
    ok(await call("DELETE", "/gym-kid-workouts/by-external-id/hoops", undefined, "agent"), 204, "delete it");
    assert.equal(ok(await progress(), 200, "after").kids[0].workoutsFinished, 1);
    assert.equal(ok(await progress("?from=2020-01-01&to=2020-01-31"), 200, "another month").kids[0].workoutsStarted, 0);
    ok(await progress("?from=2020-01-01&to=2020-12-31"), 400, "a year at once");
    ok(await progress("", "kid"), 403, "a kid's login");
    ok(await progress("", "none"), 401, "nobody");
    const other = ok(await progress("", "neighbor"), 200, "another household");
    assert.deepEqual(other.kids.map((kid: any) => [kid.name, kid.workoutsStarted]), [["Neighbor", 0]], "sees only its own");
    for (const who of [gym, home]) assert.equal((await progress("", who)).status, 401, "never a wall screen");
    assert.equal((await call("GET", "/kiosk/gym-kid-workouts/progress", undefined, gym)).status, 401, "nor under /api/kiosk");
  }

  // --- Today is the household's day: a stored UTC is no choice ---------------------------------------
  for (const [now, day] of [["2026-12-30T00:30:00Z", "2026-12-29"], ["2026-12-30T05:59:00Z", "2026-12-29"], ["2026-12-30T06:00:00Z", "2026-12-30"], ["2026-07-05T04:30:00Z", "2026-07-04"]]) {
    assert.equal(await workoutToday(1, new Date(now)), day, now);
  }
  await admin.query(`UPDATE "${schema}".workout_preferences SET timezone = 'America/Denver' WHERE household_id = 1`);
  assert.equal(await workoutToday(1, new Date("2026-12-30T06:30:00Z")), "2026-12-29", "a zone that was picked wins");
  console.log("gym sections: end to end ok");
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

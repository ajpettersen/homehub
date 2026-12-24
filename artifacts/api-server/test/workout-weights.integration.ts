// The parents' weights on the gym screen's shared card end to end, through the real app (AJ, 2026-12-24: "add in
// the weight we are choosing for the exercise"; migration 0156). Covers: before 0156 reads work and saving answers
// 503; the gym screen's route only (never the kitchen screen), only for a person on that screen taking part in one
// of today's workouts there, never an exercise the plan says takes no weight; halves, 0–999.5; one row per person,
// words and day (a second save replaces, null clears); today's, else the last one, per person; the planned weight
// never changes; the latest 30 kept; the app shows a workout's weights to the parents in it and lets them fix one;
// another adult's weights only on shared workouts; Harper's key reads both parents' but never writes; neighbors
// and kids see nothing.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL points at (tables, indexes and foreign
// keys, no rows), dropped at the end. No session, screen or pairing row is written anywhere else.
// Run: pnpm --filter @workspace/api-server run test:workout-weights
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
const schema = `workout_weights_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = (name: string) => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8");
const [m0148, m0156] = await Promise.all(["0148_gym_screen_settings.sql", "0156_workout_weights.sql"].map(migration));

const PAIRING_KEY = `gym-weights-test-key-${crypto.randomBytes(8).toString("hex")}`;
const AGENT_KEY = crypto.randomBytes(32).toString("hex");
const OWNER_EMAIL = "aj@gym-weights-test.example";
const ZONE = "America/Chicago";

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const skip = `tablename NOT LIKE 'kiosk_gym%' AND tablename <> 'workout_weights'`;
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND ${skip}`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text NOT LIKE 'kiosk_gym%' AND conrelid::regclass::text <> 'workout_weights'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  await admin.query(m0148);
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Gym weights test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'AJ', 'parent', 'A'), (2, 1, 'Emily', 'parent', 'E'), (3, 1, 'Holden', 'child', 'H'), (10, 2, 'Neighbor', 'parent', 'N'),
      (4, 1, 'Grandpa', 'parent', 'G'), (5, 1, 'AJ Pettersen', 'parent', 'AP');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_aj', 1, 'family', true, 1), ('user_emily', 1, 'family', false, 2), ('user_kid', 1, 'family', false, 3), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_aj', '${OWNER_EMAIL}'), ('user_emily', 'e@gym-weights-test.example'), ('user_kid', 'k@gym-weights-test.example'), ('user_neighbor', 'n@gym-weights-test.example');
    INSERT INTO workout_preferences (household_id, timezone) VALUES (1, '${ZONE}');
  `);
  const tokens: Record<string, string> = {};
  for (const who of ["aj", "emily", "kid", "neighbor"]) {
    tokens[who] = crypto.randomBytes(32).toString("base64url");
    await admin.query(`INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(tokens[who]).digest("hex"), `user_${who}`]);
  }

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.WORKOUT_WEIGHTS_TEST_LOG ?? "silent";
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  process.env.HOMEHUB_AGENT_API_KEY = AGENT_KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = OWNER_EMAIL;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { dateInMaintenanceTimeZone, addMaintenanceDays } = await import("../src/lib/maintenanceDates");
  const { WEIGHTS_KEPT, resetWeightLimits, takesWeight } = await import("../src/lib/workoutWeights");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const today = dateInMaintenanceTimeZone(ZONE);
  const yesterday = addMaintenanceDays(today, -1);

  type Who = "aj" | "emily" | "kid" | "neighbor" | "key" | { screen: string };
  const call = async (method: string, url: string, body?: unknown, who: Who = "aj") => {
    const headers: Record<string, string> = {};
    if (who === "key") headers.authorization = `Bearer ${AGENT_KEY}`;
    else if (typeof who === "object") headers.cookie = `homehub_kiosk=${who.screen}`;
    else headers.cookie = `homehub_session=${tokens[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, body: parsed };
  };
  const ok = (result: { status: number; body: unknown }, status: number, what: string) => {
    assert.equal(result.status, status, `${what}: ${result.status} ${JSON.stringify(result.body)?.slice(0, 300)}`);
    return result.body as any;
  };
  const pair = async () => {
    const response = await fetch(`${base}/kiosk/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: PAIRING_KEY }) });
    assert.equal(response.status, 200, "pairing");
    return response.headers.getSetCookie().find(line => line.startsWith("homehub_kiosk="))!.split(";")[0].slice("homehub_kiosk=".length);
  };
  const gymCookie = await pair();
  const gym = { screen: gymCookie };
  const home = { screen: await pair() };
  ok(await call("PATCH", `/household/kiosk-screens/${decodeURIComponent(gymCookie).split(".")[1]}`, { role: "workout", memberIds: [1, 2] }), 200, "the gym screen");

  // Plain rules: duration only, marked bodyweight, a planned 0 take no weight; anything else does (never by name).
  assert.equal(takesWeight({ weightLbs: null, reps: 10, durationSeconds: null, notes: null }), true);
  assert.equal(takesWeight({ weightLbs: null, reps: null, durationSeconds: 60, notes: null }), false, "time only");
  assert.equal(takesWeight({ weightLbs: null, reps: 12, durationSeconds: null, notes: "Bodyweight" }), false, "marked bodyweight");
  assert.equal(takesWeight({ weightLbs: 0, reps: 12, durationSeconds: null, notes: null }), false, "planned 0");
  assert.equal(takesWeight({ weightLbs: null, reps: 12, durationSeconds: null, notes: null }), true, "a push-up isn't guessed");

  // Today's shared workout (100), AJ's alone (102), Emily's yesterday (101), one not today (103).
  await admin.query(`
    INSERT INTO workouts (id, member_id, title, workout_date, scheduled_date, scheduled_timezone, session_status, session_kind) VALUES
      (100, 1, 'Lift', '${today}', '${today}', '${ZONE}', 'scheduled', 'weekly_plan'),
      (101, 2, 'Lift', '${yesterday}', '${yesterday}', '${ZONE}', 'completed', 'weekly_plan'),
      (102, 1, 'AJ only', '${today}', '${today}', '${ZONE}', 'scheduled', 'weekly_plan'),
      (103, 1, 'Later', '${addMaintenanceDays(today, 2)}', '${addMaintenanceDays(today, 2)}', '${ZONE}', 'scheduled', 'weekly_plan');
    INSERT INTO workout_participants (workout_id, member_id) VALUES (100, 1), (100, 2), (100, 4), (101, 2), (102, 1), (103, 1), (103, 2);
    INSERT INTO workout_exercises (id, workout_id, sort_order, name, sets, reps, weight_lbs, duration_seconds, notes) VALUES
      (1000, 100, 0, 'Goblet squat', 2, 10, 30, NULL, NULL),
      (1001, 100, 1, 'Plank', NULL, NULL, NULL, 60, NULL),
      (1002, 100, 2, 'Push-up', 2, 12, NULL, NULL, 'bodyweight'),
      (1010, 101, 0, 'goblet  SQUAT', 2, 10, NULL, NULL, NULL),
      (1020, 102, 0, 'Row', 2, 10, NULL, NULL, NULL),
      (1030, 103, 0, 'Goblet squat', 2, 10, NULL, NULL, NULL);
  `);
  const weigh = (workout: number, exercise: number, body: unknown, who: Who = gym) => call("POST", `/kiosk/workout/${workout}/exercises/${exercise}/weights`, { timezone: ZONE, ...(body as object) }, who);
  const exerciseOn = async (id: string) => (ok(await call("GET", `/kiosk/workout/today?timezone=${ZONE}`, undefined, gym), 200, "today").workouts as any[])
    .flatMap(workout => workout.exercises).find((exercise: { id: string }) => exercise.id === id);

  // Before 0156: today reads, no weights; saving answers 503; the app reads nothing.
  assert.equal((await exerciseOn("1000")).weights, undefined, "no weights before 0156");
  ok(await weigh(100, 1000, { memberId: "1", lbs: 50 }), 503, "saving before 0156");
  assert.deepEqual(ok(await call("GET", "/workout-sessions/100/weights"), 200, "app before 0156").weights, []);
  assert.deepEqual(ok(await call("GET", "/workout-weights"), 200, "list before 0156").people, []);
  await admin.query(m0156);
  await admin.query(m0156); // safe twice

  // Emily's goblet squat yesterday, alone (other words' spacing and case): never on the shared card.
  await admin.query(`INSERT INTO workout_weights (id, household_id, member_id, exercise_key, exercise, half_lbs, day, workout_id, workout_exercise_id)
    VALUES (9001, 1, 2, 'goblet squat', 'goblet  SQUAT', 80, '${yesterday}', 101, 1010);
    INSERT INTO workout_weight_sharers (weight_id, member_id) VALUES (9001, 2)`);
  // Only the people picked for this screen (AJ and Emily, not Grandpa); on a shared card, only weights logged together.
  assert.deepEqual((await exerciseOn("1000")).weights, [{ memberId: "1", today: null, last: null }, { memberId: "2", today: null, last: null }], "Emily's solo weight stays off the shared card; Grandpa isn't on this screen");
  await admin.query(`INSERT INTO workout_weights (id, household_id, member_id, exercise_key, exercise, half_lbs, day)
    VALUES (9002, 1, 2, 'goblet squat', 'Goblet squat', 70, '${addMaintenanceDays(today, -3)}');
    INSERT INTO workout_weight_sharers (weight_id, member_id) VALUES (9002, 1), (9002, 2)`);
  const squat = await exerciseOn("1000");
  assert.deepEqual(squat.weights, [{ memberId: "1", today: null, last: null }, { memberId: "2", today: null, last: 35 }], "Emily's last from a workout shared with AJ");
  // A one-person card uses that person's own: AJ's solo row on 102.
  await admin.query(`INSERT INTO workout_weights (id, household_id, member_id, exercise_key, exercise, half_lbs, day)
    VALUES (9003, 1, 1, 'row', 'Row', 60, '${yesterday}');
    INSERT INTO workout_weight_sharers (weight_id, member_id) VALUES (9003, 1)`);
  assert.deepEqual((await exerciseOn("1020")).weights, [{ memberId: "1", today: null, last: 30 }], "a one-person card: their own last");
  assert.equal((await exerciseOn("1001")).weights, undefined, "time only: no chip");
  assert.equal((await exerciseOn("1002")).weights, undefined, "marked bodyweight: no chip");

  // Only the gym screen, only valid weights, only someone taking part, only today's workouts there.
  ok(await weigh(100, 1000, { memberId: "1", lbs: 50 }, home), 403, "the kitchen screen");
  for (const lbs of [1000, 22.3, -1, "50", undefined, true]) ok(await weigh(100, 1000, { memberId: "1", lbs }), 400, `a weight of ${String(lbs)}`);
  ok(await weigh(100, 1000, { memberId: "3", lbs: 20 }), 404, "a kid not on this screen");
  ok(await weigh(102, 1020, { memberId: "2", lbs: 20 }), 404, "not taking part in that workout");
  ok(await weigh(100, 1001, { memberId: "1", lbs: 20 }), 404, "an exercise with no weight");
  ok(await weigh(100, 1020, { memberId: "1", lbs: 20 }), 404, "another workout's exercise");
  ok(await weigh(103, 1030, { memberId: "1", lbs: 20 }), 404, "not today's");
  ok(await weigh(101, 1010, { memberId: "2", lbs: 20 }), 404, "yesterday's");

  // Saves: halves, one per day (a second replaces), the planned weight unchanged.
  assert.deepEqual(ok(await weigh(100, 1000, { memberId: "1", lbs: 50 }), 200, "AJ"), { ok: true, memberId: "1", lbs: 50 });
  ok(await weigh(100, 1000, { memberId: "2", lbs: 22.5 }), 200, "Emily, a half");
  ok(await weigh(100, 1000, { memberId: "1", lbs: 55 }), 200, "AJ again");
  const saved = await exerciseOn("1000");
  assert.deepEqual(saved.weights, [{ memberId: "1", today: 55, last: null }, { memberId: "2", today: 22.5, last: 35 }]);
  assert.deepEqual((await admin.query(`SELECT array_agg(sh.member_id ORDER BY sh.member_id) AS who FROM workout_weight_sharers sh JOIN workout_weights w ON w.id = sh.weight_id WHERE w.member_id = 2 AND w.day = $1`, [today])).rows[0].who, [1, 2, 4], "who took part, noted when logged");
  assert.equal(saved.weightLbs, 30, "the planned weight stays");
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM workout_weights WHERE member_id = 1 AND day = $1`, [today])).rows[0].n, 1, "one row a day");
  ok(await weigh(100, 1000, { memberId: "1", lbs: null }), 200, "cleared");
  assert.deepEqual((await exerciseOn("1000")).weights[0], { memberId: "1", today: null, last: null });
  ok(await weigh(100, 1000, { memberId: "1", lbs: 0 }), 200, "zero is a weight");
  ok(await weigh(100, 1000, { memberId: "1", lbs: 999.5 }), 200, "the top");
  ok(await weigh(100, 1000, { memberId: "1", lbs: 50 }), 200, "back to 50");

  // The app: the parents in the workout read and fix; others don't.
  assert.deepEqual(ok(await call("GET", "/workout-sessions/100/weights"), 200, "AJ's view").weights.sort((a: any, b: any) => a.memberId.localeCompare(b.memberId)),
    [{ exerciseId: "1000", memberId: "1", lbs: 50 }, { exerciseId: "1000", memberId: "2", lbs: 22.5 }]);
  ok(await call("GET", "/workout-sessions/100/weights", undefined, "kid"), 403, "a kid");
  ok(await call("GET", "/workout-sessions/100/weights", undefined, "neighbor"), 404, "a neighbor");
  ok(await call("GET", "/workout-sessions/101/weights"), 404, "AJ isn't in Emily's workout");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1000", memberId: "2", lbs: 25 }), 200, "AJ fixes Emily's on their shared workout");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1000", memberId: "2", lbs: 25.2 }), 400, "not a half");
  ok(await call("PUT", "/workout-sessions/101/weights", { exerciseId: "1010", memberId: "2", lbs: 45 }), 404, "not AJ's workout");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1020", memberId: "2", lbs: 45 }), 404, "another workout's exercise");
  ok(await call("PUT", "/workout-sessions/101/weights", { exerciseId: "1010", memberId: "2", lbs: 45 }, "emily"), 200, "Emily fixes her own");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1000", memberId: "3", lbs: 45 }), 404, "not someone in it");

  // The lists: AJ sees his own and Emily's on shared workouts only; Emily the same way round; the key both.
  const ajList = ok(await call("GET", "/workout-weights"), 200, "AJ's list").people as any[];
  const emilyInAj = ajList.find(person => person.memberId === "2");
  assert.deepEqual(emilyInAj.exercises[0].recent.map((entry: any) => entry.workoutId), ["100", null], "Emily's only those logged with AJ (not her solo 101)");
  assert.equal(ajList.find(person => person.memberId === "1").exercises[0].latest, 50);
  const keyList = ok(await call("GET", "/workout-weights", undefined, "key"), 200, "the key's list").people as any[];
  assert.deepEqual(keyList.find(person => person.memberId === "2").exercises[0].recent.map((entry: any) => [entry.workoutId, entry.lbs]), [["100", 25], ["101", 45], [null, 35]], "the key reads both parents', solo ones too");
  assert.equal(ok(await call("GET", "/workout-sessions/101/weights", undefined, "key"), 200, "the key reads any workout's").weights[0].lbs, 45);
  for (const [method, url, body] of [
    ["PUT", "/workout-sessions/100/weights", { exerciseId: "1000", memberId: "1", lbs: 60 }],
    ["POST", "/workout-sessions/100/weights", {}], ["DELETE", "/workout-sessions/100/weights", undefined],
  ] as const) ok(await call(method, url, body, "key"), 403, `the key can't ${method} a weight`);
  ok(await call("GET", "/workout-weights", undefined, "kid"), 403, "a kid's list");
  assert.deepEqual(ok(await call("GET", "/workout-weights", undefined, "neighbor"), 200, "a neighbor's").people, []);
  ok(await call("GET", "/workout-health", undefined, "key"), 200, "Health unchanged for the key");

  // Sharing is judged by who took part then: AJ joining Emily's solo workout later sees and changes nothing of hers.
  await admin.query(`INSERT INTO workout_participants (workout_id, member_id) VALUES (101, 1)`);
  assert.deepEqual(ok(await call("GET", "/workout-sessions/101/weights"), 200, "AJ, now on 101").weights, [], "her solo weight stays hers");
  ok(await call("PUT", "/workout-sessions/101/weights", { exerciseId: "1010", memberId: "2", lbs: 99 }), 404, "AJ can't change it");
  ok(await call("PUT", "/workout-sessions/101/weights", { exerciseId: "1010", memberId: "2", lbs: null }), 404, "or clear it");
  assert.ok(!(ok(await call("GET", "/workout-weights"), 200, "AJ's list").people as any[]).find(person => person.memberId === "2")?.exercises[0].recent.some((entry: any) => entry.workoutId === "101"), "nor list it");
  assert.equal(ok(await call("GET", "/workout-sessions/101/weights", undefined, "emily"), 200, "Emily").weights[0].lbs, 45, "still hers");
  assert.equal(ok(await call("GET", "/workout-sessions/101/weights", undefined, "key"), 200, "the key").weights[0].lbs, 45, "the key still reads it");

  // A replace remakes the exercise rows (Harper's PUT by-external-id): the weights follow the words.
  await admin.query(`DELETE FROM workout_exercises WHERE id = 1000;
    INSERT INTO workout_exercises (id, workout_id, sort_order, name, sets, reps) VALUES (1004, 100, 0, 'Goblet Squat', 3, 8)`);
  const remade = ok(await call("GET", "/workout-sessions/100/weights"), 200, "after a replace").weights as any[];
  assert.deepEqual(remade.map(entry => entry.exerciseId).sort(), ["1004", "1004"], "matched to the new row by its words");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1004", memberId: "2", lbs: 27.5 }), 200, "and still fixable");

  // A moved workout: a fix or clear works on the day the weight was logged, never another day's solo weight.
  const d1 = addMaintenanceDays(today, -5), d2 = addMaintenanceDays(today, -4);
  await admin.query(`
    INSERT INTO workouts (id, member_id, title, workout_date, scheduled_date, scheduled_timezone, session_status, session_kind)
      VALUES (104, 1, 'Moved', '${d1}', '${d1}', '${ZONE}', 'completed', 'weekly_plan');
    INSERT INTO workout_participants (workout_id, member_id) VALUES (104, 1), (104, 2);
    INSERT INTO workout_exercises (id, workout_id, sort_order, name, sets, reps) VALUES (1040, 104, 0, 'Reverse lunge', 2, 8);
    INSERT INTO workout_weights (id, household_id, member_id, exercise_key, exercise, half_lbs, day, workout_id, workout_exercise_id) VALUES
      (9020, 1, 2, 'reverse lunge', 'Reverse lunge', 40, '${d1}', 104, 1040),
      (9021, 1, 2, 'reverse lunge', 'Reverse lunge', 60, '${d2}', NULL, NULL);
    INSERT INTO workout_weight_sharers (weight_id, member_id) VALUES (9020, 1), (9020, 2), (9021, 2);
    UPDATE workouts SET workout_date = '${d2}', scheduled_date = '${d2}' WHERE id = 104;
  `);
  const lunges = async () => (await admin.query(`SELECT day::text AS day, half_lbs AS half FROM workout_weights WHERE member_id = 2 AND exercise_key = 'reverse lunge' ORDER BY day`)).rows;
  ok(await call("PUT", "/workout-sessions/104/weights", { exerciseId: "1040", memberId: "2", lbs: 22.5 }), 200, "AJ fixes Emily's shared weight on the moved workout");
  assert.deepEqual(await lunges(), [{ day: d1, half: 45 }, { day: d2, half: 60 }], "fixed on its own day; her solo one untouched");
  ok(await call("PUT", "/workout-sessions/104/weights", { exerciseId: "1040", memberId: "2", lbs: 25 }, "emily"), 200, "Emily fixes her own");
  assert.deepEqual(await lunges(), [{ day: d1, half: 50 }, { day: d2, half: 60 }], "the owner's fix uses the logged day too");
  ok(await call("PUT", "/workout-sessions/104/weights", { exerciseId: "1040", memberId: "2", lbs: null }), 200, "AJ clears it");
  assert.deepEqual(await lunges(), [{ day: d2, half: 60 }], "cleared on its day; the solo one stays");
  ok(await call("PUT", "/workout-sessions/104/weights", { exerciseId: "1040", memberId: "2", lbs: 30 }), 404, "nothing left of hers to fix: adding is only for yourself");
  ok(await call("PUT", "/workout-sessions/104/weights", { exerciseId: "1040", memberId: "1", lbs: 30 }), 200, "AJ adds his own");
  assert.equal((await admin.query(`SELECT day::text AS day FROM workout_weights WHERE member_id = 1 AND exercise_key = 'reverse lunge'`)).rows[0].day, d2, "a new one goes on the workout's day");
  assert.equal(ok(await call("GET", "/workout-sessions/104/weights"), 200, "AJ's view").me, "1", "who is asking");

  // The app adds a weight by the gym screen's rule (takesWeight); one already logged stays fixable and removable.
  assert.deepEqual([...ok(await call("GET", "/workout-sessions/100/weights"), 200, "AJ's view").takes].sort(), ["1004"], "not the plank (time only) or the bodyweight push-up");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1001", memberId: "1", lbs: 20 }), 404, "no weight added to a time-only plank");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1002", memberId: "1", lbs: 20 }), 404, "nor to a bodyweight push-up");
  await admin.query(`INSERT INTO workout_weights (id, household_id, member_id, exercise_key, exercise, half_lbs, day, workout_id, workout_exercise_id) VALUES
      (9030, 1, 1, 'plank', 'Plank', 20, '${today}', 100, 1001);
    INSERT INTO workout_weight_sharers (weight_id, member_id) VALUES (9030, 1)`);
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1001", memberId: "1", lbs: 15 }), 200, "a weight logged there before is fixable");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1001", memberId: "1", lbs: null }), 200, "and removable");
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM workout_weights WHERE exercise_key = 'plank'`)).rows[0].n, 0, "gone");

  // Someone leaving a shared workout: that workout answers 404, but the weights shared then stay in their list.
  await admin.query(`DELETE FROM workout_participants WHERE workout_id = 100 AND member_id = 2`);
  ok(await call("GET", "/workout-sessions/100/weights", undefined, "emily"), 404, "Emily left the workout");
  ok(await call("PUT", "/workout-sessions/100/weights", { exerciseId: "1004", memberId: "2", lbs: 30 }, "emily"), 404, "nor changes it there");
  const emilyList = ok(await call("GET", "/workout-weights", undefined, "emily"), 200, "Emily's list").people as any[];
  assert.ok(emilyList.find(person => person.memberId === "1")?.exercises.find((entry: any) => entry.key === "goblet squat")?.recent.some((entry: any) => entry.workoutId === "100"), "AJ's weights shared then are still in her list");

  // A member merge keeps who took part: the duplicate AJ's weight shared with Emily is AJ's, still shared.
  await admin.query(`INSERT INTO workout_weights (id, household_id, member_id, exercise_key, exercise, half_lbs, day)
    VALUES (9010, 1, 5, 'curl', 'Curl', 40, '${yesterday}'), (9011, 1, 2, 'curl', 'Curl', 20, '${yesterday}');
    INSERT INTO workout_weight_sharers (weight_id, member_id) VALUES (9010, 5), (9010, 2), (9011, 2), (9011, 5), (9011, 1)`);
  const { mergeMembers } = await import("../src/lib/memberMerge");
  await mergeMembers(1, 1, 5);
  assert.deepEqual((await admin.query(`SELECT member_id FROM workout_weights WHERE id = 9010`)).rows[0], { member_id: 1 }, "the weight moved");
  assert.deepEqual((await admin.query(`SELECT array_agg(member_id ORDER BY member_id) AS who FROM workout_weight_sharers WHERE weight_id = 9010`)).rows[0].who, [1, 2], "its sharers moved");
  assert.deepEqual((await admin.query(`SELECT array_agg(member_id ORDER BY member_id) AS who FROM workout_weight_sharers WHERE weight_id = 9011`)).rows[0].who, [1, 2], "counted once");
  assert.ok((ok(await call("GET", "/workout-weights", undefined, "emily"), 200, "Emily's list").people as any[]).find(person => person.memberId === "1")?.exercises.some((entry: any) => entry.key === "curl"), "Emily still sees the merged AJ's shared curl");

  // Bounded: the latest 30 days per person and words.
  await admin.query(`INSERT INTO workout_weights (household_id, member_id, exercise_key, exercise, half_lbs, day)
    SELECT 1, 1, 'goblet squat', 'Goblet squat', n, ($1::date - n) FROM generate_series(2, 40) n`, [today]);
  resetWeightLimits();
  ok(await weigh(100, 1004, { memberId: "1", lbs: 52.5 }), 200, "a save trims");
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM workout_weights WHERE member_id = 1 AND exercise_key = 'goblet squat'`)).rows[0].n, WEIGHTS_KEPT);

  // Deleting the workout keeps the history (its link falls away); deleting the person takes theirs.
  await admin.query(`DELETE FROM workouts WHERE id = 100`);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM workout_weights WHERE workout_id IS NULL AND member_id = 2 AND day = $1`, [today])).rows[0].n, 1, "kept without the workout");
  console.log("workout weights integration tests passed");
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

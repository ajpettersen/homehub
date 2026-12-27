// Personal bests for the kids' gym exercises end to end, through the real app
// (AJ, 2026-12-24: "Build personal bests"; migration 0155). A parent switches
// "Keep score" on for an exercise in Kids → Routines; the gym screen shows the
// best and saves scores; Undo and the app's delete put the right best back.
// Covers: before 0155 reads work and a workout that keeps score answers 503;
// only parents switch it on, and only on gym exercises; the gym screen's own
// routes, working while locked; whole numbers and times checked; the household
// is the screen's; only an exercise that keeps score, in today's workout of
// this household's kid; highest and fastest bests (a tie isn't one); no stars,
// ever; Undo only from the same screen within 15 s, once; editing the workout
// keeps the bests (kept by the exercise's words); a kid's exercise keeps its
// best plus the latest 20; the limit per minute; the app's list and delete
// (parents only); the kitchen's summary, routines and Homie never see a score.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// No session, screen or pairing row is written anywhere else.
// Run: pnpm --filter @workspace/api-server run test:kiosk-gym-bests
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
const schema = `kiosk_gym_bests_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = (name: string) => readFile(path.resolve(process.cwd(), `../../lib/db/migrations/${name}`), "utf8");
const [m0144, m0148, m0151, m0154, m0155] = await Promise.all(["0144_kid_routine_starts.sql", "0148_gym_screen_settings.sql", "0151_gym_kid_workouts.sql", "0154_gym_kid_workouts_api.sql", "0155_kid_exercise_bests.sql"].map(migration));

const PAIRING_KEY = `gym-bests-test-key-${crypto.randomBytes(8).toString("hex")}`;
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
  const skip = `tablename NOT LIKE 'kiosk_gym%' AND tablename NOT IN ('kid_routine_sets', 'kid_exercise_scores', 'kid_exercise_score_settings')`;
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND ${skip}`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text NOT LIKE 'kiosk_gym%' AND conrelid::regclass::text NOT IN ('kid_routine_sets', 'kid_exercise_scores', 'kid_exercise_score_settings')
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  await admin.query(`
    ALTER TABLE kid_routines DROP CONSTRAINT IF EXISTS kid_routines_shows_on_check, DROP CONSTRAINT IF EXISTS kid_routines_sets_range;
    ALTER TABLE kid_routines DROP COLUMN IF EXISTS shows_on, DROP COLUMN IF EXISTS sets;
    ALTER TABLE kid_routine_steps DROP CONSTRAINT IF EXISTS kid_routine_steps_keeps_score_check;
    ALTER TABLE kid_routine_steps DROP COLUMN IF EXISTS keeps_score;
  `);
  await admin.query(m0144);
  await admin.query(m0148);
  await admin.query(m0151);
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Gym bests test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials, birth_date) VALUES
      (1, 1, 'Parent', 'parent', 'P', NULL), (2, 1, 'Other parent', 'parent', 'O', NULL),
      (3, 1, 'Holden Pettersen', 'child', 'H', '2013-04-02'), (4, 1, 'Brody', 'child', 'B', '2015-08-09'),
      (5, 1, 'Daphne', 'child', 'D', '2019-11-20'),
      (10, 2, 'Neighbor', 'parent', 'N', NULL), (11, 2, 'Neighbor kid', 'child', 'K', NULL);
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_parent', 1, 'family', true, 1), ('user_kid', 1, 'family', false, 3), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_parent', 'parent@gym-bests-test.example'), ('user_kid', 'kid@gym-bests-test.example'), ('user_neighbor', 'n@gym-bests-test.example');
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
  process.env.LOG_LEVEL = process.env.KIOSK_GYM_BESTS_TEST_LOG ?? "silent";
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  delete process.env.HOMEHUB_AGENT_API_KEY;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { readHouseholdTopic } = await import("../src/lib/voiceHouseholdData");
  const { resetScoreMemory, SCORES_KEPT, SCORES_PER_MINUTE, BESTS_LIST_EXERCISES } = await import("../src/lib/kidExerciseScores");
  const { addMaintenanceDays, dateInMaintenanceTimeZone } = await import("../src/lib/maintenanceDates");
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

  const ALL_BUT_TODAY = EVERY_DAY & ~(1 << new Date(`${today}T12:00:00Z`).getUTCDay());
  type Exercise = { id: string; text: string; icon: string; score?: { kind: string; best: number | null } };
  type Kid = { id: string; kidName: string; exercises: Exercise[] };
  const kidsAt = async (who: Who = gym) => ok(await call("GET", `/kiosk/gym/kids?timezone=${ZONE}`, undefined, who), 200, "the gym screen's kids").workouts as Kid[];
  const steps = [
    { text: "Make 10 free throws", icon: "star", keepScore: "highest" },
    { text: "Sprint to the cone and back", icon: "outside", keepScore: "fastest" },
    { text: "Wall sit", icon: "timer" },
  ];
  const workout = { memberIds: [3], name: "Hoops", days: EVERY_DAY, showsOn: "gym", steps };

  // --- Before 0155: reads work, nothing keeps score, saving one that does answers 503 -------------
  ok(await call("GET", "/routines/bests"), 200, "the list before 0155");
  const plain = ok(await call("POST", "/routines", { ...workout, steps: steps.map(({ keepScore: _, ...step }) => step) }), 201, "a gym workout without scores before 0155");
  ok(await call("POST", "/routines", workout), 503, "one that keeps score before 0155");
  {
    const kids = await kidsAt();
    assert.deepEqual(kids.map(kid => kid.exercises.map(exercise => exercise.score ?? null)), [[null, null, null]], "no scores before 0155");
    const listed = ok(await call("GET", "/routines"), 200, "the app's list before 0155");
    assert.deepEqual(listed[0].steps.map((step: { keepScore: unknown }) => step.keepScore), [null, null, null]);
    assert.deepEqual(ok(await call("GET", "/routines/bests"), 200, "bests before 0155"), { kids: [] });
    ok(await call("POST", `/kiosk/gym/kids/${plain.id}/exercises/${plain.steps[0].id}/score`, { timezone: ZONE, value: 5 }, gym), 404, "a score before 0155");
    const summary = ok(await call("GET", `/kiosk/summary?timezone=${ZONE}`, undefined, home), 200, "the kitchen's summary before 0155");
    assert.ok(summary, "the kitchen still reads routines");
  }
  ok(await call("DELETE", `/routines/${plain.id}`), 204, "tidy up");
  await admin.query(m0155);
  await admin.query(m0155); // safe to run twice

  // --- Kids → Routines → + Gym workout → "Just today": the household's day, parents only ----------
  {
    const quick = { memberIds: [3], name: "Quick", days: EVERY_DAY, showsOn: "gym", steps: [{ text: "Dribble for 2 minutes", icon: "ball" }], timezone: ZONE };
    ok(await call("POST", "/routines", { ...quick, date: today }, "kid"), 403, "a kid's account can't");
    ok(await call("POST", "/routines", { ...quick, date: addMaintenanceDays(today, -1) }), 400, "yesterday is over");
    ok(await call("POST", "/routines", { ...quick, showsOn: "kitchen", startsAt: "06:00", endsAt: "07:00", date: today }), 400, "not for the kitchen");
    ok(await call("POST", "/routines", { ...quick, date: today }), 503, "before 0154: not switched on, nothing made");
    await admin.query(m0154);
    const one = ok(await call("POST", "/routines", { ...quick, date: today }), 201, "just today");
    assert.equal(one.date, today);
    assert.equal(one.days, 1 << new Date(`${today}T12:00:00Z`).getUTCDay(), "today's weekday");
    assert.ok((await kidsAt()).some(kid => kid.id === one.id), "on the gym screen today");
    ok(await call("PUT", `/routines/${one.id}`, { ...quick, date: addMaintenanceDays(today, 1) }), 400, "a change can't move its day");
    const kept = ok(await call("PUT", `/routines/${one.id}`, { ...quick, name: "Quick one", days: one.days }), 200, "a change keeps its day");
    assert.equal(kept.date, today);
    ok(await call("DELETE", `/routines/${one.id}`), 204, "tidy up");
  }

  // --- Kids → Routines: parents switch it on, gym exercises only ----------------------------------
  ok(await call("POST", "/routines", workout, "kid"), 403, "a kid's account can't");
  ok(await call("POST", "/routines", { ...workout, steps: [{ text: "Jump", icon: "jump", keepScore: "most" }] }), 400, "an unknown kind");
  const made = ok(await call("POST", "/routines", { ...workout, memberIds: [3, 4] }), 201, "Hoops for Holden and Brody");
  assert.deepEqual(made.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", "fastest", null]);
  assert.deepEqual(made.copies[0].steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", "fastest", null], "copies keep it");
  const holden = made.id as string;
  let holdenNow = holden;
  const brody = made.copies[0].id as string;
  const kitchen = ok(await call("POST", "/routines", { memberId: 5, name: "Morning", days: EVERY_DAY, startsAt: "06:30", endsAt: "07:30", steps: [{ text: "Brush teeth", icon: "toothbrush", keepScore: "highest" }] }), 201, "a kitchen routine");
  assert.equal(kitchen.steps[0].keepScore, null, "a kitchen step never keeps score");
  const notToday = ok(await call("POST", "/routines", { ...workout, memberIds: [5], name: "Not today", days: ALL_BUT_TODAY }), 201, "a workout not on today");
  const neighbors = ok(await call("POST", "/routines", { ...workout, memberIds: [11] }, "neighbor"), 201, "another household's");
  const copied = ok(await call("POST", `/routines/${holden}/copy`, { memberIds: [5] }), 201, "Copy to Daphne");
  assert.deepEqual(copied.made[0].steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", "fastest", null], "Copy to keeps it");
  const daphne = copied.made[0].id as string;

  // --- The gym screen shows the best; the kitchen never sees a score -------------------------------
  const exerciseOf = async (routine: string, text: string) => (await kidsAt()).find(kid => kid.id === routine)!.exercises.find(exercise => exercise.text === text)!;
  {
    const kids = await kidsAt();
    const mine = kids.find(kid => kid.id === holden)!;
    assert.deepEqual(mine.exercises.map(exercise => exercise.score ?? null), [{ kind: "highest", best: null }, { kind: "fastest", best: null }, null]);
  }
  const score = (routine: string, step: string, value: unknown, who: Who = gym, timezone: unknown = ZONE) =>
    call("POST", `/kiosk/gym/kids/${routine}/exercises/${step}/score`, { timezone, value }, who);
  const [throws, sprint, wallSit] = made.steps.map((step: { id: string }) => step.id) as string[];
  resetScoreMemory();

  // Each screen its own routes; checked input.
  ok(await score(holden, throws, 5, home), 403, "the kitchen saving a score");
  ok(await score(holden, throws, 5, "none"), 401, "no screen");
  ok(await score(holden, throws, 5, "parent"), 401, "a sign-in isn't a screen");
  for (const value of [-1, 10_000, 1.5, "5", null, Number.MAX_SAFE_INTEGER]) {
    const answer = await score(holden, throws, value);
    assert.ok(answer.status === 400, `value ${JSON.stringify(value)}: ${answer.status}`);
  }
  for (const value of [0, 3_600]) ok(await score(holden, sprint, value), 400, `a time of ${value} s`);
  ok(await score(holden, throws, 5, gym, "Not/AZone"), 400, "a bad timezone");
  ok(await score("abc", throws, 5), 400, "a bad id");
  ok(await score(holden, wallSit, 5), 404, "an exercise that doesn't keep score");
  ok(await score(brody, throws, 5), 404, "another workout's exercise");
  ok(await score(neighbors.id, neighbors.steps[0].id, 5), 404, "another household's");
  ok(await score(notToday.id, notToday.steps[0].id, 5), 404, "a workout not on today");
  ok(await score(kitchen.id, kitchen.steps[0].id, 5), 404, "a kitchen routine");

  // Highest: a first score is the best; lower saves but isn't; a tie isn't; higher is.
  const pointsBefore = (await admin.query(`SELECT count(*)::int AS n FROM point_transactions`)).rows[0].n;
  const first = ok(await score(holden, throws, 6), 200, "Holden's first");
  assert.deepEqual({ ...first, scoreId: typeof first.scoreId }, { ok: true, scoreId: "string", kind: "highest", value: 6, previousBest: null, best: 6, newBest: true });
  const lower = ok(await score(holden, throws, 4), 200, "lower");
  assert.deepEqual([lower.newBest, lower.best, lower.previousBest], [false, 6, 6]);
  assert.equal(ok(await score(holden, throws, 6), 200, "a tie").newBest, false, "a tie isn't a new best");
  const higher = ok(await score(holden, throws, 8), 200, "higher");
  assert.deepEqual([higher.newBest, higher.best, higher.previousBest], [true, 8, 6]);
  assert.deepEqual((await exerciseOf(holden, "Make 10 free throws")).score, { kind: "highest", best: 8 });
  // Fastest: lower is better.
  ok(await score(holden, sprint, 40), 200, "a sprint");
  const faster = ok(await score(holden, sprint, 38), 200, "faster");
  assert.deepEqual([faster.newBest, faster.best], [true, 38]);
  assert.equal(ok(await score(holden, sprint, 45), 200, "slower").newBest, false);
  assert.deepEqual((await exerciseOf(holden, "Sprint to the cone and back")).score, { kind: "fastest", best: 38 });
  // Longest: more is better (a plank as long as you can), a time like fastest.
  {
    const plank = ok(await call("POST", "/routines", { memberIds: [3], name: "Plank", days: EVERY_DAY, showsOn: "gym", steps: [{ text: "Plank as long as you can", icon: "timer", keepScore: "longest" }] }), 201, "a longest-time exercise");
    const step = plank.steps[0].id;
    resetScoreMemory();
    for (const value of [0, 3_600, 1.5]) ok(await score(plank.id, step, value), 400, `a longest time of ${value}`);
    assert.equal(ok(await score(plank.id, step, 50), 200, "first").newBest, true);
    const longer = ok(await score(plank.id, step, 65), 200, "longer");
    assert.deepEqual([longer.kind, longer.newBest, longer.best], ["longest", true, 65]);
    assert.equal(ok(await score(plank.id, step, 40), 200, "shorter").newBest, false);
    assert.equal(ok(await score(plank.id, step, 65), 200, "a tie").newBest, false);
    assert.deepEqual((await exerciseOf(plank.id, "Plank as long as you can")).score, { kind: "longest", best: 65 });
    ok(await call("DELETE", `/routines/${plank.id}`), 204, "tidy up");
  }
  // Brody's are his own.
  assert.deepEqual((await exerciseOf(brody, "Make 10 free throws")).score, { kind: "highest", best: null }, "Brody has none");
  ok(await score(brody, made.copies[0].steps[0].id, 3), 200, "Brody's");
  assert.deepEqual((await exerciseOf(holden, "Make 10 free throws")).score?.best, 8, "Holden's still 8");
  // No stars, ever; no Activity item.
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM point_transactions`)).rows[0].n, pointsBefore, "scores pay nothing");
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM household_activity WHERE kind LIKE '%score%' OR kind LIKE '%best%'`)).rows[0].n, 0);

  // --- Undo: this screen, within 15 s, once ----------------------------------------------------------
  {
    const otherGymCookie = await pair();
    const otherId = decodeURIComponent(otherGymCookie).split(".")[1];
    ok(await call("PATCH", `/household/kiosk-screens/${otherId}`, { role: "workout", memberIds: [1, 2] }), 200, "a second gym screen");
    const big = ok(await score(holden, throws, 12), 200, "a typo: 12");
    assert.equal(big.newBest, true);
    ok(await call("POST", `/kiosk/gym/kids/scores/${big.scoreId}/undo`, {}, { screen: otherGymCookie }), 409, "another screen can't undo it");
    ok(await call("POST", `/kiosk/gym/kids/scores/${big.scoreId}/undo`, {}, home), 403, "nor the kitchen");
    const undone = ok(await call("POST", `/kiosk/gym/kids/scores/${big.scoreId}/undo`, {}, gym), 200, "Undo");
    assert.deepEqual(undone, { ok: true, kind: "highest", best: 8 }, "the best is worked out again");
    ok(await call("POST", `/kiosk/gym/kids/scores/${big.scoreId}/undo`, {}, gym), 409, "only once");
    ok(await call("POST", `/kiosk/gym/kids/scores/${first.scoreId}/undo`, {}, gym), 409, "an older one can't be undone here");
    ok(await call("POST", `/kiosk/gym/kids/scores/x/undo`, {}, gym), 400, "a bad id");
  }

  // --- Editing the workout keeps the bests (kept by the exercise's words) -----------------------------
  {
    const edited = ok(await call("PUT", `/routines/${holden}`, {
      ...workout, memberIds: [3], name: "Hoops!",
      steps: [{ text: "Jumping jacks", icon: "jump" }, { text: "  make 10 FREE-throws! ", icon: "star", keepScore: "highest" }, steps[1]],
    }), 200, "steps rewritten");
    assert.notEqual(edited.steps[1].id, throws, "new step rows");
    assert.deepEqual((await exerciseOf(holden, "make 10 FREE-throws!")).score, { kind: "highest", best: 8 }, "the best follows the words");
    // Switched off and on in place: still there.
    const off = ok(await call("PUT", `/routines/${holden}`, { ...workout, memberIds: [3], name: "Hoops!", steps: [edited.steps[0], { ...edited.steps[1], keepScore: null }, edited.steps[2]] }), 200, "off");
    assert.equal(off.steps[1].id, edited.steps[1].id, "same rows");
    assert.equal((await exerciseOf(holden, "make 10 FREE-throws!")).score, undefined, "no chip while off");
    ok(await call("PUT", `/routines/${holden}`, { ...workout, memberIds: [3], name: "Hoops!", steps: [edited.steps[0], { ...edited.steps[1], keepScore: "highest" }, edited.steps[2]] }), 200, "on again");
    assert.deepEqual((await exerciseOf(holden, "make 10 FREE-throws!")).score?.best, 8, "and the best is back");
    // Moved to the kitchen: nothing keeps score there.
    const moved = ok(await call("PUT", `/routines/${daphne}`, { memberIds: [5], name: "Hoops", days: EVERY_DAY, showsOn: "kitchen", startsAt: "15:00", endsAt: "16:00", steps }), 200, "moved to the kitchen");
    assert.deepEqual(moved.steps.map((step: { keepScore: unknown }) => step.keepScore), [null, null, null]);
  }
  // --- A replace that doesn't mention Keep score keeps it (Harper replaces the kids' workouts daily) -----------
  {
    const unsaid = [{ text: "Make 10 free throws", icon: "star" }, { text: "Sprint to the cone and back", icon: "outside" }, { text: "Burpees", icon: "jump" }];
    const replaced = ok(await call("PUT", `/routines/${holden}`, { ...workout, memberIds: [3], name: "Hoops!", steps: unsaid }), 200, "replaced without keepScore");
    assert.deepEqual(replaced.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", "fastest", null], "same words keep their setting; new ones are off");
    // Deleted and made again: the kid's scores remember what those words kept.
    ok(await call("DELETE", `/routines/${holden}`), 204, "Holden's workout deleted");
    const again = ok(await call("POST", "/routines", { ...workout, memberIds: [3], name: "Hoops!", steps: unsaid }), 201, "made again without keepScore");
    assert.deepEqual(again.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", "fastest", null], "from the kid's scores");
    // Said explicitly: off is off.
    const said = ok(await call("PUT", `/routines/${again.id}`, { ...workout, memberIds: [3], name: "Hoops!", steps: unsaid.map((step, i) => ({ ...step, keepScore: i === 0 ? "highest" : null })) }), 200, "said");
    assert.deepEqual(said.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", null, null]);
    assert.deepEqual((await exerciseOf(again.id, "Make 10 free throws")).score?.best, 8, "the best survived the full replace");
    // A parent's Off sticks: a replace that leaves it out, and a new day's workout with the same words, stay off,
    // even though the kid has scores for those words.
    const offAgain = ok(await call("PUT", `/routines/${again.id}`, { ...workout, memberIds: [3], name: "Hoops!", steps: unsaid }), 200, "replaced after Off");
    assert.deepEqual(offAgain.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", null, null], "Off stays off on a replace");
    const tomorrow = ok(await call("POST", "/routines", { ...workout, memberIds: [3], name: "Sprints", days: ALL_BUT_TODAY, steps: [{ text: "Sprint to the cone and back", icon: "outside" }] }), 201, "another day's workout, same words");
    assert.equal(tomorrow.steps[0].keepScore, null, "a new day's workout keeps the parent's Off");
    ok(await call("DELETE", `/routines/${tomorrow.id}`), 204, "tidy up");
    // A refused save (a routine that isn't there) remembers nothing: the sprint is still Off afterwards.
    ok(await call("PUT", "/routines/999999", { ...workout, memberIds: [3], name: "Hoops!", steps: unsaid.map(step => ({ ...step, keepScore: "fastest" })) }), 404, "a missing routine");
    const stillOff = ok(await call("PUT", `/routines/${again.id}`, { ...workout, memberIds: [3], name: "Hoops!", steps: unsaid }), 200, "replaced after a refused save");
    assert.deepEqual(stillOff.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", null, null], "a refused save changed nothing");
    // Brody never chose: his are his own (the settings are per kid).
    const brodyAgain = ok(await call("PUT", `/routines/${brody}`, { ...workout, memberIds: [4], steps: unsaid }), 200, "Brody's replaced without keepScore");
    assert.deepEqual(brodyAgain.steps.map((step: { keepScore: unknown }) => step.keepScore), ["highest", "fastest", null], "Brody's own choices");
    holdenNow = again.id;
  }
  const throwsNow = (await exerciseOf(holdenNow, "Make 10 free throws")).id;

  // --- Bounded: the best plus the latest 20; the limit per minute ------------------------------------
  resetScoreMemory();
  for (let i = 0; i < SCORES_PER_MINUTE; i++) ok(await score(holdenNow, throwsNow, 1), 200, `a low score ${i}`);
  ok(await score(holdenNow, throwsNow, 1), 429, "the limit per minute");
  resetScoreMemory();
  for (let i = 0; i < 5; i++) ok(await score(holdenNow, throwsNow, 2), 200, `more ${i}`);
  {
    const rows = await admin.query(`SELECT value FROM kid_exercise_scores WHERE member_id = 3 AND kind = 'highest' ORDER BY created_at DESC, id DESC`);
    assert.equal(rows.rows.length, SCORES_KEPT + 1, "the latest 20 plus the best");
    assert.ok(rows.rows.some((row: { value: number }) => row.value === 8), "the best is kept");
    assert.deepEqual((await exerciseOf(holdenNow, "Make 10 free throws")).score?.best, 8);
  }

  // --- The app's list and delete: parents only ---------------------------------------------------------
  {
    ok(await call("GET", "/routines/bests", undefined, "kid"), 403, "a kid's account can't read the list");
    ok(await call("GET", "/routines/bests", undefined, "none"), 401, "nobody signed in");
    const list = ok(await call("GET", "/routines/bests"), 200, "the list").kids as Array<{ memberId: string; name: string; exercises: Array<{ exercise: string; kind: string; best: number; scores: Array<{ id: string; value: number; best: boolean }> }> }>;
    assert.deepEqual(list.map(kid => kid.name), ["Holden", "Brody"], "oldest first, first names");
    const holdenThrows = list[0].exercises.find(entry => entry.kind === "highest")!;
    assert.equal(holdenThrows.best, 8);
    assert.equal(holdenThrows.scores.length, SCORES_KEPT + 1);
    assert.equal(holdenThrows.scores.filter(entry => entry.best).length, 1);
    const bestRow = holdenThrows.scores.find(entry => entry.best)!;
    ok(await call("DELETE", `/routines/bests/scores/${bestRow.id}`, undefined, "kid"), 403, "a kid's account can't delete");
    ok(await call("DELETE", `/routines/bests/scores/${bestRow.id}`, undefined, "neighbor"), 404, "another household's");
    const deleted = ok(await call("DELETE", `/routines/bests/scores/${bestRow.id}`), 200, "delete the 8");
    assert.equal(deleted.best, 2, "the best is worked out again");
    assert.deepEqual((await exerciseOf(holdenNow, "Make 10 free throws")).score?.best, 2);
    ok(await call("DELETE", `/routines/bests/scores/${bestRow.id}`), 404, "gone");
    assert.deepEqual(ok(await call("GET", "/routines/bests", undefined, "neighbor"), 200, "the neighbor's list").kids, [], "nothing of ours");
    // Rewording can't make the list endless: each kid's newest BESTS_LIST_EXERCISES exercises.
    await admin.query(`INSERT INTO kid_exercise_scores (household_id, member_id, exercise_key, kind, value, exercise, day, created_at)
      SELECT 1, 5, 'jump ' || n, 'highest', n, 'Jump ' || n, CURRENT_DATE, now() - (n || ' minutes')::interval FROM generate_series(1, 45) n`);
    const capped = (ok(await call("GET", "/routines/bests"), 200, "the capped list").kids as Array<{ name: string; exercises: Array<{ exercise: string }> }>).find(kid => kid.name === "Daphne")!;
    assert.equal(capped.exercises.length, BESTS_LIST_EXERCISES, "capped");
    assert.ok(capped.exercises.some(entry => entry.exercise === "Jump 1") && !capped.exercises.some(entry => entry.exercise === "Jump 45"), "newest first");
  }

  // --- The kitchen and Homie never see a score -----------------------------------------------------------
  {
    const summary = await call("GET", `/kiosk/summary?timezone=${ZONE}`, undefined, home);
    ok(summary, 200, "the kitchen's summary");
    const routines = await call("GET", `/kiosk/routines?timezone=${ZONE}`, undefined, home);
    ok(routines, 200, "the kitchen's routines");
    for (const text of [summary.text, routines.text]) {
      for (const words of ["keepScore", "keeps_score", "\"score\"", "\"best\""]) assert.ok(!text.includes(words), `the kitchen never says ${words}: ${text.slice(Math.max(0, text.indexOf(words) - 80), text.indexOf(words) + 40)}`);
    }
    const said = await readHouseholdTopic({ householdId: 1, householdName: "Gym bests test", propertyIds: [], screen: null, role: "home" }, "routines", null, today, ZONE);
    for (const words of ["best", "score"]) assert.ok(!said.toLowerCase().includes(words), `Homie never reads "${words}"`);
  }
  // Locked the whole time: the parents' workouts stayed behind the PIN.
  ok(await call("GET", `/kiosk/workout/today?timezone=${ZONE}`, undefined, gym), 423, "the parents' workouts are still locked");
  // Deleting a kid takes their scores (the foreign key cascades).
  await admin.query(`DELETE FROM kid_routines WHERE member_id = 4; DELETE FROM family_members WHERE id = 4`);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM kid_exercise_scores WHERE member_id = 4`)).rows[0].n, 0);

  console.log("kiosk gym bests integration tests passed");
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

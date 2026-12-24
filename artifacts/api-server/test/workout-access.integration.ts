// Workouts are the parents' own (security review, 2026-12-23). Every route in
// routes/workouts.ts and routes/workoutHealth.ts, through the real app
// (app.ts: cookie sign-in, Harper's key, requireApprovedHousehold, the
// routers), as each kind of account: a parent who is an admin, a parent who
// isn't, a cleaner, a kid's family login, an adult not linked to a family
// member, an admin not linked to one, a parent in another household, and
// Harper's key (the owner). Parents and the key keep the whole household's
// workouts, both parents' and Together ones; everyone else gets 403 with
// nothing of a workout in the answer, and nothing they send changes anything.
// GET /workout-status stays open: "no" for everyone but a parent who takes
// part. A route added to workouts.ts fails this test until it starts with
// workoutParentsOnly and is called below by both parents and every other
// kind of account. Also: a failure logs only the error's name and code (the
// app's log output is captured, never printed), preferences take whole
// numbers only, and a parent who takes part in a workout can't be made a
// child or pet (routes/family.ts).
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), with migration 0112
// applied to it, dropped at the end (the test:agent-api pattern). Sign-ins are
// ordinary session rows in that schema. No AI model is called: the AI routes
// get bodies they refuse before any model call.
// Run: pnpm --filter @workspace/api-server run test:workout-access
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import type PgModule from "pg";

// pg is lib/db's dependency, not this package's: load it from there, at run
// time, so the app's own pool (made when @workspace/db loads) isn't made yet.
const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `workout_access_test_${crypto.randomUUID().replaceAll("-", "")}`;
const KEY = crypto.randomBytes(32).toString("hex");
const OWNER_EMAIL = "owner@workout-access.example";
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0112_agent_api.sql"), "utf8");

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;
// Everything the app logs (production's JSON lines), kept here, never printed
// unless WORKOUT_ACCESS_TEST_LOG is set and the test fails.
const appLogs: string[] = [];

// Every seeded title, note, exercise, preference and coach line says "secret":
// no answer to anyone but a parent may contain the word.
const SECRET = /secret/i;
const ACCOUNTS = {
  owner: { clerkId: "user_owner", role: "family", isAdmin: true, member: 1 },
  emily: { clerkId: "user_emily", role: "family", isAdmin: false, member: 2 },
  cleaner: { clerkId: "user_cleaner", role: "cleaner", isAdmin: false, member: null },
  kid: { clerkId: "user_kid", role: "family", isAdmin: false, member: 3 },
  unlinked: { clerkId: "user_unlinked", role: "family", isAdmin: false, member: null },
  unlinkedAdmin: { clerkId: "user_unlinked_admin", role: "family", isAdmin: true, member: null },
  neighbor: { clerkId: "user_neighbor", role: "family", isAdmin: true, member: 10 },
} as const;
type Who = keyof typeof ACCOUNTS | "key";
const NOT_PARENTS = ["cleaner", "kid", "unlinked", "unlinkedAdmin"] as const;
const PARENTS = ["owner", "emily"] as const;

try {
  // --- A copy of the schema -----------------------------------------------------
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  await admin.query(migration);

  // --- Two households. Ours: AJ (owner, admin) and Emily (not an admin), both
  // parents, and a kid; logins for each plus a cleaner, an adult with no family
  // record and an admin with none. Next door: one parent.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Workout access test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'AJ', 'parent', 'AJ'), (2, 1, 'Emily', 'parent', 'E'), (3, 1, 'Kid', 'child', 'K'),
      (4, 1, 'Grandpa', 'parent', 'G'), (5, 1, 'Aunt', 'parent', 'A'),
      (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Main House'), (2, 2, 'Next door');
  `);
  const tokens = new Map<Who, string>();
  for (const [who, account] of Object.entries(ACCOUNTS)) {
    const householdId = who === "neighbor" ? 2 : 1;
    await admin.query(
      `INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id, allowed_property_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [account.clerkId, householdId, account.role, account.isAdmin, account.member, account.role === "cleaner" ? 1 : null],
    );
    await admin.query(`INSERT INTO user_credentials (clerk_id, email) VALUES ($1, $2)`,
      [account.clerkId, who === "owner" ? OWNER_EMAIL : `${who.toLowerCase()}@workout-access.example`]);
    const token = crypto.randomBytes(32).toString("base64url");
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(token).digest("hex"), account.clerkId],
    );
    tokens.set(who as Who, token);
  }

  // Ids come from the shared sequences (never fixed), so rows the app makes
  // later can't collide with these.
  const one = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows[0].id as number;
  const library = async (name: string, groups: string) =>
    one(`INSERT INTO exercise_library (household_id, name, normalized_name, muscle_groups) VALUES ($1, $2, lower($2), $3::text[]) RETURNING id`,
      [name.startsWith("Neighbor") ? 2 : 1, name, `{${groups}}`]);
  const workout = async (people: number[], fields: Record<string, unknown>) => {
    const columns = ["member_id", ...Object.keys(fields)];
    const values = [people[0], ...Object.values(fields)];
    const workoutId = await one(
      `INSERT INTO workouts (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, values);
    for (const memberId of people) {
      await admin.query(`INSERT INTO workout_participants (workout_id, member_id) VALUES ($1, $2)`, [workoutId, memberId]);
    }
    return workoutId;
  };
  const exercise = async (workoutId: number, libraryId: number, name: string, sortOrder: number) =>
    one(`INSERT INTO workout_exercises (workout_id, sort_order, library_exercise_id, name, muscle_groups, sets, reps, notes)
      VALUES ($1, $2, $3, $4, (SELECT muscle_groups FROM exercise_library WHERE id = $3), 3, 8, 'secret cue') RETURNING id`,
    [workoutId, sortOrder, libraryId, name]);

  const bench = await library("Secret bench press", "chest");
  const plank = await library("Secret plank", "core");
  const run = await library("Secret run", "cardio");
  const unused = await library("Secret unused stretch", "mobility");
  const logged = { session_status: "completed", session_kind: "ad_hoc", completed_at: "2026-12-01T18:00:00Z", duration_minutes: 40 };
  const planned = (date: string) => ({ session_status: "scheduled", session_kind: "weekly_plan", scheduled_date: date, scheduled_timezone: "America/Chicago", workout_date: date });
  // AJ's own logged workout (with an external id), Emily's own, a Together
  // plan, AJ's overdue plan, Emily's plan, AJ's plan already checked off.
  const ajLift = await workout([1], { title: "AJ secret lift", workout_date: "2026-12-01", notes: "AJ secret note", ...logged });
  const ajBench = await exercise(ajLift, bench, "Secret bench press", 0);
  const ajPlank = await exercise(ajLift, plank, "Secret plank", 1);
  const emilyRun = await workout([2], { title: "Emily secret run", workout_date: "2026-12-02", notes: "Emily secret note", ...logged });
  await exercise(emilyRun, run, "Secret run", 0);
  const together = await workout([1, 2], { title: "Together secret plan", ...planned("2027-01-05") });
  const overdue = await workout([1], { title: "AJ secret overdue", ...planned("2026-12-01") });
  const emilyPlan = await workout([2], { title: "Emily secret plan", ...planned("2027-01-06") });
  const ajDonePlan = await workout([1], { title: "AJ secret done plan", ...planned("2027-01-04"), session_status: "completed", completed_at: "2026-12-20T18:00:00Z" });
  const neighborWalk = await workout([10], { title: "Neighbor secret walk", workout_date: "2026-12-03", ...logged });
  await admin.query(`
    INSERT INTO agent_external_ids (household_id, kind, external_id, workout_id) VALUES (1, 'workout', 'harper-w1', ${ajLift});
    INSERT INTO workout_preferences (household_id, goals, limitations, notes, timezone)
      VALUES (1, 'secret goals', 'secret knee', 'secret notes', 'America/Chicago');
    INSERT INTO workout_coach_messages (household_id, role, content, created_at) VALUES
      (1, 'user', 'secret coach question', now() - interval '1 minute'), (1, 'assistant', 'secret coach answer', now());
  `);
  const householdTitles = ["AJ secret lift", "Emily secret run", "Together secret plan", "AJ secret overdue", "Emily secret plan", "AJ secret done plan"];

  // --- The app, on that schema ---------------------------------------------------
  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  // Production mode: no dev-preview sign-in, and plain JSON logs (silenced).
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = "info"; // production's level, so what it would log is checked
  process.env.HOMEHUB_AGENT_API_KEY = KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = OWNER_EMAIL;
  // Catch the logger's output before the app writes anything (children, like
  // each request's req.log, share the root logger's stream).
  const { logger } = await import("../src/lib/logger");
  const streamKey = Object.getOwnPropertySymbols(logger).find(symbol => symbol.description === "pino.stream");
  assert.ok(streamKey, "found the logger's stream");
  (logger as any)[streamKey].write = (line: string) => { appLogs.push(String(line)); return true; };
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { default: workoutsRouter, workoutParentsOnly, WORKOUTS_PARENTS_ONLY } = await import("../src/routes/workouts");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const call = async (who: Who, method: string, url: string, body?: unknown) => {
    const headers: Record<string, string> = who === "key"
      ? { authorization: `Bearer ${KEY}` }
      : { cookie: `homehub_session=${tokens.get(who)}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, text, body: parsed };
  };

  // Every route in workouts.ts, as "METHOD /pattern" (the router's own list).
  const routes = new Map<string, { gated: boolean }>();
  for (const layer of (workoutsRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } }> }).stack) {
    if (!layer.route) continue;
    for (const method of Object.keys(layer.route.methods)) {
      routes.set(`${method.toUpperCase()} ${layer.route.path}`, { gated: layer.route.stack[0]?.handle === workoutParentsOnly });
    }
  }
  assert.ok(routes.size >= 34, `workouts.ts routes found (${routes.size})`);
  // The one route without the gate: it answers only about the caller.
  const OPEN = "GET /workout-status";
  for (const [route, { gated }] of routes) {
    assert.equal(gated, route !== OPEN, `${route} ${route === OPEN ? "stays open" : "starts with workoutParentsOnly"}`);
  }
  const HEALTH_ROUTES = ["GET /workout-health", "GET /workout-reminder", "PUT /workout-reminder"];

  // --- Requests anyone but a parent might make: real ids, bodies a parent's
  // request would carry (AI ones are refused before a model is called).
  const tableNames = ["workouts", "workout_participants", "workout_exercises", "exercise_library", "workout_preferences",
    "workout_coach_messages", "workout_moves", "workout_reminder_settings", "agent_external_ids"];
  const snapshot = async () => {
    const parts: string[] = [];
    for (const table of tableNames) {
      const { rows } = await admin.query(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "${schema}"."${table}" t`);
      parts.push(`${table}:${rows[0].h}`);
    }
    return parts.join(" ");
  };
  const planBody = (weekStart: string, date: string, title: string, people: string[]) => ({
    weekStart, timezone: "America/Chicago",
    items: [{ workoutDate: date, participantIds: people, workout: {
      title, durationMinutes: 30, notes: null, rationale: "Strength",
      exercises: [{ name: "Goblet squat", muscleGroups: ["quadriceps"], sets: 3, reps: 8, weightLbs: null, durationSeconds: null, notes: null }],
    } }],
  });
  const preferencesBody = (goals: string) => ({
    daysOfWeek: [1, 3, 5], goals, sessionDurationMinutes: 30, equipment: "", limitations: "", notes: "", timezone: "America/Chicago",
  });
  const attempts: Array<[route: string, url: string, body?: unknown]> = [
    ["GET /workouts", "/workouts"],
    ["GET /workouts", "/workouts?externalId=harper-w1"],
    ["GET /workouts", "/workouts?memberId=1"],
    ["POST /workouts", "/workouts", { participantIds: ["1"], title: "Sneaky log", workoutDate: "2026-12-15" }],
    ["GET /workouts/:id", `/workouts/${ajLift}`],
    ["PUT /workouts/:id", `/workouts/${ajLift}`, {}],
    ["PUT /workouts/:id", `/workouts/${ajLift}`, { title: "Renamed by someone else" }],
    ["DELETE /workouts/:id", `/workouts/${emilyRun}`],
    ["GET /workout-sessions", "/workout-sessions?weekStart=2027-01-04"],
    ["GET /workout-sessions/overdue", "/workout-sessions/overdue"],
    ["POST /workout-sessions", "/workout-sessions", { participantIds: ["1"], title: "Sneaky plan", scheduledDate: "2027-01-07", scheduledTimezone: "America/Chicago" }],
    ["POST /workout-sessions/:id/complete", `/workout-sessions/${together}/complete`, {}],
    ["POST /workout-sessions/:id/status", `/workout-sessions/${together}/status`, { status: "skipped" }],
    ["POST /workout-sessions/:id/reschedule", `/workout-sessions/${together}/reschedule`, { scheduledDate: "2027-01-08", scheduledTimezone: "America/Chicago" }],
    ["POST /workout-reminders/:id/answer", `/workout-reminders/${together}/answer`, { answer: "done" }],
    ["POST /workout-sessions/:id/reopen", `/workout-sessions/${ajDonePlan}/reopen`],
    ["POST /workouts/:id/exercises", `/workouts/${ajLift}/exercises`, { name: "Sneaky curl", muscleGroups: ["arms"] }],
    ["PUT /workouts/:id/exercises/order", `/workouts/${ajLift}/exercises/order`, { exerciseIds: [String(ajPlank), String(ajBench)] }],
    ["DELETE /workout-exercises/:id", `/workout-exercises/${ajBench}`],
    ["PUT /workout-exercises/:id", `/workout-exercises/${ajBench}`, { reps: 99 }],
    ["GET /workout-sessions/by-external-id/:externalId", "/workout-sessions/by-external-id/harper-w1"],
    ["PUT /workout-sessions/by-external-id/:externalId", "/workout-sessions/by-external-id/someone-else", { participantIds: ["1"], title: "Sneaky upsert", workoutDate: "2026-12-16" }],
    ["GET /exercise-library", "/exercise-library"],
    ["GET /exercise-library/:id/history", `/exercise-library/${bench}/history`],
    ["POST /exercise-library", "/exercise-library", { name: "Sneaky move", muscleGroups: ["core"] }],
    ["PUT /exercise-library/:id", `/exercise-library/${unused}`, { name: "Sneaky rename", muscleGroups: ["core"] }],
    ["DELETE /exercise-library/:id", `/exercise-library/${unused}`],
    ["POST /ai/workout-draft", "/ai/workout-draft", {}],
    ["POST /ai/recommend-workout", "/ai/recommend-workout", {}],
    ["GET /workout-preferences", "/workout-preferences"],
    ["PUT /workout-preferences", "/workout-preferences", preferencesBody("Sneaky goals")],
    ["POST /ai/workout-week-plan", "/ai/workout-week-plan", {}],
    ["POST /ai/workout-import", "/ai/workout-import", {}],
    ["POST /workout-week-plan/save", "/workout-week-plan/save", planBody("2027-01-11", "2027-01-12", "Sneaky week", ["1"])],
    ["GET /workout-coach/conversations", "/workout-coach/conversations"],
    ["POST /workout-coach/conversations", "/workout-coach/conversations", {}],
    ["GET /workout-health", "/workout-health"],
    ["GET /workout-reminder", "/workout-reminder"],
    ["PUT /workout-reminder", "/workout-reminder", { enabled: true, remindAt: "07:00" }],
  ];
  // Every gated route is tried (a new route has to be added here).
  const tried = new Set(attempts.map(([route]) => route));
  for (const route of routes.keys()) {
    if (route !== OPEN) assert.ok(tried.has(route), `${route} is tried by someone who isn't a parent`);
  }
  for (const route of tried) assert.ok(routes.has(route) || HEALTH_ROUTES.includes(route), `${route} is a real route`);

  // --- Not a parent: 403, nothing of a workout, nothing changed ------------------
  const before = await snapshot();
  for (const who of NOT_PARENTS) {
    for (const [route, url, body] of attempts) {
      const method = route.split(" ")[0];
      const result = await call(who, method, url, body);
      assert.equal(result.status, 403, `${who}: ${method} ${url} answered ${result.status} ${result.text}`);
      assert.doesNotMatch(result.text, SECRET, `${who}: ${method} ${url} leaked workout content`);
      if (!HEALTH_ROUTES.includes(route)) {
        assert.deepEqual(result.body, { error: WORKOUTS_PARENTS_ONLY }, `${who}: ${method} ${url} refused by the workouts gate`);
      }
    }
    // The nav's yes/no: always "no", never a 403 (which the app reads as "not sure").
    const status = await call(who, "GET", "/workout-status");
    assert.equal(status.status, 200, `${who}: workout-status`);
    assert.deepEqual(status.body, { mine: false }, `${who}: workout-status says no`);
  }
  assert.equal(await snapshot(), before, "nothing anyone but a parent sent changed a workout, exercise, preference or coach line");

  // --- Another household's parent: still only their own -------------------------
  assert.equal((await call("neighbor", "GET", `/workouts/${ajLift}`)).status, 404, "neighbor: another household's workout");
  assert.deepEqual((await call("neighbor", "GET", "/workouts")).body.map((w: any) => w.title), ["Neighbor secret walk"], "neighbor: their own list");
  assert.equal((await call("neighbor", "GET", "/workout-sessions/by-external-id/harper-w1")).status, 404, "neighbor: by external id");
  assert.equal((await call("neighbor", "PUT", `/workouts/${ajLift}`, {})).status, 404, "neighbor: edit");
  void neighborWalk;

  // --- Parents (admin or not) and the key: the whole household, as before ---------
  const used = new Map<string, Set<Who>>();
  const as = async (who: Who, route: string, url: string, body: unknown, status: number) => {
    const method = route.split(" ")[0];
    const result = await call(who, method, url, body);
    assert.equal(result.status, status, `${who}: ${method} ${url} answered ${result.status} ${result.text}`);
    if (!used.has(route)) used.set(route, new Set());
    used.get(route)!.add(who);
    return result.body;
  };
  const titles = (list: any[]) => list.map(w => w.title).sort();

  // Reads: each parent sees both parents' workouts and the Together ones.
  const lists: string[] = [];
  for (const who of [...PARENTS, "key"] as const) {
    const all = await as(who, "GET /workouts", "/workouts", undefined, 200);
    assert.deepEqual(titles(all), [...householdTitles].sort(), `${who}: every workout in the household`);
    lists.push(JSON.stringify(all));
    assert.deepEqual(titles(await as(who, "GET /workouts", "/workouts?externalId=harper-w1", undefined, 200)), ["AJ secret lift"]);
    assert.deepEqual(titles(await as(who, "GET /workouts", "/workouts?memberId=2", undefined, 200)),
      ["Emily secret plan", "Emily secret run", "Together secret plan"], `${who}: Emily's`);
    const lift = await as(who, "GET /workouts/:id", `/workouts/${ajLift}`, undefined, 200);
    assert.equal(lift.notes, "AJ secret note");
    assert.deepEqual(lift.exercises.map((e: any) => e.name), ["Secret bench press", "Secret plank"]);
    assert.equal((await as(who, "GET /workouts/:id", `/workouts/${emilyRun}`, undefined, 200)).title, "Emily secret run");
    assert.deepEqual(titles(await as(who, "GET /workout-sessions", "/workout-sessions?weekStart=2027-01-04", undefined, 200)),
      ["AJ secret done plan", "Emily secret plan", "Together secret plan"], `${who}: the week`);
    assert.deepEqual(titles(await as(who, "GET /workout-sessions/overdue", "/workout-sessions/overdue", undefined, 200)), ["AJ secret overdue"]);
    assert.equal((await as(who, "GET /workout-sessions/by-external-id/:externalId", "/workout-sessions/by-external-id/harper-w1", undefined, 200)).id, String(ajLift));
    assert.deepEqual((await as(who, "GET /exercise-library", "/exercise-library", undefined, 200)).map((e: any) => e.name),
      ["Secret bench press", "Secret plank", "Secret run", "Secret unused stretch"]);
    assert.equal((await as(who, "GET /exercise-library/:id/history", `/exercise-library/${bench}/history`, undefined, 200)).completedAppearanceCount, 1);
    assert.equal((await as(who, "GET /workout-preferences", "/workout-preferences", undefined, 200)).goals, "secret goals");
    assert.deepEqual((await as(who, "GET /workout-coach/conversations", "/workout-coach/conversations", undefined, 200)).messages.map((m: any) => m.content),
      ["secret coach question", "secret coach answer"]);
    assert.deepEqual(await as(who, OPEN, "/workout-status", undefined, 200), { mine: true }, `${who}: takes part`);
    await as(who, "GET /workout-health", "/workout-health", undefined, 200);
    await as(who, "GET /workout-reminder", "/workout-reminder", undefined, 200);
  }
  assert.ok(lists.every(list => list === lists[0]), "the owner, Emily and the key see the same list");
  // Only parents take part in a workout: a kid can't be added to one.
  await as("owner", "POST /workouts", "/workouts", { participantIds: ["3"], title: "Kid's workout", workoutDate: "2026-12-15" }, 400);

  // Writes: each parent changes their own and the other's.
  const ownerLog = await as("owner", "POST /workouts", "/workouts", {
    participantIds: ["1"], title: "Owner log", workoutDate: "2026-12-15",
    exercises: [{ name: "Owner squat", muscleGroups: ["quadriceps"] }, { name: "Owner lunge", muscleGroups: ["glutes"] }],
  }, 201);
  const emilyLog = await as("emily", "POST /workouts", "/workouts", {
    participantIds: ["2"], title: "Emily log", workoutDate: "2026-12-15",
    exercises: [{ name: "Emily row", muscleGroups: ["back"] }, { name: "Emily press", muscleGroups: ["shoulders"] }],
  }, 201);
  const keyLog = await as("key", "POST /workouts", "/workouts", { participantIds: ["1", "2"], title: "Key log", workoutDate: "2026-12-16" }, 201);
  assert.deepEqual(keyLog.participantIds, ["1", "2"]);
  assert.equal((await as("owner", "PUT /workouts/:id", `/workouts/${emilyLog.id}`, { title: "Emily log, renamed by AJ" }, 200)).title, "Emily log, renamed by AJ");
  assert.equal((await as("emily", "PUT /workouts/:id", `/workouts/${ownerLog.id}`, { notes: "From Emily" }, 200)).notes, "From Emily");
  const ownerCurl = await as("owner", "POST /workouts/:id/exercises", `/workouts/${ownerLog.id}/exercises`, { name: "Owner curl", muscleGroups: ["arms"] }, 201);
  const emilyCurl = await as("emily", "POST /workouts/:id/exercises", `/workouts/${emilyLog.id}/exercises`, { name: "Emily curl", muscleGroups: ["arms"] }, 201);
  const exercisesOf = async (workoutId: string) => (await as("owner", "GET /workouts/:id", `/workouts/${workoutId}`, undefined, 200)).exercises as any[];
  const emilyIds = (await exercisesOf(emilyLog.id)).map(e => e.id);
  const ownerIds = (await exercisesOf(ownerLog.id)).map(e => e.id);
  const emilyReordered = await as("owner", "PUT /workouts/:id/exercises/order", `/workouts/${emilyLog.id}/exercises/order`, { exerciseIds: [...emilyIds].reverse() }, 200);
  assert.deepEqual(emilyReordered.exercises.map((e: any) => e.id), [...emilyIds].reverse());
  await as("emily", "PUT /workouts/:id/exercises/order", `/workouts/${ownerLog.id}/exercises/order`, { exerciseIds: [...ownerIds].reverse() }, 200);
  assert.equal((await as("owner", "PUT /workout-exercises/:id", `/workout-exercises/${emilyIds[0]}`, { reps: 10 }, 200)).reps, 10);
  assert.equal((await as("emily", "PUT /workout-exercises/:id", `/workout-exercises/${ownerIds[0]}`, { reps: 12 }, 200)).reps, 12);
  await as("owner", "DELETE /workout-exercises/:id", `/workout-exercises/${emilyCurl.id}`, undefined, 204);
  await as("emily", "DELETE /workout-exercises/:id", `/workout-exercises/${ownerCurl.id}`, undefined, 204);

  const ownerPlan = await as("owner", "POST /workout-sessions", "/workout-sessions",
    { participantIds: ["1"], title: "Owner plan", scheduledDate: "2027-01-07", scheduledTimezone: "America/Chicago" }, 201);
  const sharedPlan = await as("emily", "POST /workout-sessions", "/workout-sessions",
    { participantIds: ["1", "2"], title: "Emily plan together", scheduledDate: "2027-01-08", scheduledTimezone: "America/Chicago" }, 201);
  assert.equal((await as("owner", "POST /workout-sessions/:id/complete", `/workout-sessions/${sharedPlan.id}/complete`, {}, 200)).sessionStatus, "completed");
  assert.equal((await as("emily", "POST /workout-sessions/:id/complete", `/workout-sessions/${ownerPlan.id}/complete`, {}, 200)).sessionStatus, "completed");
  assert.equal((await as("owner", "POST /workout-sessions/:id/reopen", `/workout-sessions/${ownerPlan.id}/reopen`, undefined, 200)).sessionStatus, "scheduled");
  assert.equal((await as("emily", "POST /workout-sessions/:id/reopen", `/workout-sessions/${sharedPlan.id}/reopen`, undefined, 200)).sessionStatus, "scheduled");
  assert.equal((await as("owner", "POST /workout-sessions/:id/status", `/workout-sessions/${sharedPlan.id}/status`, { status: "skipped" }, 200)).sessionStatus, "skipped");
  assert.equal((await as("emily", "POST /workout-sessions/:id/status", `/workout-sessions/${ownerPlan.id}/status`, { status: "cancelled" }, 200)).sessionStatus, "cancelled");
  assert.equal((await as("owner", "POST /workout-sessions/:id/reschedule", `/workout-sessions/${emilyPlan}/reschedule`,
    { scheduledDate: "2027-01-09", scheduledTimezone: "America/Chicago" }, 200)).scheduledDate, "2027-01-09");
  assert.equal((await as("emily", "POST /workout-sessions/:id/reschedule", `/workout-sessions/${together}/reschedule`,
    { scheduledDate: "2027-01-10", scheduledTimezone: "America/Chicago" }, 200)).scheduledDate, "2027-01-10");
  // The reminder's answer stays with the people taking part.
  await as("owner", "POST /workout-reminders/:id/answer", `/workout-reminders/${emilyPlan}/answer`, { answer: "done" }, 404);
  await as("emily", "POST /workout-reminders/:id/answer", `/workout-reminders/${overdue}/answer`, { answer: "done" }, 404);
  assert.equal((await as("owner", "POST /workout-reminders/:id/answer", `/workout-reminders/${together}/answer`, { answer: "done" }, 200)).sessionStatus, "completed");
  assert.equal((await as("emily", "POST /workout-reminders/:id/answer", `/workout-reminders/${emilyPlan}/answer`, { answer: "skipped" }, 200)).sessionStatus, "skipped");

  assert.equal((await as("owner", "PUT /workout-sessions/by-external-id/:externalId", "/workout-sessions/by-external-id/owner-ext",
    { participantIds: ["1"], title: "Owner ext", workoutDate: "2026-12-17" }, 201)).externalId, "owner-ext");
  assert.equal((await as("emily", "PUT /workout-sessions/by-external-id/:externalId", "/workout-sessions/by-external-id/emily-ext",
    { participantIds: ["2"], title: "Emily ext", workoutDate: "2026-12-17" }, 201)).externalId, "emily-ext");
  await as("owner", "DELETE /workouts/:id", `/workouts/${emilyLog.id}`, undefined, 204);
  await as("emily", "DELETE /workouts/:id", `/workouts/${ownerLog.id}`, undefined, 204);

  const ownerMove = await as("owner", "POST /exercise-library", "/exercise-library", { name: "Owner move", muscleGroups: ["core"] }, 201);
  const emilyMove = await as("emily", "POST /exercise-library", "/exercise-library", { name: "Emily move", muscleGroups: ["mobility"] }, 201);
  await as("owner", "PUT /exercise-library/:id", `/exercise-library/${emilyMove.id}`, { name: "Emily move, renamed", muscleGroups: ["mobility"] }, 200);
  await as("emily", "PUT /exercise-library/:id", `/exercise-library/${ownerMove.id}`, { name: "Owner move, renamed", muscleGroups: ["core"] }, 200);
  await as("owner", "DELETE /exercise-library/:id", `/exercise-library/${emilyMove.id}`, undefined, 204);
  await as("emily", "DELETE /exercise-library/:id", `/exercise-library/${ownerMove.id}`, undefined, 204);

  assert.equal((await as("owner", "PUT /workout-preferences", "/workout-preferences", preferencesBody("Owner goals"), 200)).goals, "Owner goals");
  assert.equal((await as("emily", "PUT /workout-preferences", "/workout-preferences", preferencesBody("Emily goals"), 200)).goals, "Emily goals");
  assert.equal((await as("owner", "POST /workout-week-plan/save", "/workout-week-plan/save", planBody("2027-01-11", "2027-01-12", "Owner week", ["1"]), 201)).length, 1);
  assert.equal((await as("emily", "POST /workout-week-plan/save", "/workout-week-plan/save", planBody("2027-01-18", "2027-01-19", "Emily week", ["1", "2"]), 201)).length, 1);
  for (const who of PARENTS) {
    // Past the gate to each route's own checks (an empty body), before any model call.
    for (const route of ["POST /ai/workout-draft", "POST /ai/recommend-workout", "POST /ai/workout-week-plan", "POST /ai/workout-import", "POST /workout-coach/conversations"]) {
      await as(who, route, route.slice(5), {}, 400);
    }
    await as(who, "PUT /workout-reminder", "/workout-reminder", { enabled: true, remindAt: "07:00" }, 200);
  }
  await as("key", "POST /ai/workout-draft", "/ai/workout-draft", {}, 400);

  // Both parents used every route in workouts.ts and workoutHealth.ts.
  for (const route of [...routes.keys(), ...HEALTH_ROUTES]) {
    for (const who of PARENTS) assert.ok(used.get(route)?.has(who), `${who} used ${route}`);
  }

  // --- Failures log the error's name and code, never what was sent --------------
  // What the app logged while fn ran: its JSON lines plus anything printed
  // with console.error, where Express's default handler prints a whole error.
  const logsDuring = async (fn: () => Promise<void>) => {
    const from = appLogs.length;
    const printed: string[] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => {
      printed.push(args.map(arg => (arg instanceof Error ? String(arg.stack) : String(arg))).join(" "));
    };
    try { await fn(); } finally { console.error = consoleError; }
    return [...appLogs.slice(from), ...printed].join("\n");
  };
  const PRIVATE = "pvt-a81c";
  const privatePreferences = {
    ...preferencesBody(`${PRIVATE} goals`),
    equipment: `${PRIVATE} equipment`, limitations: `${PRIVATE} knee`, notes: `${PRIVATE} notes`,
  };
  const goalsBefore = (await as("owner", "GET /workout-preferences", "/workout-preferences", undefined, 200)).goals;
  // Whole numbers only: Postgres refuses 30.5 for an integer column, but only
  // once the query, with every value in it, has gone out.
  let logs = await logsDuring(async () => {
    await as("owner", "PUT /workout-preferences", "/workout-preferences", { ...privatePreferences, sessionDurationMinutes: 30.5 }, 400);
    await as("emily", "PUT /workout-preferences", "/workout-preferences", { ...privatePreferences, daysOfWeek: [1, 1.5] }, 400);
  });
  assert.doesNotMatch(logs, new RegExp(PRIVATE), "a decimal logs nothing private");
  assert.equal((await as("owner", "GET /workout-preferences", "/workout-preferences", undefined, 200)).goals, goalsBefore, "a decimal saves nothing");
  // A save Postgres refuses (a NUL character in the notes): a 500, and a log
  // line with the error's name and code, not the query or its values.
  logs = await logsDuring(async () => {
    const refused = await call("owner", "PUT", "/workout-preferences", { ...privatePreferences, notes: `${PRIVATE} notes \u0000` });
    assert.equal(refused.status, 500, `a refused save answered ${refused.status} ${refused.text}`);
    assert.deepEqual(refused.body, { error: "Internal server error" });
  });
  assert.match(logs, /"code":"\w+".*"msg":"Failed to save workout preferences"/, "the failed save was logged");
  assert.doesNotMatch(logs, new RegExp(PRIVATE), "the failed save logged nothing it tried to save");
  assert.doesNotMatch(logs, /Failed query|params:/, "not the failed query");
  // The two reads catch their own errors too (their tables away for a moment).
  await admin.query(`ALTER TABLE "${schema}".exercise_library RENAME TO exercise_library_away;
    ALTER TABLE "${schema}".workout_preferences RENAME TO workout_preferences_away`);
  try {
    logs = await logsDuring(async () => {
      for (const url of ["/exercise-library", "/workout-preferences"]) {
        const refused = await call("owner", "GET", url);
        assert.equal(refused.status, 500, `${url} without its table answered ${refused.status}`);
        assert.deepEqual(refused.body, { error: "Internal server error" }, `${url} caught its own error`);
      }
    });
  } finally {
    await admin.query(`ALTER TABLE "${schema}".exercise_library_away RENAME TO exercise_library;
      ALTER TABLE "${schema}".workout_preferences_away RENAME TO workout_preferences`);
  }
  assert.match(logs, /"msg":"Failed to list the exercise library"/);
  assert.match(logs, /"msg":"Failed to read workout preferences"/);
  assert.doesNotMatch(logs, /Failed query|params:/, "not the failed queries");

  // --- A parent in a workout stays a parent ---------------------------------------
  // Only parents take part, so one who does (Grandpa, no login) can't be made a
  // child or pet until they're off their workouts; one who doesn't (Aunt) can.
  const grandpaWalk = await as("owner", "POST /workouts", "/workouts", { participantIds: ["4"], title: "Grandpa walk", workoutDate: "2026-12-18" }, 201);
  for (const role of ["child", "pet"]) {
    const refused = await call("owner", "PUT", "/family-members/4", { role });
    assert.equal(refused.status, 409, `a workout's parent made a ${role}: ${refused.status} ${refused.text}`);
    assert.deepEqual(refused.body, { error: "Remove them from their workouts first" });
  }
  const roleOf = async (memberId: number) =>
    (await admin.query(`SELECT role FROM "${schema}".family_members WHERE id = $1`, [memberId])).rows[0].role;
  assert.equal(await roleOf(4), "parent", "still a parent");
  assert.equal((await call("owner", "PUT", "/family-members/5", { role: "child" })).status, 200, "a parent in no workout");
  assert.equal(await roleOf(5), "child");
  await as("owner", "DELETE /workouts/:id", `/workouts/${grandpaWalk.id}`, undefined, 204);
  assert.equal((await call("owner", "PUT", "/family-members/4", { role: "child" })).status, 200, "off the workouts, it's allowed");
  assert.equal(await roleOf(4), "child");

  console.log(`workout access tests passed (${routes.size} workouts routes, ${NOT_PARENTS.length} kinds of non-parent accounts)`);
} catch (err) {
  failed = true;
  console.error(err);
  if (process.env.WORKOUT_ACCESS_TEST_LOG) console.error(appLogs.join(""));
} finally {
  server?.close();
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(err => console.error("Couldn't drop the test schema", err));
  await admin.end();
  process.exit(failed ? 1 : 0);
}

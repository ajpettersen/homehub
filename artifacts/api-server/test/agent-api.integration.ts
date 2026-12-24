// The assistant's API key end to end, through the real app (app.ts: cookie
// sign-in, the key middleware, requireApprovedHousehold, the routers): every
// endpoint /api/agent/docs lists, external ids (unique per household),
// /api/agent/changes paging and deletions, and Activity "via Harper".
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), with migration 0112
// applied to it, dropped at the end. The copy shares that database's id
// sequences, so ids there move on; nothing else in it changes.
// Run: pnpm --filter @workspace/api-server run test:agent-api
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
const schema = `agent_api_test_${crypto.randomUUID().replaceAll("-", "")}`;
const KEY = crypto.randomBytes(32).toString("hex");
const OWNER_EMAIL = "owner@agent-test.example";
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0112_agent_api.sql"), "utf8");
// Kids' gym workouts: 0151 (gym routines; may already be in the copied schema, and safe to rerun) and 0154 (the API).
const m0151 = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0151_gym_kid_workouts.sql"), "utf8");
const m0154 = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0154_gym_kid_workouts_api.sql"), "utf8");

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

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

  // --- A household: AJ (owner, admin), Emily, a kid; Main House and Cabin. A
  // second household to show external ids are per household.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Pettersen test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'AJ', 'parent', 'AJ'), (2, 1, 'Emily', 'parent', 'E'), (3, 1, 'Kid', 'child', 'K'),
      (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Main House'), (2, 1, 'Cabin'), (3, 2, 'Next door');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_owner', 1, 'family', true, 1), ('user_emily', 1, 'family', false, 2),
      ('user_neighbor', 2, 'family', true, 10), ('user_kid', 1, 'family', false, 3);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_owner', '${OWNER_EMAIL}'), ('user_emily', 'emily@agent-test.example'), ('user_neighbor', 'n@agent-test.example'),
      ('user_kid', 'kid@agent-test.example');
  `);
  const cookieToken = crypto.randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, 'user_owner', now() + interval '1 day')`,
    [crypto.createHash("sha256").update(cookieToken).digest("hex")],
  );
  const kidToken = crypto.randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, 'user_kid', now() + interval '1 day')`,
    [crypto.createHash("sha256").update(kidToken).digest("hex")],
  );

  // --- The app, on that schema ---------------------------------------------------
  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  // Production mode: no dev-preview sign-in, and plain JSON logs (silenced).
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.AGENT_TEST_LOG ?? "silent";
  process.env.HOMEHUB_AGENT_API_KEY = KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = OWNER_EMAIL;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { resetAgentLimits } = await import("../src/lib/agentAuth");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  type Auth = "key" | "cookie" | "none" | string;
  const call = async (method: string, url: string, body?: unknown, auth: Auth = "key") => {
    const headers: Record<string, string> = {};
    if (auth === "key") headers.authorization = `Bearer ${KEY}`;
    else if (auth === "cookie") headers.cookie = `homehub_session=${cookieToken}`;
    else if (auth === "kid") headers.cookie = `homehub_session=${kidToken}`;
    else if (auth !== "none") headers.authorization = auth;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, body: parsed };
  };
  const ok = (result: { status: number; body: unknown }, status: number, what: string) => {
    assert.equal(result.status, status, `${what}: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body as any;
  };

  // --- Before 0112: the app works, the new parts say so ---------------------------
  ok(await call("GET", "/workouts"), 200, "workouts before 0112");
  ok(await call("GET", "/maintenance-tasks"), 200, "maintenance before 0112");
  ok(await call("POST", "/workouts", { participantIds: ["1"], title: "Early", workoutDate: "2026-12-01", externalId: "early" }), 503, "external id before 0112");
  ok(await call("GET", `/agent/changes?since=${new Date(Date.now() - 3600_000).toISOString()}`), 503, "changes before 0112");
  const early = ok(await call("POST", "/workouts", { participantIds: ["1"], title: "Early", workoutDate: "2026-12-01" }), 201, "a workout before 0112");
  assert.equal(early.externalId, null);

  // Applying it, twice (safe to rerun).
  await admin.query(migration);
  await admin.query(migration);
  // The database's own clock, so "before" and "after" agree with updated_at.
  const syncStart = new Date((await admin.query(`SELECT clock_timestamp() AS now`)).rows[0].now).toISOString();

  // --- Sign-in --------------------------------------------------------------------
  ok(await call("GET", "/workouts", undefined, "none"), 401, "no sign-in");
  ok(await call("GET", "/workouts", undefined, "Bearer not-the-key"), 401, "wrong key");
  ok(await call("GET", "/workouts", undefined, `Bearer ${KEY.slice(0, -1)}${KEY.endsWith("0") ? "1" : "0"}`), 401, "almost the key");
  ok(await call("GET", "/workouts", undefined, "cookie"), 200, "cookie sign-in unchanged");
  ok(await call("GET", "/agent/docs", undefined, "cookie"), 401, "docs need the key, not a cookie");
  const docs = ok(await call("GET", "/agent/docs"), 200, "docs");
  assert.ok(docs.areas.length >= 6);
  // Kept from the key (2026-12-15): sign-in, sessions, passwords, the wall screen.
  const KEY_REFUSAL = "The API key can't do that. Use the HomeHub app.";
  for (const [method, url] of [
    ["POST", "/auth/change-password"], ["POST", "/auth/sign-out"], ["GET", "/auth/session"],
    ["POST", "/admin/users/user_owner/password-link"], ["POST", "/admin/users/user_emily/password-link"],
    ["GET", "/kiosk/summary"], ["GET", "/KIOSK/summary/"], ["POST", "/household/kiosk-pair"],
    ["PUT", "/household/kiosk-exit-pin"], ["GET", "/household/kiosk-exit-pin"], ["DELETE", "/household/kiosk-screens/abc"],
    ["POST", "/thermostats/change"],
  ]) {
    const refused = ok(await call(method, url, method === "GET" ? undefined : {}), 403, `${method} ${url} with the key`);
    assert.equal(refused.error, KEY_REFUSAL);
  }
  // Opened: the key gets what the owner's own sign-in gets (bodies are empty, so
  // nothing here changes anything or calls a paid service).
  for (const [method, url] of [
    ["GET", "/admin/users"], ["GET", "/admin/join-requests"], ["GET", "/me/household-invites"],
    ["DELETE", "/family-members/2"], ["GET", "/babysitter"], ["GET", "/ai/memories"], ["POST", "/ai/chat"],
    ["GET", "/thermostats"], ["GET", "/workout-health"], ["GET", "/parent-alerts"], ["GET", "/ring/events"],
    ["GET", "/household/wake-voices"], ["GET", "/household/kiosk-screens"],
  ]) {
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    const asKey = await call(method, url, body);
    const asOwner = await call(method, url, body, "cookie");
    assert.notEqual(asKey.body?.error, KEY_REFUSAL, `${method} ${url} is open to the key`);
    assert.equal(asKey.status, asOwner.status, `${method} ${url}: the key ${asKey.status}, the owner ${asOwner.status}`);
  }
  // Who is an admin stays out of the key's reach (an admin can make password links).
  const promote = ok(await call("PUT", "/admin/users/user_emily", { isAdmin: true }), 403, "the key makes Emily an admin");
  assert.match(promote.error, /administrator/);
  ok(await call("PUT", "/admin/users/user_emily", { isAdmin: false }), 403, "the key clears an admin");
  // Redeeming an invite to your own household never costs your admin.
  const invite = ok(await call("POST", "/me/household-invites", {}), 201, "the key makes an invite");
  ok(await call("POST", "/me/household-invites/redeem", { token: invite.token }), 200, "the key redeems its own invite");
  ok(await call("POST", "/me/household-invites/redeem", { token: invite.token }, "cookie"), 200, "and so does the owner");
  const ownerProfile = (await admin.query(`SELECT is_admin, role, linked_family_member_id FROM "${schema}".user_profiles WHERE clerk_id = 'user_owner'`)).rows[0];
  assert.deepEqual(ownerProfile, { is_admin: true, role: "family", linked_family_member_id: 1 }, "still the admin, still linked");
  resetAgentLimits();
  // The key is ignored for nobody: a wrong key with a good cookie is still refused.
  const both = await fetch(`${base}/workouts`, { headers: { authorization: "Bearer wrong", cookie: `homehub_session=${cookieToken}` } });
  assert.equal(both.status, 401);
  // Off: too short, or an account that isn't an approved admin.
  process.env.HOMEHUB_AGENT_API_KEY = KEY.slice(0, 31);
  ok(await call("GET", "/workouts", undefined, `Bearer ${KEY.slice(0, 31)}`), 401, "31-character key: off");
  process.env.HOMEHUB_AGENT_API_KEY = KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = "emily@agent-test.example";
  resetAgentLimits(); // the account lookup is cached for a minute
  ok(await call("GET", "/workouts"), 401, "Emily isn't an admin: off");
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = "";
  ok(await call("GET", "/workouts"), 401, "no account: off");
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = OWNER_EMAIL;
  resetAgentLimits();
  const me = ok(await call("GET", "/family-members"), 200, "family members");
  assert.deepEqual(me.map((m: { name: string }) => m.name).sort(), ["AJ", "Emily", "Kid"]);
  ok(await call("GET", "/properties"), 200, "properties");

  // --- Workouts ---------------------------------------------------------------------
  const logged = ok(await call("POST", "/workouts", {
    participantIds: ["1"], title: "Upper body", workoutDate: "2026-12-10", durationMinutes: 45, notes: "Felt strong",
    completedAt: "2026-12-10T18:30:00Z", externalId: "harper-upper-1210",
    exercises: [
      { name: "Bench press", muscleGroups: ["chest"], sets: 3, reps: 8, weightLbs: 155, notes: "Last set hard" },
      { name: "Plank", durationSeconds: 60 },
    ],
  }), 201, "log a backdated workout");
  assert.equal(logged.externalId, "harper-upper-1210");
  assert.equal(logged.completedAt, "2026-12-10T18:30:00.000Z");
  assert.equal(logged.workoutDate, "2026-12-10");
  ok(await call("POST", "/workouts", { participantIds: ["2"], title: "Other", workoutDate: "2026-12-11", externalId: "harper-upper-1210" }), 409, "a taken external id");
  ok(await call("POST", "/workouts", { participantIds: ["3"], title: "Kid", workoutDate: "2026-12-11" }), 400, "workouts are for adults");
  // Only a parent or the key sets external ids: a kid's login can't claim or clear one.
  ok(await call("POST", "/workouts", { participantIds: ["1"], title: "Kid's try", workoutDate: "2026-12-11", externalId: "harper-claimed" }, "kid"), 403, "a kid sets an external id");
  ok(await call("PUT", `/workouts/${logged.id}`, { externalId: null }, "kid"), 403, "a kid clears an external id");
  ok(await call("PUT", "/workout-sessions/by-external-id/harper-claimed", { participantIds: ["1"], title: "x", workoutDate: "2026-12-11" }, "kid"), 403, "a kid upserts");
  ok(await call("PUT", `/workouts/${logged.id}`, { externalId: "harper-upper-1210" }, "cookie"), 200, "the owner's own sign-in can");
  let found = ok(await call("GET", "/workout-sessions/by-external-id/harper-upper-1210"), 200, "by external id");
  assert.equal(found.id, logged.id);
  assert.deepEqual(found.exercises.map((e: any) => [e.name, e.sets, e.reps, e.weightLbs, e.durationSeconds, e.notes]),
    [["Bench press", 3, 8, 155, null, "Last set hard"], ["Plank", null, null, null, 60, null]]);
  assert.deepEqual(found.exercises[1].muscleGroups, ["full_body"], "no muscle groups: full body");
  ok(await call("GET", "/workout-sessions/by-external-id/nope"), 404, "unknown external id");
  assert.equal(ok(await call("GET", "/workouts?externalId=harper-upper-1210"), 200, "?externalId").length, 1);
  assert.equal(ok(await call("GET", "/workouts?externalId=nope"), 200, "?externalId none").length, 0);
  const bench = found.exercises[0];
  const changedBench = ok(await call("PUT", `/workout-exercises/${bench.id}`, { sets: 4, reps: 6, weightLbs: 165, notes: null }), 200, "edit an exercise");
  assert.deepEqual([changedBench.sets, changedBench.reps, changedBench.weightLbs, changedBench.notes, changedBench.name], [4, 6, 165, null, "Bench press"]);
  const row = ok(await call("POST", `/workouts/${logged.id}/exercises`, { name: "Row", muscleGroups: ["back"], sets: 3, reps: 10, weightLbs: 90 }), 201, "add an exercise");
  ok(await call("PUT", `/workouts/${logged.id}/exercises/order`, { exerciseIds: [row.id, bench.id, found.exercises[1].id] }), 200, "reorder");
  ok(await call("DELETE", `/workout-exercises/${found.exercises[1].id}`), 204, "remove an exercise");
  const edited = ok(await call("PUT", `/workouts/${logged.id}`, { title: "Upper body + core", participantIds: ["1", "2"], durationMinutes: 50 }), 200, "edit a workout");
  assert.equal(edited.title, "Upper body + core");
  assert.deepEqual(edited.participantIds, ["1", "2"]);
  assert.deepEqual(edited.exercises.map((e: any) => e.name), ["Row", "Bench press"]);
  assert.equal(edited.externalId, "harper-upper-1210", "kept when not sent");
  assert.equal(ok(await call("GET", `/workouts/${logged.id}`), 200, "read one").externalId, "harper-upper-1210");

  // Upsert by external id: created, then replaced.
  const upserted = ok(await call("PUT", "/workout-sessions/by-external-id/harper-run-1208", {
    participantIds: ["2"], title: "Run", workoutDate: "2026-12-08", durationMinutes: 30, notes: "Easy",
    exercises: [{ name: "Run", muscleGroups: ["cardio"], durationSeconds: 1800 }],
  }), 201, "upsert creates");
  assert.equal(upserted.sessionStatus, "completed");
  assert.equal(upserted.completedAt, "2026-12-08T12:00:00.000Z", "a past date: noon that day");
  assert.equal(upserted.memberName, "Emily");
  const replaced = ok(await call("PUT", "/workout-sessions/by-external-id/harper-run-1208", {
    participantIds: ["2"], title: "Tempo run", workoutDate: "2026-12-08", durationMinutes: 35, notes: null,
    exercises: [{ name: "Run", muscleGroups: ["cardio"], durationSeconds: 2100, notes: "Negative splits" }],
  }), 200, "upsert replaces");
  assert.equal(replaced.id, upserted.id);
  assert.equal(replaced.title, "Tempo run");
  assert.deepEqual(replaced.exercises.map((e: any) => [e.durationSeconds, e.notes]), [[2100, "Negative splits"]]);
  const kept = ok(await call("PUT", "/workout-sessions/by-external-id/harper-run-1208", {
    participantIds: ["2"], title: "Tempo run", workoutDate: "2026-12-08", durationMinutes: 35,
  }), 200, "upsert without exercises");
  assert.equal(kept.exercises.length, 1, "exercises kept when not sent");
  ok(await call("PUT", "/workout-sessions/by-external-id/harper-run-1208", { participantIds: ["2"], title: "x", workoutDate: "2026-12-08", status: "maybe" }), 400, "bad status");
  ok(await call("PUT", `/workout-sessions/by-external-id/${"x".repeat(201)}`, { participantIds: ["2"], title: "x", workoutDate: "2026-12-08" }), 400, "too long an external id");

  // The same external id in another household is a different workout.
  await admin.query(`
    INSERT INTO workouts (member_id, title, workout_date) VALUES (10, 'Neighbor run', '2026-12-08');
    INSERT INTO workout_participants (workout_id, member_id) SELECT max(id), 10 FROM workouts WHERE member_id = 10;
    INSERT INTO agent_external_ids (household_id, kind, external_id, workout_id) SELECT 2, 'workout', 'harper-run-1208', max(id) FROM workouts WHERE member_id = 10;
  `);
  assert.equal(ok(await call("GET", "/workout-sessions/by-external-id/harper-run-1208"), 200, "own household's").id, upserted.id);
  await assert.rejects(
    admin.query(`INSERT INTO agent_external_ids (household_id, kind, external_id, workout_id) VALUES (1, 'workout', 'harper-run-1208', ${early.id})`),
    /agent_external_ids_unique/,
    "unique per household in the database too",
  );

  // --- This week (the plan) -----------------------------------------------------------
  const plan = ok(await call("POST", "/workout-week-plan/save", {
    weekStart: "2027-01-04", timezone: "America/Chicago",
    items: [
      { workoutDate: "2027-01-05", participantIds: ["1", "2"], workout: { title: "Legs", durationMinutes: 40, notes: null, rationale: "Lower body", exercises: [{ name: "Squat", muscleGroups: ["quadriceps", "glutes"], sets: 4, reps: 8, weightLbs: 135, durationSeconds: null, notes: null }] } },
      { workoutDate: "2027-01-07", participantIds: ["1"], workout: { title: "Pull", durationMinutes: 35, notes: "Grip", rationale: "Back", exercises: [{ name: "Row", muscleGroups: ["back"], sets: 3, reps: 10, weightLbs: 95, durationSeconds: null, notes: null }] } },
    ],
  }), 201, "save a future week's plan");
  assert.equal(plan.length, 2);
  let week = ok(await call("GET", "/workout-sessions?weekStart=2027-01-04"), 200, "that week");
  assert.deepEqual(week.map((w: any) => [w.title, w.sessionStatus]), [["Legs", "scheduled"], ["Pull", "scheduled"]]);
  ok(await call("PUT", `/workouts/${plan[0].id}`, { notes: "Go heavy" }), 200, "edit a planned workout's notes");
  ok(await call("PUT", `/workouts/${plan[0].id}`, { workoutDate: "2027-01-06" }), 400, "a planned date moves by reschedule");
  ok(await call("POST", `/workout-sessions/${plan[1].id}/reschedule`, { scheduledDate: "2027-01-08", scheduledTimezone: "America/Chicago" }), 200, "reschedule");
  ok(await call("POST", `/workout-sessions/${plan[0].id}/complete`, {}), 200, "check off");
  ok(await call("POST", `/workout-sessions/${plan[0].id}/reopen`), 200, "uncheck");
  ok(await call("POST", `/workout-sessions/${plan[1].id}/status`, { status: "skipped" }), 200, "skip");
  const single = ok(await call("POST", "/workout-sessions", { participantIds: ["1"], title: "Swim", scheduledDate: "2027-01-09", scheduledTimezone: "America/Chicago", externalId: "harper-swim" }), 201, "schedule one");
  assert.equal(single.externalId, "harper-swim");
  week = ok(await call("GET", "/workout-sessions?weekStart=2027-01-04"), 200, "that week again");
  assert.deepEqual(week.map((w: any) => [w.title, w.sessionStatus, w.scheduledDate]),
    [["Legs", "scheduled", "2027-01-05"], ["Pull", "skipped", "2027-01-08"], ["Swim", "scheduled", "2027-01-09"]]);
  const scheduledUpsert = ok(await call("PUT", "/workout-sessions/by-external-id/harper-swim", {
    participantIds: ["1"], title: "Swim", workoutDate: "2027-01-09", status: "completed", completedAt: new Date().toISOString(),
  }), 200, "upsert checks off a planned one");
  assert.equal(scheduledUpsert.scheduledDate, "2027-01-09", "still on the plan");
  ok(await call("DELETE", `/workouts/${plan[1].id}`), 204, "delete a planned workout");

  // --- Exercise library ---------------------------------------------------------------
  const library = ok(await call("GET", "/exercise-library"), 200, "library");
  assert.ok(library.some((e: any) => e.name === "Bench press"));
  const facePull = ok(await call("POST", "/exercise-library", { name: "Face pull", muscleGroups: ["shoulders", "back"] }), 201, "add to library");
  ok(await call("POST", "/exercise-library", { name: "face  pull", muscleGroups: ["back"] }), 409, "same name");
  ok(await call("PUT", `/exercise-library/${facePull.id}`, { name: "Cable face pull", muscleGroups: ["shoulders"] }), 200, "rename");
  ok(await call("GET", `/exercise-library/${library.find((e: any) => e.name === "Bench press").id}/history`), 200, "history");
  ok(await call("DELETE", `/exercise-library/${facePull.id}`), 204, "delete unused");
  ok(await call("DELETE", `/exercise-library/${library.find((e: any) => e.name === "Bench press").id}`), 409, "used ones stay");

  // --- Maintenance: Main House and Cabin -----------------------------------------------
  const filter = ok(await call("POST", "/maintenance-tasks", {
    title: "Change furnace filter", propertyId: "2", category: "filter", scheduleType: "recurring",
    frequencyDays: 90, startDate: "2026-12-01", timezone: "America/Chicago", externalId: "harper-cabin-filter",
  }), 201, "add a Cabin task");
  assert.equal(filter.propertyName, "Cabin");
  assert.equal(filter.externalId, "harper-cabin-filter");
  const gutters = ok(await call("POST", "/maintenance-tasks", {
    title: "Fix porch railing", propertyId: "1", category: "other", scheduleType: "one-time", nextDueDate: "2026-12-20", externalId: "harper-house-gutters",
  }), 201, "add a Main House task");
  ok(await call("POST", "/maintenance-tasks", { title: "Other", propertyId: "1", category: "other", scheduleType: "one-time", nextDueDate: "2026-12-20", externalId: "harper-cabin-filter" }), 409, "a taken external id");
  ok(await call("POST", "/maintenance-tasks", { title: "Next door", propertyId: "3", category: "other", scheduleType: "one-time", nextDueDate: "2026-12-20" }), 403, "another household's home");
  assert.equal(ok(await call("GET", "/maintenance-tasks/by-external-id/harper-cabin-filter"), 200, "task by external id").id, filter.id);
  assert.equal(ok(await call("GET", "/maintenance-tasks?externalId=harper-house-gutters"), 200, "?externalId")[0].id, gutters.id);
  const all = ok(await call("GET", "/maintenance-tasks?timezone=America/Chicago"), 200, "every task");
  assert.deepEqual(all.map((t: any) => t.propertyName).sort(), ["Cabin", "Main House"]);
  const moved = ok(await call("PUT", `/maintenance-tasks/${gutters.id}`, { nextDueDate: "2027-01-05", description: "Both sides" }), 200, "reschedule a task");
  assert.equal(moved.nextDueDate, "2027-01-05");
  assert.equal(moved.externalId, "harper-house-gutters");
  const done = ok(await call("POST", `/maintenance-tasks/${filter.id}/complete`, { completedOn: "2026-12-14", completedBy: "AJ", timezone: "America/Chicago" }), 200, "complete recurring");
  assert.equal(done.nextDueDate, "2027-03-14", "the next due date moves by its interval");
  assert.equal(done.lastCompletedBy, "AJ");
  const finished = ok(await call("POST", `/maintenance-tasks/${gutters.id}/complete`, { completedOn: "2026-12-14" }), 200, "complete one-off");
  assert.equal(finished.isCompleted, true);
  assert.equal(ok(await call("GET", "/maintenance-tasks?externalId=harper-house-gutters"), 200, "a finished one-off by external id").length, 1);
  ok(await call("PUT", `/maintenance-tasks/${gutters.id}`, { externalId: null }), 200, "remove an external id");
  ok(await call("GET", "/maintenance-tasks/by-external-id/harper-house-gutters"), 404, "gone");
  ok(await call("PUT", `/maintenance-tasks/${gutters.id}`, { externalId: "harper-house-gutters" }), 200, "give it back");

  // --- To-dos ------------------------------------------------------------------------
  const list = ok(await call("POST", "/todo-lists", { name: "Errands" }), 201, "make a list");
  const renamed = ok(await call("PUT", `/todo-lists/${list.id}`, { name: "Weekend errands", assigneeId: "1" }), 200, "rename a list");
  assert.equal(renamed.name, "Weekend errands");
  ok(await call("PUT", `/todo-lists/${list.id}`, { name: "" }), 400, "empty name");
  const item = ok(await call("POST", `/todo-lists/${list.id}/items`, { content: "Call the plumber", dueDate: "2026-12-18" }), 201, "add an item");
  ok(await call("POST", `/todo-lists/${list.id}/items/bulk`, { defaultDueDate: "2026-12-18", items: [{ content: "Buy salt" }, { content: "Return books", dueDate: "2026-12-20" }] }), 201, "bulk add");
  const completed = ok(await call("PUT", `/todo-items/${item.id}`, { completed: true }), 200, "complete an item");
  assert.equal(completed.completed, true);
  const rescheduled = ok(await call("PUT", `/todo-items/${item.id}`, { completed: false, dueDate: "2026-12-19" }), 200, "reopen and reschedule");
  assert.equal(rescheduled.dueDate, "2026-12-19");
  const items = ok(await call("GET", `/todo-lists/${list.id}/items`), 200, "items");
  assert.equal(items.length, 3);
  const buySalt = items.find((i: any) => i.content === "Buy salt");
  ok(await call("DELETE", `/todo-items/${buySalt.id}`), 204, "delete an item");
  const lists = ok(await call("GET", "/todo-lists"), 200, "lists");
  const houseProjects = lists.find((l: any) => l.kind === "house_projects");
  if (houseProjects) ok(await call("PUT", `/todo-lists/${houseProjects.id}`, { name: "Mine" }), 409, "House projects keeps its name");
  const scratch = ok(await call("POST", "/todo-lists", { name: "Scratch" }), 201, "another list");
  ok(await call("POST", `/todo-lists/${scratch.id}/items`, { content: "Gone with the list" }), 201, "an item on it");
  ok(await call("DELETE", `/todo-lists/${scratch.id}`), 204, "delete a list");
  ok(await call("DELETE", `/maintenance-tasks/${filter.id}`), 204, "delete a task");
  ok(await call("DELETE", `/workouts/${upserted.id}`), 204, "delete a workout");

  // --- Changes, paged -----------------------------------------------------------------
  ok(await call("GET", "/agent/changes"), 400, "since is required");
  ok(await call("GET", "/agent/changes?since=2026-01-01T00:00:00Z"), 400, "at most 90 days back");
  ok(await call("GET", `/agent/changes?since=${encodeURIComponent(syncStart)}&cursor=nonsense`), 400, "a made-up cursor");
  ok(await call("GET", `/agent/changes?since=${encodeURIComponent(syncStart)}&limit=0`), 400, "limit 0");
  ok(await call("GET", `/agent/changes?since=${encodeURIComponent(syncStart)}`, undefined, "cookie"), 401, "changes need the key");
  const seen = { workouts: new Map<string, any>(), maintenanceTasks: new Map<string, any>(), todoLists: new Map<string, any>(), todoItems: new Map<string, any>(), deleted: [] as any[] };
  let cursor: string | null = null;
  let pages = 0;
  let lastUpdated = "";
  let nextSince = "";
  do {
    const page: any = ok(await call("GET", `/agent/changes?since=${encodeURIComponent(syncStart)}&limit=3${cursor ? `&cursor=${cursor}` : ""}`), 200, `changes page ${pages + 1}`);
    pages += 1;
    const stamps = [...page.workouts, ...page.maintenanceTasks, ...page.todoLists, ...page.todoItems].map((x: any) => x.updatedAt)
      .concat(page.deleted.map((d: any) => d.deletedAt)).sort();
    assert.ok(stamps.length <= 3, "a page holds at most limit");
    if (stamps.length) {
      assert.ok(stamps[0] >= lastUpdated, "pages run oldest first");
      lastUpdated = stamps[stamps.length - 1];
    }
    for (const w of page.workouts) seen.workouts.set(w.id, w);
    for (const t of page.maintenanceTasks) seen.maintenanceTasks.set(t.id, t);
    for (const l of page.todoLists) seen.todoLists.set(l.id, l);
    for (const i of page.todoItems) seen.todoItems.set(i.id, i);
    seen.deleted.push(...page.deleted);
    cursor = page.nextCursor;
    nextSince = page.nextSince;
    assert.ok(pages < 60, "paging ends");
  } while (cursor);
  assert.ok(pages > 3, `paged (${pages} pages)`);
  assert.ok(seen.workouts.has(logged.id), "a logged workout");
  assert.ok(seen.workouts.has(plan[0].id), "a planned workout");
  assert.ok(seen.workouts.has(single.id), "a scheduled one");
  assert.ok(!seen.workouts.has(String(early.id)), "nothing from before since");
  assert.equal(seen.workouts.get(logged.id).exercises.length, 2, "with its exercises");
  assert.equal(seen.workouts.get(logged.id).externalId, "harper-upper-1210");
  assert.ok(!seen.workouts.has(upserted.id), "a deleted workout isn't listed as changed");
  assert.ok(![...seen.workouts.values()].some((w: any) => w.title === "Neighbor run"), "only this household's");
  assert.equal(seen.maintenanceTasks.get(gutters.id).externalId, "harper-house-gutters");
  assert.ok(seen.todoLists.has(list.id) && seen.todoItems.has(item.id));
  const deletedKinds = seen.deleted.map((d: any) => `${d.kind}:${d.id}:${d.externalId ?? ""}`);
  for (const expected of [
    `workout:${upserted.id}:harper-run-1208`, `workout:${plan[1].id}:`, `maintenance_task:${filter.id}:harper-cabin-filter`,
    `todo_item:${buySalt.id}:`, `todo_list:${scratch.id}:`,
  ]) {
    assert.ok(deletedKinds.includes(expected), `deleted ${expected} (got ${deletedKinds.join(", ")})`);
  }
  // Editing an exercise counts as changing its workout.
  const later = ok(await call("GET", `/agent/changes?since=${encodeURIComponent(nextSince)}`), 200, "from nextSince");
  const afterEdit = new Date((await admin.query(`SELECT clock_timestamp() AS now`)).rows[0].now).toISOString();
  ok(await call("PUT", `/workout-exercises/${row.id}`, { reps: 12 }), 200, "edit an exercise again");
  const sinceEdit = ok(await call("GET", `/agent/changes?since=${encodeURIComponent(afterEdit)}`), 200, "after the edit");
  assert.deepEqual(sinceEdit.workouts.map((w: any) => w.id), [logged.id]);
  assert.ok(Array.isArray(later.workouts));

  // --- Kids' gym workouts -------------------------------------------------------------------
  await admin.query(m0151);
  await admin.query(`DROP INDEX IF EXISTS kid_routines_external_id_member; ALTER TABLE kid_routines DROP COLUMN IF EXISTS on_date;
    ALTER TABLE kid_routines DROP COLUMN IF EXISTS external_id; DROP TABLE IF EXISTS kid_routine_external_days;`);
  await admin.query(`INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES (4, 1, 'Brody', 'child', 'B'), (5, 1, 'Daphne', 'child', 'D')`);
  ok(await call("GET", "/routines"), 200, "routines before 0154");
  ok(await call("GET", "/gym-kid-workouts"), 503, "kids' gym workouts before 0154");
  await admin.query(m0154);
  await admin.query(m0154);
  const today = new Date().toISOString().slice(0, 10);
  const kidsBody = {
    memberIds: ["3", "4", "5"], title: "Morning workout", sets: 3, stars: 2, date: today,
    exercises: [{ text: "10 bodyweight squats" }, { text: "15-sec plank" }, { text: "10 jumping jacks", icon: "jump" }],
  };
  const madeKids = ok(await call("PUT", `/gym-kid-workouts/by-external-id/harper-kids-${today}`, kidsBody), 201, "three kids' workout");
  assert.equal(madeKids.workouts.length, 3);
  assert.deepEqual(madeKids.workouts[0].exercises.map((e: any) => e.icon), ["squat", "plank", "jump"]);
  const sameKids = ok(await call("PUT", `/gym-kid-workouts/by-external-id/harper-kids-${today}`, kidsBody), 200, "the same again");
  assert.equal(sameKids.changed, false);
  assert.deepEqual(sameKids.workouts.map((w: any) => w.id), madeKids.workouts.map((w: any) => w.id), "no duplicates");
  const twoKids = ok(await call("PUT", `/gym-kid-workouts/by-external-id/harper-kids-${today}`, { ...kidsBody, memberIds: ["3", "5"] }), 200, "drop a kid");
  assert.deepEqual(twoKids.workouts.map((w: any) => w.memberId).sort(), ["3", "5"]);
  ok(await call("GET", `/gym-kid-workouts/by-external-id/harper-kids-${today}`), 200, "read by id");
  ok(await call("POST", "/gym-kid-workouts", { ...kidsBody, externalId: `harper-kids-${today}` }), 409, "the id is taken");
  ok(await call("PUT", `/gym-kid-workouts/by-external-id/x`, { ...kidsBody, memberIds: ["1"] }), 400, "a parent isn't a kid");
  ok(await call("PUT", `/gym-kid-workouts/by-external-id/x`, { ...kidsBody, stars: 5000 }), 400, "stars past a parent's");
  ok(await call("PUT", `/gym-kid-workouts/by-external-id/x`, kidsBody, "kid"), 403, "a kid can't write");
  const routines = ok(await call("GET", "/routines", undefined, "cookie"), 200, "the app's list");
  assert.equal(routines.filter((r: any) => r.date === today).length, 2, "the app sees them, with their date");
  const one = twoKids.workouts[0];
  ok(await call("PUT", `/gym-kid-workouts/${one.id}`, { ...kidsBody, memberIds: [one.memberId], sets: 2 }), 200, "replace one kid's");
  ok(await call("DELETE", `/gym-kid-workouts/${one.id}`), 204, "delete one kid's");
  ok(await call("DELETE", `/gym-kid-workouts/by-external-id/harper-kids-${today}`), 204, "delete the rest");
  ok(await call("GET", `/gym-kid-workouts/by-external-id/harper-kids-${today}`), 404, "gone");

  // --- Activity: the owner, via Harper ---------------------------------------------------
  await new Promise(resolve => setTimeout(resolve, 300));
  const activity = (await admin.query(`SELECT kind, actor_member_id, count, audience FROM household_activity WHERE household_id = 1 AND kind LIKE 'harper.%' ORDER BY kind`)).rows;
  const byKind = new Map(activity.map((r: any) => [r.kind, r]));
  for (const kind of ["harper.workouts", "harper.maintenance", "harper.todos"]) {
    assert.ok(byKind.has(kind), `${kind} in Activity`);
    assert.equal(byKind.get(kind).actor_member_id, 1, "as the owner");
    assert.ok(byKind.get(kind).count > 1, "grouped");
  }
  assert.equal(byKind.get("harper.workouts").audience, "adults", "workouts stay with the adults");
  const cookieWrites = (await admin.query(`SELECT count(*)::int AS n FROM household_activity WHERE kind LIKE 'harper.%' AND household_id = 2`)).rows[0].n;
  assert.equal(cookieWrites, 0);

  console.log(`agent API tests passed (${pages} pages of changes)`);
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  server?.close();
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(err => console.error("Couldn't drop the test schema", err));
  await admin.end();
  process.exit(failed ? 1 : 0);
}

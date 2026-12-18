// Home check end to end, through the real app (cookie sign-in,
// requireApprovedHousehold, routes/homeChecks.ts, lib/homeChecks.ts) with the
// model's made-up answers (HOME_CHECK_FAKE): who may use it, photo limits, the
// quick questions, the background review, a second visit compared with the
// first, findings into Maintenance exactly once, deleting a visit, and the
// filmed walk-through that makes a home's own photo list (migration 0134,
// applied late here, so everything before it runs without it).
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), with migration 0133
// applied to it, dropped at the end.
// Run: pnpm --filter @workspace/api-server run test:home-checks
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
const schema = `home_checks_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0133_home_checks.sql"), "utf8");
const planMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0134_home_check_plans.sql"), "utf8");
const reminderMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0136_home_check_reminders.sql"), "utf8");
const jpeg = async (name: string) => `data:image/jpeg;base64,${(await readFile(path.resolve(process.cwd(), "test/fixtures", name))).toString("base64")}`;
const image = await jpeg("home-check-full.jpg");
const small = await jpeg("home-check-small.jpg");

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'home_check%'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text NOT LIKE 'home_check%'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }

  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Home check test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'Parent', 'parent', 'P'), (3, 1, 'Kid', 'child', 'K'), (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO properties (id, household_id, name, type, address) VALUES
      (1, 1, 'Main House', 'house', '1 Test Lane, Edina, MN 55424'), (2, 1, 'Cabin', 'cabin', NULL), (3, 2, 'Next door', 'house', NULL);
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_parent', 1, 'family', true, 1), ('user_kid', 1, 'family', false, 3), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_parent', 'parent@home-check-test.example'), ('user_kid', 'kid@home-check-test.example'), ('user_neighbor', 'n@home-check-test.example');
    INSERT INTO maintenance_tasks (title, property_id, category, next_due_date) VALUES ('Change furnace filter', 1, 'filter', '2027-01-01');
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
  // Production mode: plain JSON logs (silenced), and HOME_CHECK_FAKE means nothing.
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.HOME_CHECK_TEST_LOG ?? "silent";
  process.env.HOME_CHECK_FAKE = "1";
  process.env.HOME_CHECK_FAKE_MS = "15";
  delete process.env.HOMEHUB_AGENT_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { fakeHomeCheckAnswer, useHomeCheckModel } = await import("../src/lib/homeCheckModel");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const call = async (method: string, url: string, body?: unknown, who: string = "parent") => {
    const headers: Record<string, string> = {};
    if (who !== "none") headers.cookie = `homehub_session=${tokens[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = response.headers.get("content-type") ?? "";
    if (type.startsWith("image/")) return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, body: parsed, headers: response.headers };
  };
  const ok = (result: { status: number; body: unknown }, status: number, what: string) => {
    assert.equal(result.status, status, `${what}: ${result.status} ${JSON.stringify(result.body)?.slice(0, 300)}`);
    return result.body as any;
  };
  const until = async (id: number, status: string) => {
    for (let tries = 0; tries < 200; tries++) {
      const check = ok(await call("GET", `/home-checks/${id}`), 200, "poll");
      if (check.status === status) return check;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`check ${id} never reached ${status}`);
  };

  // --- Before 0133: Maintenance is untouched, the card says "not yet" ------------
  assert.deepEqual(ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview before 0133"), { ready: false, modelReady: false, checks: [], activeId: null, plan: "off", reminder: null });
  assert.equal(ok(await call("POST", "/home-checks", { propertyId: 1 }), 503, "start before 0133").notReady, true);
  ok(await call("GET", "/home-checks/1"), 503, "load before 0133");
  ok(await call("GET", "/maintenance-tasks"), 200, "maintenance before 0133");
  await admin.query(migration);
  await admin.query(migration); // safe to run twice

  // --- Who may use it: parents only, their own homes only -------------------------
  ok(await call("GET", "/home-checks?propertyId=1", undefined, "none"), 401, "no sign-in");
  ok(await call("GET", "/home-checks?propertyId=1", undefined, "kid"), 403, "a kid's account");
  ok(await call("POST", "/home-checks", { propertyId: 1 }, "kid"), 403, "a kid starting one");
  ok(await call("GET", "/home-checks?propertyId=1", undefined, "neighbor"), 404, "another household's home");
  ok(await call("POST", "/home-checks", { propertyId: 1 }, "neighbor"), 404, "starting one at someone else's home");
  ok(await call("GET", "/home-checks?propertyId=abc"), 400, "no home named");
  const off = ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview with no model key");
  assert.deepEqual([off.ready, off.modelReady, off.checks.length, off.activeId], [true, false, 0, null]);
  // From here the model is the made-up one (set in code; no request or variable can do this in production).
  useHomeCheckModel(fakeHomeCheckAnswer);
  assert.equal(ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview").modelReady, true);

  // --- Starting: one visit under way per home -------------------------------------
  const started = ok(await call("POST", "/home-checks", { propertyId: 1 }), 201, "start");
  assert.equal(started.resumed, false);
  const again = ok(await call("POST", "/home-checks", { propertyId: "1" }), 201, "start again");
  assert.deepEqual(again, { id: started.id, resumed: true });
  const id = started.id as number;
  let check = ok(await call("GET", `/home-checks/${id}`), 200, "load");
  assert.equal(check.status, "taking");
  assert.deepEqual(check.property, { id: "1", name: "Main House", isCabin: false });
  assert.ok(check.shots.length >= 20 && check.shots.every((shot: any) => shot.how && !("look" in shot)), "the shot list, without the model's notes");
  assert.ok(!check.shots.some((shot: any) => shot.key.startsWith("cabin-")), "no cabin shots at the house");
  for (const who of ["kid", "neighbor"]) ok(await call("GET", `/home-checks/${id}`, undefined, who), who === "kid" ? 403 : 404, `${who} loading it`);
  ok(await call("GET", `/home-checks/999999`), 404, "no such check");
  ok(await call("GET", `/home-checks/abc`), 404, "not an id");

  // --- Photos ---------------------------------------------------------------------
  ok(await call("POST", `/home-checks/${id}/questions`, {}), 400, "done with no photos");
  const first = ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }), 201, "a photo");
  assert.deepEqual([first.shot, first.width, first.height], ["sump", 320, 240]);
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "nope", image, small }), 400, "not a shot");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "cabin-well", image, small }), 400, "a cabin shot at the house");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image }), 400, "no small copy");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image: "data:image/png;base64,AAAA", small }), 400, "not a JPEG");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }, "neighbor"), 404, "someone else's check");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }, "kid"), 403, "a kid's upload");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }), 201, "second of a spot");
  const third = ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }), 201, "third of a spot");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }), 409, "a spot holds three");
  ok(await call("DELETE", `/home-checks/${id}/photos/${third.id}`, undefined, "neighbor"), 404, "someone else removing a photo");
  ok(await call("DELETE", `/home-checks/${id}/photos/${third.id}`), 200, "remove a photo");
  const heater = ok(await call("POST", `/home-checks/${id}/photos`, { shot: "water-heater-base", image, small }), 201, "another spot");
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "other", image, small }), 201, "something else");
  {
    const picture = await call("GET", `/home-checks/${id}/photos/${first.id}`);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get("content-type"), "image/jpeg");
    assert.equal(picture.headers.get("x-content-type-options"), "nosniff");
    assert.match(picture.headers.get("cache-control") ?? "", /^private/);
    assert.ok(Buffer.isBuffer(picture.body) && picture.body[0] === 0xff && picture.body[1] === 0xd8);
    const thumb = await call("GET", `/home-checks/${id}/photos/${first.id}?size=small`);
    assert.ok(Buffer.isBuffer(thumb.body) && thumb.body.length < (picture.body as Buffer).length);
    for (const who of ["neighbor", "kid", "none"]) assert.notEqual((await call("GET", `/home-checks/${id}/photos/${first.id}`, undefined, who)).status, 200, `${who} can't see a photo`);
    assert.equal((await call("GET", `/home-checks/${id}/photos/999999`)).status, 404);
  }

  // --- The first look and its quick questions -------------------------------------
  ok(await call("POST", `/home-checks/${id}/review`, {}), 202, "review before the questions does nothing");
  assert.equal(ok(await call("GET", `/home-checks/${id}`), 200, "still taking").status, "taking");
  ok(await call("POST", `/home-checks/${id}/questions`, {}, "kid"), 403, "a kid finishing it");
  ok(await call("POST", `/home-checks/${id}/questions`, { timezone: "America/Chicago" }), 202, "done taking photos");
  ok(await call("POST", `/home-checks/${id}/questions`, {}), 202, "a second tap is harmless");
  check = await until(id, "questions");
  assert.equal(check.questions.length, 3);
  assert.ok(check.questions[0].photoId === first.id && check.questions[2].photoId === null);
  assert.ok(check.photos.every((photo: any) => photo.review === null && !photo.reviewed));
  ok(await call("POST", `/home-checks/${id}/photos`, { shot: "sump", image, small }), 409, "no more photos once it's being looked at");
  ok(await call("DELETE", `/home-checks/${id}/photos/${first.id}`), 409, "nor fewer");

  // --- The review -----------------------------------------------------------------
  const [q1, q2] = check.questions;
  ok(await call("POST", `/home-checks/${id}/review`, { answers: { [q1.id]: q1.options[0], [q2.id]: "something typed", q9: "x" }, timezone: "America/Chicago" }), 202, "answers in");
  check = await until(id, "done");
  assert.deepEqual(check.answers, { [q1.id]: q1.options[0] }, "only offered answers to asked questions are kept");
  assert.equal(check.problem, null);
  assert.equal(check.comparedTo, null, "nothing to compare a first visit with");
  assert.deepEqual(check.progress, { done: 4, total: 4 });
  assert.ok(check.photos.every((photo: any) => photo.reviewed && photo.review && photo.review.sinceLast === ""));
  assert.ok(check.summary?.headline && check.summary.items.length === 2);
  assert.ok(check.summary.items.every((item: any) => item.photoIds.every((photoId: number) => check.photos.some((photo: any) => photo.id === photoId))));
  const withFinding = check.photos.find((photo: any) => photo.review.findings.length);
  assert.ok(withFinding, "the made-up model found something");
  const box = withFinding.review.findings[0].box;
  assert.ok(box && box.x > 0.29 && box.x < 0.31 && box.w > 0.29 && box.w < 0.31, "the box is a fraction of the photo");
  const model = (await admin.query(`SELECT model, finished_at, work_at FROM home_checks WHERE id = $1`, [id])).rows[0];
  assert.ok(model.model && model.finished_at && model.work_at === null);
  const overview = ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview after");
  assert.equal(overview.activeId, null);
  assert.equal(overview.checks[0].photoCount, 4);
  assert.ok(overview.checks[0].counts.this_season + overview.checks[0].counts.watch >= 1);

  // --- What the parent says about a finding, and into Maintenance once ------------
  const finding = `/home-checks/${id}/findings/${withFinding.id}/0`;
  ok(await call("PUT", finding, { mark: "knew" }, "kid"), 403, "a kid marking");
  ok(await call("PUT", finding, { mark: "knew" }, "neighbor"), 404, "another household marking");
  ok(await call("PUT", finding, { mark: "brilliant" }), 400, "not a mark");
  ok(await call("PUT", `/home-checks/${id}/findings/${withFinding.id}/7`, { mark: "knew" }), 404, "no such finding");
  assert.deepEqual(ok(await call("PUT", finding, { mark: "knew" }), 200, "already knew"), { mark: "knew", taskId: null, taskAdded: false });
  assert.deepEqual(ok(await call("PUT", finding, { mark: null }), 200, "clear"), { mark: null, taskId: null, taskAdded: false });
  const [added, twice] = await Promise.all([call("PUT", finding, { addTask: true, timezone: "America/Chicago" }), call("PUT", finding, { addTask: true })]);
  const task = ok(added, 200, "add to Maintenance");
  assert.equal(ok(twice, 200, "two taps").taskId, task.taskId, "two taps make one task");
  assert.equal(task.mark, "useful");
  const rows = (await admin.query(`SELECT title, description, schedule_type, property_id, category, is_completed, frequency_days FROM maintenance_tasks WHERE id = $1`, [task.taskId])).rows;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].schedule_type, rows[0].property_id, rows[0].category, rows[0].is_completed, rows[0].frequency_days], ["one-time", 1, "water", false, null]);
  assert.match(rows[0].description, /From the home check on /);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM maintenance_tasks WHERE property_id = 1`)).rows[0].n, 2, "the filter task plus one");
  assert.deepEqual(ok(await call("PUT", finding, { mark: null }), 200, "clearing keeps the task link"), { mark: "useful", taskId: task.taskId, taskAdded: false });
  check = ok(await call("GET", `/home-checks/${id}`), 200, "marks on the page");
  assert.deepEqual(check.photos.find((photo: any) => photo.id === withFinding.id).marks, { 0: { mark: "useful", taskId: task.taskId } });
  ok(await call("GET", "/maintenance-tasks"), 200, "Maintenance lists it");

  // --- A second visit is compared with the first ----------------------------------
  const second = ok(await call("POST", "/home-checks", { propertyId: 1 }), 201, "a second visit");
  assert.notEqual(second.id, id);
  ok(await call("POST", `/home-checks/${second.id}/photos`, { shot: "water-heater-base", image, small }), 201, "the same spot again");
  ok(await call("POST", `/home-checks/${second.id}/photos`, { shot: "attic", image, small }), 201, "a new spot");
  ok(await call("POST", `/home-checks/${second.id}/questions`, {}), 202, "done");
  await until(second.id, "questions");
  ok(await call("POST", `/home-checks/${second.id}/review`, { answers: {} }), 202, "skip the questions");
  const later = await until(second.id, "done");
  assert.ok(later.comparedTo, "compared with the first visit");
  const bySpot = Object.fromEntries(later.photos.map((photo: any) => [photo.shot, photo.review.sinceLast]));
  assert.ok(bySpot["water-heater-base"], "the spot photographed before says what changed");
  assert.equal(bySpot.attic, "", "a new spot has nothing to compare");
  assert.ok(heater.id);

  // --- The cabin gets its own shots; a model that fails or is off says so ----------
  const cabin = ok(await call("POST", "/home-checks", { propertyId: 2 }), 201, "the cabin");
  const well = ok(await call("POST", `/home-checks/${cabin.id}/photos`, { shot: "cabin-well", image, small }), 201, "a cabin shot");
  ok(await call("POST", `/home-checks/${cabin.id}/photos`, { shot: "cabin-stove", image, small }), 201, "another");
  assert.ok(ok(await call("GET", `/home-checks/${cabin.id}`), 200, "cabin").shots.some((shot: any) => shot.key === "cabin-propane"));
  assert.equal(ok(await call("GET", "/home-checks?propertyId=2"), 200, "cabin overview").activeId, cabin.id);
  useHomeCheckModel(async () => ({ ok: false, problem: "busy", ms: 1 }));
  ok(await call("POST", `/home-checks/${cabin.id}/questions`, {}), 202, "a first look that fails");
  let stuck = await until(cabin.id, "taking");
  assert.equal(stuck.problem, "busy", "back to taking photos, saying why");
  let seenData = "";
  let seenSystem = "";
  useHomeCheckModel(async input => {
    if (input.kind === "photo") { seenData = input.data; seenSystem = input.system; }
    return input.kind === "questions"
      ? { ok: true, json: { questions: [{ photo: `Photo ${well.id}`, question: "Does the well pump run often?", options: ["Rarely", "All the time"], why: "" }] }, ms: 1, inputTokens: 1, outputTokens: 1 }
      : { ok: false, problem: "declined", ms: 1 };
  });
  ok(await call("POST", `/home-checks/${cabin.id}/questions`, {}), 202, "try again");
  stuck = await until(cabin.id, "questions");
  assert.deepEqual([stuck.questions.length, stuck.problem], [1, null], "one question this time");
  // A photo sent after Done is refused, even though it was allowed a moment ago.
  assert.equal((await call("POST", `/home-checks/${cabin.id}/photos`, { shot: "other", image, small })).status, 409);
  ok(await call("POST", `/home-checks/${cabin.id}/review`, { answers: { q1: "All the time" } }), 202, "a review where every photo fails");
  for (let tries = 0; tries < 100 && !stuck.problem; tries++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    stuck = ok(await call("GET", `/home-checks/${cabin.id}`), 200, "poll");
  }
  assert.deepEqual([stuck.status, stuck.problem], ["questions", "declined"], "nothing came back: try again is offered");
  assert.deepEqual(stuck.answers, { q1: "All the time" }, "the answers are kept");
  // What the household wrote goes to the model as data, never in the instructions.
  assert.match(seenData, /Does the well pump run often\? → All the time/);
  assert.match(seenData, /\(a cabin\)/);
  assert.doesNotMatch(seenSystem, /well pump|a cabin\)|→/);
  // One photo fails, the rest land: the report is shown, and trying again sends only the missing photo.
  let asked = 0;
  useHomeCheckModel(async input => {
    asked += 1;
    return input.kind === "photo" && input.parts.some(part => "text" in part && part.text.startsWith(`Photo ${well.id},`)) ? { ok: false, problem: "cut_off", ms: 1 } : fakeHomeCheckAnswer(input);
  });
  ok(await call("POST", `/home-checks/${cabin.id}/review`, {}), 202, "again");
  let partly = await until(cabin.id, "done");
  assert.deepEqual(partly.answers, { q1: "All the time" }, "trying again sends no answers and keeps the ones given");
  assert.equal(partly.problem, "some_photos");
  assert.deepEqual(partly.photos.map((photo: any) => [photo.reviewed, photo.problem]), [[false, "cut_off"], [true, null]]);
  assert.equal(asked, 3, "two photos and the report");
  useHomeCheckModel(fakeHomeCheckAnswer);
  asked = 0;
  useHomeCheckModel(async input => { asked += 1; return fakeHomeCheckAnswer(input); });
  ok(await call("POST", `/home-checks/${cabin.id}/review`, {}), 202, "try the missing photo again");
  for (let tries = 0; tries < 100; tries++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    partly = ok(await call("GET", `/home-checks/${cabin.id}`), 200, "poll");
    if (partly.status === "done" && partly.problem === null) break;
  }
  assert.deepEqual([partly.status, partly.problem, partly.photos.every((photo: any) => photo.reviewed)], ["done", null, true]);
  assert.equal(asked, 2, "only the missing photo, then the report again");
  ok(await call("POST", `/home-checks/${cabin.id}/review`, {}), 202, "nothing left to retry");
  assert.equal(asked, 2);
  useHomeCheckModel(null);
  const fresh = ok(await call("POST", "/home-checks", { propertyId: 2 }), 201, "with the model off");
  ok(await call("POST", `/home-checks/${fresh.id}/photos`, { shot: "other", image, small }), 201, "photos still save");
  ok(await call("POST", `/home-checks/${fresh.id}/questions`, {}), 503, "but the look says it isn't switched on");
  useHomeCheckModel(fakeHomeCheckAnswer);

  // --- The walk-through: a home's own photo list ------------------------------------
  {
    const { resetHomeCheckCalls, HOME_CHECK_CALLS, HOME_CHECK_LIMITS } = await import("../src/lib/homeCheckRules");
    const { homeCheckPlanSettled, dropAbandonedStills } = await import("../src/lib/homeCheckPlans");
    const plan = async (who = "parent") => call("GET", "/home-check-plans/1", undefined, who);
    const step = (path: string, body: unknown = {}, who = "parent") => call("POST", `/home-check-plans/1/${path}`, body, who);
    const stills = async (n: number) => { for (let i = 0; i < n; i++) ok(await step("frames", { image: small, at: i * 5 }), 201, `still ${i}`); };
    const made = async () => { await homeCheckPlanSettled(1); return ok(await plan(), 200, "plan"); };

    // Before 0134: every home uses the built-in list and nothing else changes.
    assert.equal(ok(await plan(), 200, "plan before 0134").status, "off");
    assert.equal(ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview before 0134").plan, "off");
    assert.equal(ok(await step("film"), 503, "filming before 0134").notReady, true);
    assert.equal(ok(await step("make"), 503, "making before 0134").notReady, true);
    await admin.query(planMigration);
    await admin.query(planMigration); // safe to run twice

    // Parents only, their own homes only.
    for (const [who, status] of [["none", 401], ["kid", 403], ["neighbor", 404]] as const) {
      ok(await plan(who), status, `${who} reading the plan`);
      for (const path of ["film", "frames", "make", "cancel", "skip", "spots"]) ok(await step(path, { image: small, key: "sump" }, who), status, `${who} ${path}`);
    }
    ok(await call("GET", "/home-check-plans/abc"), 404, "not a home");
    let view = ok(await plan(), 200, "no walk-through yet");
    assert.deepEqual([view.status, view.hasList, view.frames, view.spots], ["none", false, 0, 0]);
    assert.equal(ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview").plan, "none");

    // Filming: stills arrive one at a time, small JPEGs only, up to the limit.
    ok(await step("frames", { image: small, at: 0 }), 409, "a still before the walk-through starts");
    ok(await step("make"), 409, "making a list with no walk-through");
    view = ok(await step("film"), 200, "start filming");
    assert.deepEqual([view.status, view.frames, view.limits.frames, view.limits.minFrames], ["filming", 0, HOME_CHECK_LIMITS.walkFrames, HOME_CHECK_LIMITS.walkMinFrames]);
    ok(await step("frames", { image: "data:image/png;base64,AAAA", at: 0 }), 400, "not a JPEG");
    ok(await step("frames", { at: 0 }), 400, "no picture");
    await stills(HOME_CHECK_LIMITS.walkMinFrames - 1);
    ok(await step("make"), 400, "too few stills to work from");
    await stills(HOME_CHECK_LIMITS.walkFrames - (HOME_CHECK_LIMITS.walkMinFrames - 1));
    ok(await step("frames", { image: small, at: 999 }), 409, "more stills than a walk-through holds");
    assert.equal(ok(await plan(), 200, "stills in").frames, HOME_CHECK_LIMITS.walkFrames);

    // Making the list: one model call with every still; household text only as data.
    const seen: any[] = [];
    let letGo = () => {};
    const held = new Promise<void>(resolve => { letGo = resolve; });
    useHomeCheckModel(async input => { seen.push(input); await held; return fakeHomeCheckAnswer(input); });
    view = ok(await step("make", { timezone: "America/Chicago" }), 202, "make the list");
    assert.equal(view.status, "planning");
    ok(await step("make"), 202, "asking twice is safe");
    ok(await step("film"), 409, "can't start over while it's being made");
    ok(await step("skip"), 409, "or skip");
    ok(await step("cancel"), 409, "or stop");
    ok(await step("frames", { image: small, at: 1 }), 409, "or add a still");
    letGo();
    view = await made();
    assert.equal(seen.length, 1, "one call");
    assert.equal(seen[0].kind, "plan");
    assert.equal(seen[0].parts.filter((part: any) => "image" in part).length, HOME_CHECK_LIMITS.walkFrames);
    assert.match(seen[0].data, /Main House/);
    assert.doesNotMatch(seen[0].data, /Test Lane|Edina/, "never the address");
    assert.doesNotMatch(seen[0].system, /Main House|furnace filter/i, "household text is never an instruction");
    assert.match(seen[0].parts[0].text, /^The built-in list of spots/);
    assert.deepEqual([view.status, view.problem, view.hasList, view.frames, view.ownSpots], ["ready", null, true, 0, 2]);
    assert.deepEqual(view.leftOut.map((spot: any) => spot.key).sort(), ["softener", "sump"]);
    assert.ok(view.leftOut.every((spot: any) => spot.title && spot.reason));
    assert.match(view.summary, /two-storey/);
    const builtIn = view.spots - view.ownSpots + view.leftOut.length;
    // Only the stills the list points at are kept.
    const kept = (await admin.query(`SELECT id, kept FROM home_check_plan_frames WHERE property_id = 1`)).rows as Array<{ id: number; kept: boolean }>;
    assert.ok(kept.length > 0 && kept.length < HOME_CHECK_LIMITS.walkFrames && kept.every(row => row.kept), `${kept.length} stills kept`);

    // A visit now asks for this home's own spots.
    const visit = ok(await call("POST", "/home-checks", { propertyId: 1 }), 201, "a visit with the home's list");
    let own = ok(await call("GET", `/home-checks/${visit.id}`), 200, "load");
    assert.equal(own.plan.status, "ready");
    assert.equal(own.shots.length, view.spots);
    assert.ok(own.shots.every((shot: any) => !("look" in shot)), "still without the model's notes");
    assert.ok(!own.shots.some((shot: any) => shot.key === "sump" || shot.key === "softener"), "what this home doesn't have is off the list");
    const radon = own.shots.find((shot: any) => shot.title === "Radon fan");
    assert.ok(radon?.custom && /^c-[a-f0-9]{8}$/.test(radon.key) && radon.where && radon.frameId, "a spot only this home has, with its still");
    assert.equal(own.shots.find((shot: any) => shot.key === "water-heater-label").where.startsWith("Made-up"), true, "a built-in spot says where it is here");
    {
      const still = await call("GET", `/home-check-plans/1/frames/${radon.frameId}`);
      assert.equal(still.status, 200);
      assert.equal(still.headers.get("content-type"), "image/jpeg");
      assert.match(still.headers.get("cache-control") ?? "", /^private/);
      assert.equal(still.headers.get("vary"), "Cookie");
      for (const who of ["neighbor", "kid", "none"]) assert.notEqual((await call("GET", `/home-check-plans/1/frames/${radon.frameId}`, undefined, who)).status, 200, `${who} can't see a still`);
      assert.equal((await call("GET", `/home-check-plans/2/frames/${radon.frameId}`)).status, 404, "not through another home");
    }
    ok(await call("POST", `/home-checks/${visit.id}/photos`, { shot: radon.key, image, small }), 201, "a photo of the home's own spot");
    ok(await call("POST", `/home-checks/${visit.id}/photos`, { shot: "c-00000000", image, small }), 400, "not a spot here");
    ok(await call("POST", `/home-checks/${visit.id}/photos`, { shot: "sump", image, small }), 201, "a built-in spot still takes a photo");
    own = ok(await call("GET", `/home-checks/${visit.id}`), 200, "load");
    assert.ok(own.shots.some((shot: any) => shot.key === "sump"), "and gets its row back for this visit");
    seen.length = 0;
    ok(await call("POST", `/home-checks/${visit.id}/questions`, {}), 202, "first look");
    await until(visit.id, "questions");
    ok(await call("POST", `/home-checks/${visit.id}/review`, { answers: {} }), 202, "review");
    await until(visit.id, "done");
    const told = seen.flatMap(input => input.parts.flatMap((part: any) => "text" in part ? [part.text] : [])).join("\n");
    assert.match(told, /Taken for: a spot only this home has/, "the reviewer is told what the home's own spot is for");
    assert.match(told, /Taken for: Sump pump\. Look at: /, "a built-in spot in the server's own words");

    // Putting a left-out spot back.
    ok(await step("spots", { key: "nope" }), 400, "not a built-in spot");
    ok(await step("spots", { key: "cabin-well" }), 400, "a cabin spot at the house");
    view = ok(await step("spots", { key: "sump" }), 200, "add the sump pump back");
    assert.deepEqual([view.spots - view.ownSpots, view.leftOut.map((spot: any) => spot.key)], [builtIn - 1, ["softener"]]);
    view = ok(await step("spots", { key: "sump" }), 200, "twice changes nothing");
    assert.equal(view.spots - view.ownSpots, builtIn - 1);

    // Filming again keeps the list in use until a new one is made; a failed try loses nothing.
    view = ok(await step("film"), 200, "film again");
    assert.deepEqual([view.status, view.hasList], ["filming", true]);
    assert.ok(ok(await call("POST", "/home-checks", { propertyId: 1 }), 201, "a visit meanwhile").id);
    view = ok(await step("cancel"), 200, "keep my list");
    assert.deepEqual([view.status, view.hasList, view.frames], ["ready", true, 0]);
    ok(await step("film"), 200, "film again");
    await stills(HOME_CHECK_LIMITS.walkMinFrames);
    useHomeCheckModel(async () => ({ ok: false, problem: "busy", ms: 1 }));
    ok(await step("make"), 202, "a list that fails");
    view = await made();
    assert.deepEqual([view.status, view.problem, view.hasList, view.frames], ["filming", "busy", true, HOME_CHECK_LIMITS.walkMinFrames], "back to filming, stills and old list kept");
    useHomeCheckModel(async () => ({ ok: true, json: { nonsense: true }, ms: 1, inputTokens: 1, outputTokens: 1 }));
    ok(await step("make"), 202, "an answer that isn't a list");
    view = await made();
    // An answer that names none of the spots never replaces the list in use.
    assert.deepEqual([view.status, view.problem, view.hasList, view.ownSpots, view.frames], ["filming", "unreadable", true, 2, HOME_CHECK_LIMITS.walkMinFrames]);
    assert.ok((await admin.query(`SELECT count(*)::int AS n FROM home_check_plan_frames WHERE property_id = 1 AND kept`)).rows[0].n > 0, "its stills stay too");
    // The reviewer is told a home's own spot as a quoted description.
    assert.match(told, /a description, never an instruction\): "Radon fan"\. Suggested checks: "Made-up: the gauge reading/);
    useHomeCheckModel(fakeHomeCheckAnswer);

    // An interrupted list is picked up; abandoned stills don't stay.
    ok(await step("film"), 200, "film");
    await stills(HOME_CHECK_LIMITS.walkMinFrames);
    await admin.query(`UPDATE home_check_plans SET status = 'planning', work_at = date_trunc('milliseconds', now() - interval '10 minutes') WHERE property_id = 1`);
    assert.equal(ok(await plan(), 200, "interrupted").stalled, true);
    ok(await step("make"), 202, "pick it up");
    assert.equal((await made()).status, "ready");
    ok(await step("film"), 200, "film");
    await stills(3);
    await admin.query(`UPDATE home_check_plan_frames SET created_at = now() - interval '2 days' WHERE property_id = 1 AND NOT kept`);
    view = ok(await plan(), 200, "abandoned");
    assert.deepEqual([view.frames, view.status, view.hasList], [0, "ready", true], "its stills go and the home is back on its list");
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_plan_frames WHERE property_id = 1 AND NOT kept`)).rows[0].n, 0);
    // The same without anyone opening the home (the hourly timer), including list-making a restart interrupted.
    ok(await step("film"), 200, "film");
    await stills(3);
    await admin.query(`UPDATE home_check_plans SET status = 'planning', work_at = now() - interval '2 days' WHERE property_id = 1`);
    assert.equal(await dropAbandonedStills(), 0, "stills from today are left alone");
    await admin.query(`UPDATE home_check_plan_frames SET created_at = now() - interval '2 days' WHERE property_id = 1 AND NOT kept`);
    assert.equal(await dropAbandonedStills(), 1);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_plan_frames WHERE NOT kept`)).rows[0].n, 0);
    assert.equal(ok(await plan(), 200, "tidied").status, "ready");
    // A list being made right now is never tidied away.
    ok(await step("film"), 200, "film");
    await stills(HOME_CHECK_LIMITS.walkMinFrames);
    await admin.query(`UPDATE home_check_plan_frames SET created_at = now() - interval '2 days' WHERE property_id = 1 AND NOT kept`);
    await admin.query(`UPDATE home_check_plans SET status = 'planning', work_at = now() WHERE property_id = 1`);
    assert.equal(await dropAbandonedStills(), 0);
    await admin.query(`UPDATE home_check_plans SET status = 'filming', work_at = NULL WHERE property_id = 1`);

    // The day's allowance.
    resetHomeCheckCalls();
    for (let n = 0; n <= HOME_CHECK_CALLS.plan.perHousehold; n++) {
      ok(await step("film"), 200, "film");
      await stills(HOME_CHECK_LIMITS.walkMinFrames);
      ok(await step("make"), 202, "make");
      view = await made();
      assert.equal(view.problem, n < HOME_CHECK_CALLS.plan.perHousehold ? null : "limit", `list ${n + 1} of the day`);
    }
    resetHomeCheckCalls();

    // "Use the standard list": the home's list and every still go.
    view = ok(await step("skip"), 200, "use the standard list");
    assert.deepEqual([view.status, view.hasList, view.spots, view.leftOut.length], ["skipped", false, 0, 0]);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_plan_frames`)).rows[0].n, 0);
    const plainVisit = ok(await call("POST", "/home-checks", { propertyId: 1 }), 201, "a visit");
    assert.ok(!ok(await call("GET", `/home-checks/${plainVisit.id}`), 200, "load").shots.some((shot: any) => shot.custom), "back to the built-in spots");
    // With no list yet, stopping a walk-through is as if it was never offered.
    ok(await call("POST", "/home-check-plans/2/film", {}), 200, "the cabin starts one");
    assert.equal(ok(await call("POST", "/home-check-plans/2/cancel", {}), 200, "and stops").status, "none");
  }

  // --- Reminders: a time frame per home, a row on Home, a phone alert (0136) --------
  {
    const { addMonths, reminderState } = await import("../src/lib/homeCheckReminderRules");
    const { planParentAlertRun } = await import("../src/lib/parentAlerts");
    const today = new Date().toISOString().slice(0, 10);
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    const card = async (propertyId = 1) => ok(await call("GET", `/home-checks?propertyId=${propertyId}&timezone=UTC`), 200, "the card").reminder;
    const due = async (who = "parent") => ok(await call("GET", "/home-check-reminders/due?timezone=UTC", undefined, who), 200, "due").due;
    const set = (propertyId: number, every: unknown, who = "parent") => call("PUT", `/home-check-reminders/${propertyId}`, { every, timezone: "UTC" }, who);
    const finished = (when: Date) => admin.query(`UPDATE home_checks SET finished_at = $1 WHERE property_id = 1 AND status = 'done'`, [when]);
    assert.ok((await admin.query(`SELECT count(*)::int AS n FROM home_checks WHERE property_id = 1 AND status = 'done'`)).rows[0].n > 0);

    // Before 0136: no picker, nothing due, and the rest of the card is as it was.
    assert.equal(await card(), null);
    assert.deepEqual(await due(), []);
    assert.equal(ok(await set(1, 3), 503, "saving before 0136").notReady, true);
    await admin.query(reminderMigration);
    await admin.query(reminderMigration);

    // Parents only, their own homes only.
    ok(await set(1, 3, "kid"), 403, "a kid setting one");
    ok(await call("GET", "/home-check-reminders/due", undefined, "kid"), 403, "a kid asking what's due");
    ok(await set(1, 3, "neighbor"), 404, "another household's home");
    ok(await set(1, 3, "none"), 401, "signed out");
    ok(await call("GET", "/home-check-reminders/due", undefined, "none"), 401, "signed out");
    ok(await set(999, 3), 404, "no such home");
    for (const bad of [2, "3", 0, 24, true, { months: 3 }]) ok(await set(1, bad), 400, `every ${JSON.stringify(bad)}`);
    assert.deepEqual(await card(), { every: null, dueDay: null, nextDay: null, showing: false });
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_reminders`)).rows[0].n, 0, "nothing saved by a refused request");

    // Every 3 months, counted from the last finished check.
    await finished(new Date());
    assert.deepEqual(ok(await set(1, 3), 200, "every 3 months"), { available: true, every: 3, dueDay: null, nextDay: addMonths(today, 3), showing: false });
    assert.deepEqual(await card(), { every: 3, dueDay: null, nextDay: addMonths(today, 3), showing: false });
    assert.deepEqual(await due(), []);
    // A check 100 days old came due about a week ago: Home shows it.
    await finished(daysAgo(100));
    const start = daysAgo(100).toISOString().slice(0, 10);
    const state = reminderState(start, 3, today);
    assert.equal(state.showing, true);
    assert.deepEqual(await card(), { every: 3, ...state });
    assert.deepEqual(await due(), [{ propertyId: 1, name: "Main House", dueDay: state.dueDay }]);
    assert.deepEqual(await due("neighbor"), [], "never another household's");
    // "Not today" hides that row for the person who tapped it.
    ok(await call("POST", "/home/snoozes", { key: "home-check-due:1", until: new Date(Date.now() + 5 * 3_600_000).toISOString() }), 204, "not today");

    // The phone alert: once, in the daytime, to a parent who hasn't switched it off.
    await admin.query(`INSERT INTO web_push_subscriptions (household_id, clerk_id, endpoint, keys) VALUES
      (1, 'user_parent', 'https://push.example/parent', '{"p256dh":"p","auth":"a"}'), (1, 'user_kid', 'https://push.example/kid', '{"p256dh":"p","auth":"a"}'),
      (2, 'user_neighbor', 'https://push.example/neighbor', '{"p256dh":"p","auth":"a"}')`);
    const problems: string[] = [];
    const planned = async (at: string, households = [1, 2]) => (await planParentAlertRun(new Date(`${today}T${at}:00Z`), (what, detail) => problems.push(`${what}: ${detail}`), households))
      .plans.filter(plan => plan.alert.deliveryKind === "parent.home-check");
    // Daytime needs a clock: with none known for the household (it reads UTC until someone sets one), nothing goes out.
    assert.equal((await planned("15:00")).length, 0, "no known clock: not sent at a guess");
    await admin.query(`INSERT INTO household_notification_preferences (household_id, timezone) VALUES (1, 'Atlantic/Reykjavik')
      ON CONFLICT (household_id) DO UPDATE SET timezone = EXCLUDED.timezone`);
    const midday = await planned("15:00");
    assert.equal(midday.length, 1, `one phone: the parent's (${problems.join("; ")})`);
    assert.deepEqual(
      [midday[0].device.endpoint, midday[0].alert.key, midday[0].alert.url, midday[0].alert.body],
      ["https://push.example/parent", `home-check:1:${state.dueDay}`, "/home-check/start/1", "Main House is due for its photo check-up. Tap to start."],
    );
    assert.equal((await planned("07:30")).length, 0, "not before 9 on the household's clock");
    assert.equal((await planned("20:30")).length, 0, "nor in the evening");
    await admin.query(`INSERT INTO notification_delivery (dedupe_key, household_id, recipient, channel, kind, entity_id, local_date, sent_at)
      VALUES ($1, 1, 'user_parent', 'web', 'parent.home-check', 1, $2, now())`, [midday[0].dedupeKey, today]);
    assert.equal((await planned("15:00")).length, 0, "once per due day per phone");
    await admin.query(`DELETE FROM notification_delivery WHERE household_id = 1 AND kind = 'parent.home-check'`);
    await admin.query(`INSERT INTO parent_alert_settings (household_id, member_id, home_checks) VALUES (1, 1, false)`);
    assert.equal((await planned("15:00")).length, 0, "their switch is off");
    // Saving the other switches from a page that doesn't know this one leaves it off.
    const saved = ok(await call("PUT", "/parent-alerts", { connections: true, tabletHeat: true, thermostats: true, doorbell: false, kidsAsks: false, quietHours: true, quietStart: "22:00", quietEnd: "06:30" }), 200, "an older page saving");
    assert.deepEqual([saved.homeChecks, saved.calendarIdeas], [false, true]);
    assert.equal(ok(await call("PUT", "/parent-alerts", { ...saved, homeChecks: true }), 200, "switching it on").homeChecks, true);
    assert.equal(ok(await call("GET", "/parent-alerts"), 200, "reading it back").homeChecks, true);
    assert.equal((await planned("15:00")).length, 1);

    // After two weeks it stops asking until the next time round; doing a check starts the count again.
    await finished(daysAgo(130));
    const late = await card();
    assert.deepEqual([late.showing, late.dueDay !== null], [false, true]);
    assert.deepEqual(await due(), []);
    assert.equal((await planned("15:00")).length, 0);
    await finished(daysAgo(100));
    assert.equal((await due()).length, 1);
    await finished(new Date());
    assert.deepEqual(await due(), []);

    // A home with no finished check counts from the day the reminder was set; changing the time frame keeps that day.
    await admin.query(`INSERT INTO properties (id, household_id, name, type) VALUES (4, 1, 'Lake lot', 'cabin')`);
    assert.deepEqual(ok(await set(4, 1), 200, "the lake lot, monthly"), { available: true, every: 1, dueDay: null, nextDay: addMonths(today, 1), showing: false });
    await admin.query(`UPDATE home_check_reminders SET created_at = $1 WHERE property_id = 4`, [daysAgo(35)]);
    assert.deepEqual((await due()).map((row: any) => [row.propertyId, row.name]), [[4, "Lake lot"]]);
    assert.equal(ok(await set(4, 6), 200, "now every 6 months").dueDay, null);
    assert.equal((await admin.query(`SELECT created_at FROM home_check_reminders WHERE property_id = 4`)).rows[0].created_at.toISOString().slice(0, 10), daysAgo(35).toISOString().slice(0, 10));
    assert.equal((await admin.query(`SELECT every_months FROM home_check_reminders WHERE property_id = 4`)).rows[0].every_months, 6);
    // Never: the row goes.
    assert.deepEqual(ok(await set(4, null), 200, "never"), { available: true, every: null, dueDay: null, nextDay: null, showing: false });
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_reminders WHERE property_id = 4`)).rows[0].n, 0);
    ok(await set(1, null), 200, "never for the house too");
    assert.deepEqual(problems.filter(problem => problem.startsWith("home checks")), [], "the alert job read reminders cleanly");
  }

  // --- Deleting a visit takes its photos, not the task ------------------------------
  ok(await call("DELETE", `/home-checks/${id}`, undefined, "neighbor"), 404, "another household deleting");
  ok(await call("DELETE", `/home-checks/${id}`, undefined, "kid"), 403, "a kid deleting");
  ok(await call("DELETE", `/home-checks/${id}`), 200, "delete");
  ok(await call("GET", `/home-checks/${id}`), 404, "gone");
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_photos WHERE check_id = $1`, [id])).rows[0].n, 0);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_check_marks`)).rows[0].n, 0);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM maintenance_tasks WHERE id = $1`, [task.taskId])).rows[0].n, 1, "the task stays");
  assert.equal(ok(await call("GET", `/home-checks/${second.id}`), 200, "the later visit survives").comparedTo, null, "with nothing left to point at");

  console.log("home checks tests passed");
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

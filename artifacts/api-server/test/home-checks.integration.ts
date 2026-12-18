// Home check end to end, through the real app (cookie sign-in,
// requireApprovedHousehold, routes/homeChecks.ts, lib/homeChecks.ts) with the
// model's made-up answers (HOME_CHECK_FAKE): who may use it, photo limits, the
// quick questions, the background review, a second visit compared with the
// first, findings into Maintenance exactly once, and deleting a visit.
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
  assert.deepEqual(ok(await call("GET", "/home-checks?propertyId=1"), 200, "overview before 0133"), { ready: false, modelReady: false, checks: [], activeId: null });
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

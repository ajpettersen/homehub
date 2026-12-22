// "Home today" over HTTP (routes/homeToday.ts, lib/kidHomeToday.ts) on real
// Postgres: before migration 0142 reads say nobody is home and changes answer
// 503; after it (applied twice: it's safe to rerun), only a parent changes it,
// only for a kid of the household, only for today on the caller's clock,
// yesterday's row doesn't count, the wall screen's read sees it, the Activity
// item is adults-only with the kid by id (never a name in its text fields),
// deleting the kid deletes the rows, and merging duplicate kids keeps one row
// a day.
//
// A throwaway schema copied from the database DATABASE_URL points at (tables,
// indexes and foreign keys, no rows), dropped at the end. Scopes are set by a
// test middleware (like test:anniversary): no sessions or cookies.
// Run: pnpm --filter @workspace/api-server run test:kid-home-today-routes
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
const schema = `kid_home_today_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0142_kid_home_today.sql"), "utf8");
const ZONE = "America/Chicago";
const todayIn = (zone: string, now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const isWeekday = (date: string) => [1, 2, 3, 4, 5].includes(new Date(`${date}T12:00:00Z`).getUTCDay());

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'kid_home_today'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text <> 'kid_home_today'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  // Household 1: AJ and Emily (parents), Holden (older) and Daphne (kids), a dog. Household 2: a neighbour and their kid.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Home today test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials, birth_date) VALUES
      (1, 1, 'AJ', 'parent', 'AJ', NULL), (2, 1, 'Emily', 'parent', 'E', NULL),
      (3, 1, 'Holden Pettersen', 'child', 'H', '2015-04-02'), (4, 1, 'Daphne', 'child', 'D', '2019-09-30'),
      (5, 1, 'Biscuit', 'pet', 'B', NULL),
      (10, 2, 'Neighbor', 'parent', 'N', NULL), (11, 2, 'Neighbor kid', 'child', 'K', NULL);
  `);

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  const { default: express } = await import("express");
  const { pool } = await import("@workspace/db");
  const { default: homeTodayRouter } = await import("../src/routes/homeToday");
  const { homeTodayIds, homeTodayNames } = await import("../src/lib/kidHomeToday");
  const { mergeMembers } = await import("../src/lib/memberMerge");
  closePool = () => pool.end();

  const base = { householdId: 1, clerkId: "user_test_home_today", propertyIds: [], isAdmin: false };
  const SCOPES: Record<string, unknown> = {
    parent: { ...base, role: "family", isAdmin: true, linkedFamilyMemberId: 1 },
    emily: { ...base, role: "family", linkedFamilyMemberId: 2 },
    // A kid's own account: a family account not linked to a parent record.
    kid: { ...base, role: "family", linkedFamilyMemberId: null },
    cleaner: { ...base, role: "cleaner", linkedFamilyMemberId: null },
    neighbor: { ...base, householdId: 2, role: "family", linkedFamilyMemberId: 10 },
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => undefined, warn: () => undefined, info: () => undefined };
    res.locals.homeHubScope = SCOPES[req.header("x-who") ?? "parent"];
    next();
  });
  app.use(homeTodayRouter);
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
  const get = (who = "parent", zone = ZONE) => expect("GET", `/home-today?timezone=${encodeURIComponent(zone)}`, who, 200);
  const set = (memberId: number | string, home: boolean, status = 200, who = "parent", zone: string | null = ZONE) =>
    expect("PUT", `/home-today/${memberId}`, who, status, { home, ...(zone ? { timezone: zone } : {}) });
  const today = todayIn(ZONE);

  // --- Before 0142: nobody is home, changes answer 503 -------------------------------------------------------
  const before = await get();
  assert.equal(before.ready, false);
  assert.equal(before.today, today);
  assert.equal(before.schoolDay, isWeekday(today), "no school calendar: weekdays are school days");
  assert.deepEqual(before.kids.map((kid: { id: string; home: boolean }) => [kid.id, kid.home]), [["3", false], ["4", false]], "kids only, oldest first");
  const early = await set(3, true, 503);
  assert.equal(early.code, "not_ready");
  assert.deepEqual(await homeTodayIds(1, today), { ids: [], ready: false }, "the wall screen's read works without the table");

  // --- 0142, twice ---------------------------------------------------------------------------------------------
  await admin.query(migration);
  await admin.query(migration);
  assert.equal((await get()).ready, true);

  // Who may change it: parents only (Harper's key acts as the owner: test:agent-auth).
  await set(3, true, 403, "kid");
  await set(3, true, 403, "cleaner");
  await expect("GET", `/home-today?timezone=${ZONE}`, "cleaner", 403);
  const kidView = await get("kid");
  assert.equal(kidView.canEdit, false, "a kid's account sees it, read only");
  assert.equal((await get()).canEdit, true);
  // Only a kid of this household.
  await set(1, true, 404);
  await set(5, true, 404, "parent");
  await set(11, true, 404, "parent");
  await set(3, true, 404, "neighbor");
  await set("abc", true, 400);
  // The caller's zone is needed (UTC would be tomorrow on a US evening), and home must be true or false.
  await set(3, true, 400, "parent", null);
  await set(3, true, 400, "parent", "Not/AZone");
  for (const notAPlace of ["UTC", "Etc/GMT-14", "+14:00"]) await set(3, true, 400, "parent", notAPlace);
  await expect("GET", "/home-today", "parent", 400);
  await expect("PUT", "/home-today/3", "parent", 400, { home: "yes", timezone: ZONE });
  assert.equal(Number((await admin.query(`SELECT count(*) AS n FROM kid_home_today`)).rows[0].n), 0, "nothing saved yet");

  // Holden is home today.
  const on = await set(3, true);
  assert.equal(on.changed, true);
  assert.deepEqual(on.kids.map((kid: { id: string; home: boolean }) => [kid.id, kid.home]), [["3", true], ["4", false]]);
  assert.equal((await set(3, true)).changed, false, "a second tap changes nothing");
  assert.deepEqual(await homeTodayIds(1, today), { ids: [3], ready: true });
  assert.deepEqual(await homeTodayNames(1, today), ["Holden"], "first names only, for Homie");
  assert.deepEqual(await homeTodayIds(2, today), { ids: [], ready: true }, "the neighbours see none of it");
  assert.deepEqual((await admin.query(`SELECT on_date::text AS d FROM kid_home_today`)).rows, [{ d: today }], "stored for the caller's today");
  // Calendar's one-tap "No school today" (a quick special date with no time on the school run): not a school
  // day, so the app doesn't offer the switch and the wall screen gets nobody (homeTodayCounts, test:kid-home-today).
  const { homeTodaySchoolDay } = await import("../src/lib/kidHomeToday");
  assert.equal((await get()).schoolDay, isWeekday(today));
  assert.equal(await homeTodaySchoolDay(1, ZONE, today), isWeekday(today));
  await admin.query(`INSERT INTO kiosk_departures (household_id, name, time, days, exceptions) VALUES (1, 'School bus', '07:55', 62, $1::jsonb)`,
    [JSON.stringify([{ date: today, time: null, quick: true }])]);
  assert.equal((await get()).schoolDay, false, "the one-tap No school today");
  assert.equal(await homeTodaySchoolDay(1, ZONE, today), false);
  await admin.query(`UPDATE kiosk_departures SET exceptions = $1::jsonb WHERE household_id = 1`, [JSON.stringify([{ date: today, time: "09:55", quick: true }])]);
  assert.equal((await get()).schoolDay, isWeekday(today), "a one-tap late start is still a school day");
  await admin.query(`DELETE FROM kiosk_departures WHERE household_id = 1`);

  // Tomorrow nobody is home: it ends at midnight.
  assert.deepEqual((await homeTodayIds(1, addDays(today, 1))).ids, []);
  // Another zone's today is its own: a screen on another clock reads its own date.
  const tokyo = todayIn("Asia/Tokyo");
  if (tokyo !== today) assert.deepEqual((await homeTodayIds(1, tokyo)).ids, []);

  // The Activity item: adults only, the kid by id, no name in the text fields, one row for repeated taps.
  const activity = (await admin.query(`SELECT kind, audience, subject_member_id, target, detail, count, link FROM household_activity WHERE household_id = 1`)).rows;
  assert.deepEqual(activity, [{ kind: "kid.home_today", audience: "adults", subject_member_id: 3, target: null, detail: "on", count: 1, link: "/kids" }]);

  // Yesterday's row (left from before) doesn't count today, and is pruned on the next change after two days.
  await admin.query(`INSERT INTO kid_home_today (household_id, family_member_id, on_date) VALUES (1, 4, $1), (1, 4, $2)`, [addDays(today, -1), addDays(today, -5)]);
  assert.deepEqual((await homeTodayIds(1, today)).ids, [3], "Daphne's yesterday doesn't make her home today");
  assert.equal((await get()).kids.find((kid: { id: string }) => kid.id === "4").home, false);

  // Taking it back.
  const off = await set(3, false);
  assert.equal(off.changed, true);
  assert.equal(off.kids.find((kid: { id: string }) => kid.id === "3").home, false);
  assert.equal((await set(3, false)).changed, false);
  assert.deepEqual((await admin.query(`SELECT family_member_id AS id, on_date::text AS d FROM kid_home_today ORDER BY on_date`)).rows,
    [{ id: 4, d: addDays(today, -1) }], "the five-day-old row went with the change; yesterday's stays (two days' slack)");
  assert.deepEqual((await admin.query(`SELECT detail FROM household_activity WHERE household_id = 1 ORDER BY id`)).rows.map(row => row.detail), ["on", "off"]);

  // Both kids, then one deleted: their rows go with them.
  await set(3, true, 200, "emily");
  await set(4, true);
  assert.deepEqual((await homeTodayIds(1, today)).ids, [3, 4]);
  assert.deepEqual(await homeTodayNames(1, today), ["Holden", "Daphne"], "oldest first");
  await admin.query(`DELETE FROM family_members WHERE id = 4`);
  assert.deepEqual((await homeTodayIds(1, today)).ids, [3]);
  assert.equal(Number((await admin.query(`SELECT count(*) AS n FROM kid_home_today WHERE family_member_id = 4`)).rows[0].n), 0);

  // Merging duplicate kids: one row a day on the kept copy.
  await admin.query(`INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES (6, 1, 'Holden', 'child', 'H')`);
  await admin.query(`INSERT INTO kid_home_today (household_id, family_member_id, on_date) VALUES (1, 6, $1), (1, 6, $2)`, [today, addDays(today, -1)]);
  const merged = await mergeMembers(1, 3, 6);
  assert.equal(merged.status, "ok", JSON.stringify(merged));
  assert.deepEqual((await admin.query(`SELECT family_member_id AS id, on_date::text AS d FROM kid_home_today WHERE family_member_id IN (3, 6) ORDER BY on_date`)).rows,
    [{ id: 3, d: addDays(today, -1) }, { id: 3, d: today }]);

  console.log("kid home today routes: ok");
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

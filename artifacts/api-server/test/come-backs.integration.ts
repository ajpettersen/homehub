// Home → For you, the Archive and coming back, through the real app (cookie
// sign-in, routes/activity.ts, routes/homeSnoozes.ts) plus the minute loop's
// come-back pass (runComeBacks in lib/parentAlerts.ts): read means archived,
// "Needs a look" too; each parent's own read state; adults-only items and
// cleaners; a thermostat alert and the hot tablet coming back on their
// intervals and stopping when they end; a kid's ask coming back the next
// morning; Home's own rows read until the next 9 AM. Migration 0153 is
// applied late, so everything before it runs without it.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// Run: pnpm --filter @workspace/api-server run test:come-backs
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
const schema = `come_backs_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0153_home_item_returns.sql"), "utf8");

// A zone where it's about noon right now, so "9 AM today" has passed and quiet hours are far off.
const utcHour = new Date().getUTCHours();
const offset = ((12 - utcHour + 36) % 24) - 12; // -12..+11
const ZONE = offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'home_item_returns'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text <> 'home_item_returns'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }

  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Come back test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'AJ', 'parent', 'A'), (2, 1, 'Emily', 'parent', 'E'), (3, 1, 'Holden', 'child', 'H'), (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_aj', 1, 'family', true, 1), ('user_emily', 1, 'family', false, 2), ('user_kid', 1, 'family', false, 3),
      ('user_cleaner', 1, 'cleaner', false, NULL), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_aj', 'aj@come-back-test.example'), ('user_emily', 'emily@come-back-test.example'), ('user_kid', 'kid@come-back-test.example'),
      ('user_cleaner', 'cleaner@come-back-test.example'), ('user_neighbor', 'n@come-back-test.example');
  `);
  await admin.query(
    `INSERT INTO parent_alert_settings (household_id, member_id, timezone) VALUES (1, 1, $1), (1, 2, $1)`,
    [ZONE],
  );
  const tokens: Record<string, string> = {};
  for (const who of ["aj", "emily", "kid", "cleaner", "neighbor"]) {
    tokens[who] = crypto.randomBytes(32).toString("base64url");
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(tokens[who]).digest("hex"), `user_${who}`],
    );
  }

  // What's going on: a kid's grocery ask from yesterday, the cabin cold for 5 hours, the tablet hot
  // for 3, and some ordinary news.
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
  const yesterday = minutesAgo(26 * 60);
  const ask = (await admin.query(
    `INSERT INTO grocery_requests (household_id, member_id, text, status, created_at) VALUES (1, 3, 'Takis', 'pending', $1) RETURNING id`, [yesterday],
  )).rows[0].id as number;
  const thermoAlert = (await admin.query(
    `INSERT INTO thermostat_alerts (household_id, thermostat_key, kind, name, place, temperature_f, limit_f, started_at)
     VALUES (1, 'kmain_kmain_kmain_main', 'low', 'Main floor', 'Cabin', 51, 55, $1) RETURNING id`, [minutesAgo(300)],
  )).rows[0].id as number;
  const tabletStarted = minutesAgo(180);
  await admin.query(`INSERT INTO kiosk_tablet_battery (household_id, temperature_f, alert_started_at, reported_at) VALUES (1, 116, $1, now())`, [tabletStarted]);
  const activity = async (kind: string, at: Date, extra: { actor?: number | null; target?: string | null; audience?: string } = {}) =>
    (await admin.query(
      `INSERT INTO household_activity (household_id, kind, actor_member_id, actor_label, target, audience, created_at, updated_at)
       VALUES (1, $1, $2, $3, $4, $5, $6, $6) RETURNING id`,
      [kind, extra.actor ?? null, extra.actor ? null : "HomeHub", extra.target ?? null, extra.audience ?? "adults", at],
    )).rows[0].id as number;
  const askRow = await activity("request.grocery", yesterday, { actor: 3, target: "Takis" });
  const coldRow = await activity("thermostat.low", minutesAgo(300), { target: "Cabin · Main floor" });
  const hotRow = await activity("tablet.hot", tabletStarted);
  // Done at the wall screen (no account), so it is news to everyone, the kid too.
  const choreRow = await activity("chore.done", minutesAgo(10), { actor: null, target: "Feed the dog", audience: "everyone" });

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.COME_BACKS_TEST_LOG ?? "silent";
  delete process.env.HOMEHUB_AGENT_API_KEY;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { runComeBacks } = await import("../src/lib/parentAlerts");
  const { noteThermostatCheck } = await import("../src/lib/thermostatAlerts");
  const { nextDailyComeBack } = await import("../src/lib/comeBackRules");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const call = async (method: string, url: string, body?: unknown, who = "aj") => {
    const headers: Record<string, string> = { cookie: `homehub_session=${tokens[who]}` };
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
  const tz = `timezone=${encodeURIComponent(ZONE)}`;
  const home = async (who = "aj") => ok(await call("GET", `/activity?${tz}`, undefined, who), 200, `${who}'s Home`).items as any[];
  const archivePage = async (who = "aj") => ok(await call("GET", `/activity/history?${tz}`, undefined, who), 200, `${who}'s Archive`);
  // The Archive's first page: "Still happening" first, then the rest.
  const archive = async (who = "aj") => { const page = await archivePage(who); return [...page.stillHappening, ...page.items] as any[]; };
  const ids = (items: any[]) => items.map(item => Number(item.id)).sort((a, b) => a - b);
  const byId = (items: any[], id: number) => items.find(item => Number(item.id) === id);

  // --- Before 0153: Home works, nothing comes back on a timer --------------------
  let items = await home();
  assert.deepEqual(ids(items), [askRow, coldRow, hotRow, choreRow].sort((a, b) => a - b), "nothing read yet: everything on Home");
  assert.equal(byId(items, coldRow).pushTag, `thermo-${thermoAlert}`, "the thermostat row carries its push's tag");
  assert.equal(byId(items, hotRow).pushTag, "tablet-heat");
  assert.equal(byId(items, askRow).pushTag, "kids-grocery");
  assert.equal(byId(items, choreRow).pushTag, null, "ordinary news has no push");
  assert.equal(byId(items, coldRow).needsAction, true);
  assert.equal(await runComeBacks(new Date()), 0, "before 0153: the pass does nothing");
  // Nothing can come back on a timer yet, so reading a thermostat alert or the hot tablet doesn't archive it.
  ok(await call("POST", "/activity/read", {}), 200, "AJ reads everything before 0153");
  assert.deepEqual(ids(await home()), [coldRow, hotRow].sort((a, b) => a - b), "before 0153: the cold cabin and the hot tablet stay on Home");
  assert.equal(byId(await archive(), choreRow).pushTag, null);
  await admin.query(migration);
  await admin.query(migration); // safe to run twice

  // --- Who sees what ---------------------------------------------------------------
  const kid = await home("kid");
  assert.deepEqual(ids(kid), [choreRow], "a kid's account: everyday news only, never the adults' alerts");
  ok(await call("GET", "/activity", undefined, "cleaner"), 403, "cleaners see nothing");
  ok(await call("GET", "/activity/history", undefined, "cleaner"), 403, "nor the Archive");
  assert.deepEqual(await home("neighbor"), [], "another household sees none of it");

  // --- Read means archived, "Needs a look" too, per parent ---------------------------
  ok(await call("POST", "/activity/read", {}), 200, "AJ reads everything (Mark all read)");
  assert.deepEqual(await home(), [], "AJ: Home is empty, even though the cabin is still cold");
  assert.deepEqual(ids(await home("emily")), [askRow, coldRow, hotRow, choreRow].sort((a, b) => a - b), "Emily hasn't read them: still on hers");
  let past = await archive();
  assert.deepEqual(ids(past), [askRow, coldRow, hotRow, choreRow].sort((a, b) => a - b), "all in AJ's Archive");
  assert.deepEqual(past.filter(item => item.needsAction).map(item => Number(item.id)).sort((a, b) => a - b), [askRow, coldRow, hotRow].sort((a, b) => a - b), "the Archive marks what's still happening");
  assert.ok(past.every(item => item.unread === false), "read");
  const page = await archivePage();
  assert.deepEqual(ids(page.stillHappening), [askRow, coldRow, hotRow].sort((a, b) => a - b), "what's still going on is its own group at the top");
  assert.deepEqual(ids(page.items), [choreRow], "and not listed twice");
  assert.equal(ok(await call("GET", `/activity?${tz}`), 200).stillHappening, 3, "Home's caught-up line: 3 still happening");
  assert.equal(ok(await call("GET", `/activity?${tz}`, undefined, "emily"), 200).stillHappening, 0, "nothing of Emily's is read yet");
  const kidPage = await archivePage("kid");
  assert.deepEqual(kidPage.stillHappening, [], "a kid's Archive: no adults-only things");
  assert.equal(ok(await call("GET", `/activity?${tz}`, undefined, "kid"), 200).stillHappening, 0);
  const older = ok(await call("GET", `/activity/history?${tz}&before=${encodeURIComponent(page.next ?? "eyJ9")}`), page.next ? 200 : 400);
  if (page.next) assert.equal(older.stillHappening, undefined, "only the first page carries the group");

  // Checking one off is the same as reading it.
  ok(await call("POST", `/activity/${coldRow}/read`, undefined, "emily"), 200, "Emily checks off the cold cabin");
  assert.equal(byId(await home("emily"), coldRow), undefined, "gone from her Home");
  assert.ok(byId(await home("emily"), askRow), "the rest stays");

  // --- Coming back: the thermostat after 4 hours, the tablet after 1, per parent -----
  // Two servers at once (a deploy's overlap): each come-back is written and counted once.
  // Just started: thermostat repeats wait for the first thermostat check (a real reading); the tablet doesn't.
  assert.equal(await runComeBacks(new Date()), 2, "after a restart: only the hot tablet comes back yet");
  noteThermostatCheck(Date.now());
  const both = await Promise.all([runComeBacks(new Date()), runComeBacks(new Date())]);
  assert.equal(both[0] + both[1], 2, "the thermostat checked: the cold cabin comes back to both parents, once");
  const kept = (await admin.query(`SELECT reading_f FROM home_item_returns WHERE item_key = $1`, [`thermo:${thermoAlert}`])).rows;
  assert.deepEqual(kept.map(row => row.reading_f), [51, 51], "no reading in the cache: the alert's own is kept for the 5° rule");
  const returns = (await admin.query(`SELECT clerk_id, item_key FROM home_item_returns ORDER BY clerk_id, item_key`)).rows;
  assert.deepEqual(returns.map(row => `${row.clerk_id} ${row.item_key}`), [
    `user_aj tablet:${tabletStarted.getTime()}`, `user_aj thermo:${thermoAlert}`,
    `user_emily tablet:${tabletStarted.getTime()}`, `user_emily thermo:${thermoAlert}`,
  ], "only parents with a sign-in, never the kid or cleaner");
  assert.equal(await runComeBacks(new Date()), 0, "not again straight away");
  items = await home();
  assert.deepEqual(ids(items), [coldRow, hotRow].sort((a, b) => a - b), "back on AJ's Home");
  assert.equal(byId(items, coldRow).cameBack, true);
  assert.equal(byId(items, coldRow).unread, true);
  assert.ok(Date.parse(byId(items, coldRow).noticedAt) > Date.parse(byId(items, coldRow).at), "counted from when it came back");
  assert.ok(byId(await home("emily"), coldRow), "and on Emily's, though she'd checked it off");
  assert.deepEqual(ids(await home("kid")), [choreRow], "never on a kid's");

  // Read again: archived again, until the next come-back.
  ok(await call("POST", `/activity/${coldRow}/read`), 200, "AJ checks it off");
  assert.deepEqual(ids(await home()), [hotRow], "the tablet's come-back is still unread");
  await admin.query(`UPDATE home_item_returns SET came_back_at = now() - interval '4 hours 1 minute' WHERE item_key = $1 AND clerk_id = 'user_aj'`, [`thermo:${thermoAlert}`]);
  assert.equal(await runComeBacks(new Date()), 1, "four more hours: back once more for AJ");
  assert.ok(byId(await home(), coldRow), "back on Home");

  // A reading bouncing around the limit (or alerts switched off a while) doesn't reset its clock.
  await admin.query(`INSERT INTO thermostat_settings (household_id, thermostat_key, alerts_enabled) VALUES (1, 'kmain_kmain_kmain_main', false)`);
  assert.equal(await runComeBacks(new Date()), 0);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_item_returns WHERE item_key = $1`, [`thermo:${thermoAlert}`])).rows[0].n, 2, "not happening right now, but not cleared: its come-backs are kept");
  await admin.query(`DELETE FROM thermostat_settings`);
  assert.equal(await runComeBacks(new Date()), 0, "happening again: not back straight away");

  // A tablet that stops reporting while hot doesn't come back every hour.
  await admin.query(`UPDATE home_item_returns SET came_back_at = now() - interval '2 hours' WHERE item_key LIKE 'tablet:%'`);
  await admin.query(`UPDATE kiosk_tablet_battery SET reported_at = now() - interval '1 hour'`);
  assert.equal(await runComeBacks(new Date()), 0, "no report for an hour: no repeat");
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_item_returns WHERE item_key LIKE 'tablet:%'`)).rows[0].n, 2, "still raised: kept");
  await admin.query(`UPDATE kiosk_tablet_battery SET reported_at = now()`);
  assert.equal(await runComeBacks(new Date()), 2, "reporting again, still hot: back to both");

  // --- When it ends it stops coming back and stays in the Archive -------------------
  await admin.query(`UPDATE thermostat_alerts SET cleared_at = now() WHERE id = $1`, [thermoAlert]);
  await runComeBacks(new Date());
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_item_returns WHERE item_key LIKE 'thermo:%'`)).rows[0].n, 0, "its come-backs are forgotten");
  assert.equal(byId(await home(), coldRow), undefined, "over: off Home, even unread");
  assert.equal(byId(await home("emily"), coldRow), undefined);
  past = await archive();
  assert.equal(byId(past, coldRow).needsAction, false, "in the Archive, no longer still happening");
  assert.equal(byId(past, coldRow).pushTag, null, "opening a finished row closes no push");
  await admin.query(`UPDATE kiosk_tablet_battery SET alert_started_at = NULL, alert_cleared_at = now()`);
  await runComeBacks(new Date());
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM home_item_returns`)).rows[0].n, 0, "the tablet cooled down: nothing left");
  assert.equal(byId(await home(), hotRow), undefined);

  // --- A kid's ask: back each morning at 9 on the parent's clock -------------------
  // AJ read everything just now, after today's 9 AM: it waits for tomorrow's.
  assert.equal(byId(await home(), askRow), undefined, "read after this morning's 9 AM: archived");
  // Had AJ last read it before 9 this morning, it's back.
  await admin.query(`UPDATE household_activity_reads SET read_at = now() - interval '4 hours' WHERE clerk_id = 'user_aj'`);
  await admin.query(`DELETE FROM household_activity_item_reads WHERE clerk_id = 'user_aj'`);
  items = await home();
  assert.ok(byId(items, askRow), "back on Home this morning");
  assert.equal(byId(items, askRow).cameBack, true);
  assert.equal(byId(items, askRow).needsAction, true);
  await admin.query(`UPDATE grocery_requests SET status = 'approved', decided_at = now() WHERE id = $1`, [ask]);
  assert.equal(byId(await home(), askRow), undefined, "approved: gone, read or not");
  assert.equal(byId(await archive(), askRow).needsAction, false);
  assert.equal(byId(await archive(), askRow).pushTag, null, "an answered ask doesn't close today's kids' push");

  // --- A grocery ask said at the wall screen with no name, later moved to a kid -----
  const wallAsk = (await admin.query(
    `INSERT INTO grocery_requests (household_id, member_id, text, status) VALUES (1, NULL, 'Popcorn', 'pending') RETURNING id`,
  )).rows[0].id as number;
  const wallRow = (await admin.query(
    `INSERT INTO household_activity (household_id, kind, actor_member_id, actor_label, target, audience) VALUES (1, 'request.grocery', NULL, 'Wall screen', 'Popcorn', 'adults') RETURNING id`,
  )).rows[0].id as number;
  items = await home();
  assert.equal(byId(items, wallRow)?.needsAction, true, "a nameless ask is on Home, waiting");
  await admin.query(`UPDATE grocery_requests SET member_id = 3 WHERE id = $1`, [wallAsk]);
  // 0135 (how an asker was known) may not be on the database this copied; it's safe to run twice.
  await admin.query(await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0135_voice_asker_marks.sql"), "utf8"));
  await admin.query(`INSERT INTO voice_asker_marks (household_id, grocery_request_id, source) VALUES (1, $1, 'answer')`, [wallAsk]);
  assert.equal(byId(await home(), wallRow)?.needsAction, true, "moved to Holden by \"Who's asking?\": still waiting");
  await admin.query(`UPDATE grocery_requests SET status = 'declined', decided_at = now() WHERE id = $1`, [wallAsk]);
  assert.equal(byId(await home(), wallRow), undefined, "declined: in the Archive");

  // --- Home's own rows (overdue maintenance, a home check): read until the next 9 AM --
  ok(await call("POST", "/home/snoozes", { key: "maintenance-overdue", read: true, timezone: ZONE }), 204, "read the overdue row");
  const snoozes = ok(await call("GET", "/home/snoozes"), 200, "snoozes");
  const until = Date.parse(snoozes.snoozed.find((row: any) => row.key === "maintenance-overdue").until);
  const expected = nextDailyComeBack(Date.now(), { quietHours: true, quietStart: "22:00", quietEnd: "06:30" }, ZONE);
  assert.ok(Math.abs(until - expected) < 60_000, "hidden until tomorrow's 9 AM on AJ's clock");
  assert.ok(until - Date.now() > 12 * 60 * 60_000 && until - Date.now() < 24 * 60 * 60_000, "about a day away (it's about noon there)");
  assert.equal(ok(await call("GET", "/home/snoozes", undefined, "emily"), 200, "Emily's").snoozed.length, 0, "per person");
  ok(await call("POST", "/home/snoozes", { key: "maintenance-overdue", until: new Date(Date.now() + 60 * 60_000).toISOString() }), 204, "the old Not today still works");
  ok(await call("POST", "/home/snoozes", { key: `activity:${coldRow}`, read: true, timezone: ZONE }), 400, "read: true is for Home's own rows only");
  ok(await call("POST", "/home/snoozes", { key: "home-check-due:4", read: true, timezone: ZONE }), 204, "a home due for its check");

  console.log("come-backs integration tests passed");
} catch (err) {
  failed = true;
  throw err;
} finally {
  if (server) await new Promise(resolve => server!.close(resolve));
  if (closePool) await closePool().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
  await admin.end();
  if (failed) process.exitCode = 1;
}

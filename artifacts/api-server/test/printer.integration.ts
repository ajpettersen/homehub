// The 3D printer through the real app (routes/printer.ts, kioskPrinter.ts,
// printerRelayDevice.ts, lib/printerStore.ts): before and after migration
// 0158, who may connect and see it, that the access code goes only to the
// household's own paired tablet app, a print followed to its one alert and one
// pop-up, a refused code, and households kept apart.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), with migration 0158
// applied to it, dropped at the end. No printer, no network but this machine.
// Run: pnpm --filter @workspace/api-server run test:printer-routes
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { mock } from "node:test";
import type PgModule from "pg";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `printer_test_${crypto.randomUUID().replaceAll("-", "")}`;
const PAIRING_KEY = crypto.randomBytes(24).toString("hex");
const CODE = "a1b2c3d4";
const SERIAL = "01P00TEST000001";
const ADDRESS = "192.168.50.61";
const PRINT = "secret birthday present";
const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0158_bambu_printer.sql"), "utf8");
const MINE = new Set(["printer_connections", "printer_status"]);

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    if (MINE.has(tablename)) continue;
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    if (!MINE.has(fk.tbl)) await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  await admin.query(`ALTER TABLE parent_alert_settings DROP COLUMN IF EXISTS printer`);

  // Household 1: an owner, a parent who isn't an admin, a kid with a sign-in, a cleaner. Household 2: next door.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Printer test'), (2, 'Next door');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'Owner', 'parent', 'O'), (2, 1, 'Parent', 'parent', 'P'), (3, 1, 'Kid', 'child', 'K'), (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Main House'), (3, 2, 'Next door');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id, allowed_property_id) VALUES
      ('user_owner', 1, 'family', true, 1, NULL), ('user_parent', 1, 'family', false, 2, NULL), ('user_kid', 1, 'family', false, 3, NULL),
      ('user_cleaner', 1, 'cleaner', false, NULL, 1), ('user_neighbor', 2, 'family', true, 10, NULL);
    INSERT INTO user_credentials (clerk_id, email) SELECT clerk_id, clerk_id || '@printer-test.example' FROM user_profiles;
    INSERT INTO kiosk_screens (id, household_id, name, role) VALUES
      ('home_screen_0000000001', 1, 'Kitchen', 'home'), ('gym_screen_00000000001', 1, 'Gym', 'workout');
  `);
  const sessions: Record<string, string> = {};
  for (const who of ["owner", "parent", "kid", "cleaner", "neighbor"]) {
    sessions[who] = crypto.randomBytes(32).toString("base64url");
    await admin.query(`INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [sha256(sessions[who]), `user_${who}`]);
  }

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.PRINTER_TEST_LOG ?? "silent";
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { createKioskCookieValue, KIOSK_COOKIE_NAME } = await import("../src/lib/kioskAccess");
  const { newRelayToken } = await import("../src/lib/sonosRelayCodes");
  const { resetPrinterRelayForTests } = await import("../src/lib/printerRelay");
  const { printerAlerts, printerStatus } = await import("../src/lib/printerStore");
  const { readParentAlertPrefs, saveParentAlertPrefs } = await import("../src/lib/parentAlerts");
  const { DEFAULT_PARENT_ALERT_PREFS } = await import("../src/lib/parentAlertRules");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const tokens = { tablet: newRelayToken(), second: newRelayToken(), theirs: newRelayToken() };
  const pairRelays = async () => {
    for (const [name, household] of [["tablet", 1], ["second", 1], ["theirs", 2]] as const) {
      await admin.query(`INSERT INTO sonos_relays (household_id, name, created_by, token_hash, paired_at) VALUES ($1, $2, 'test', $3, now())`, [household, name, sha256(tokens[name])]);
    }
  };

  /** Everything any answer but the tablet's ever said, to look for the code in at the end. */
  let heard = "";
  const call = async (method: string, url: string, who: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    const relay = who in tokens;
    if (relay) headers.authorization = `Bearer ${tokens[who as keyof typeof tokens]}`;
    else if (who === "home") headers.cookie = `${KIOSK_COOKIE_NAME}=${createKioskCookieValue(PAIRING_KEY, "home_screen_0000000001")}`;
    else if (who === "gym") headers.cookie = `${KIOSK_COOKIE_NAME}=${createKioskCookieValue(PAIRING_KEY, "gym_screen_00000000001")}`;
    else if (who !== "none") headers.cookie = `homehub_session=${sessions[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!relay) heard += text;
    let parsed: any = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed };
  };
  const expect = async (method: string, url: string, who: string, status: number, body?: unknown) => {
    const result = await call(method, url, who, body);
    assert.equal(result.status, status, `${method} ${url} as ${who}: ${result.status} ${JSON.stringify(result.body)}`);
    return result.body;
  };
  /** The tablet's ask, without its 5-second gap. */
  const tablet = async (body: unknown, who: keyof typeof tokens = "tablet", status = 200, keepLease = true) => {
    if (!keepLease) resetPrinterRelayForTests();
    await gap();
    return expect("POST", "/relay/printer", who, status, body);
  };
  // The gap is in memory by relay: the clock is moved instead of waiting.
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const gap = async () => { mock.timers.setTime(Date.now() + 6_000); };

  // ── before 0158: nothing breaks, nothing is promised ──
  await pairRelays();
  assert.deepEqual(await expect("GET", "/printer/connection", "owner", 200), { available: false, canManage: true, connected: false });
  assert.deepEqual(await expect("GET", "/printer/status", "owner", 200), { card: null });
  assert.deepEqual(await expect("GET", "/kiosk/printer", "home", 200), { finished: null });
  await expect("POST", "/printer/connection", "owner", 503, { code: CODE });
  await expect("DELETE", "/printer/connection", "owner", 200);
  assert.deepEqual(await tablet({}), { version: null, printer: null, everyMs: 60_000 });
  assert.deepEqual(await printerAlerts([1], Date.now()), []);
  assert.equal((await readParentAlertPrefs(1, 2)).prefs.printer, true);
  await saveParentAlertPrefs(1, 2, { ...DEFAULT_PARENT_ALERT_PREFS, tabletHeat: false, printer: false });
  assert.equal((await readParentAlertPrefs(1, 2)).prefs.tabletHeat, false, "the other switches still save");

  await admin.query(migration);
  await admin.query(migration);
  assert.equal((await readParentAlertPrefs(1, 2)).prefs.printer, true, "on by default");
  await saveParentAlertPrefs(1, 2, { ...DEFAULT_PARENT_ALERT_PREFS, printer: false });
  assert.equal((await readParentAlertPrefs(1, 2)).prefs.printer, false);

  // ── who may ──
  for (const who of ["parent", "kid", "cleaner"]) {
    await expect("POST", "/printer/connection", who, 403, { code: CODE });
    await expect("DELETE", "/printer/connection", who, 403);
  }
  for (const who of ["kid", "cleaner"]) {
    await expect("GET", "/printer/connection", who, 403);
    await expect("GET", "/printer/status", who, 403);
  }
  for (const who of ["none", "home", "gym"]) for (const url of ["/printer/connection", "/printer/status"]) await expect("GET", url, who, 401);
  await expect("GET", "/kiosk/printer", "gym", 403);
  await expect("GET", "/kiosk/printer", "none", 401);
  await expect("POST", "/kiosk/printer", "home", 401, {});
  for (const who of ["owner", "home", "none"]) await expect("POST", "/relay/printer", who, 401, {});

  // ── connecting ──
  assert.match((await expect("POST", "/printer/connection", "owner", 400, { code: "00000000" })).error, /zeros/);
  await expect("POST", "/printer/connection", "owner", 400, { code: "no" });
  await expect("POST", "/printer/connection", "owner", 400, { code: CODE, address: "8.8.8.8" });
  await expect("POST", "/printer/connection", "owner", 200, { code: CODE, address: ADDRESS });
  const row = (await admin.query(`SELECT * FROM printer_connections`)).rows;
  assert.equal(row.length, 1);
  assert.ok(!JSON.stringify(row).includes(CODE) && !JSON.stringify(row).includes(ADDRESS), "sealed");
  const seen = await expect("GET", "/printer/connection", "parent", 200);
  assert.deepEqual(seen, { available: true, canManage: false, connected: true, tablet: "ready", status: "looking", hasAddress: true });
  assert.equal((await expect("GET", "/printer/connection", "neighbor", 200)).connected, false);

  // ── the code goes to this household's tablet, once per code, to one tablet at a time ──
  const given = await tablet({});
  assert.deepEqual(given.printer, { code: CODE, serial: null, address: ADDRESS });
  const have = given.version as string;
  await expect("POST", "/relay/printer", "tablet", 429, {});
  assert.deepEqual(await tablet({}, "second"), { version: null, printer: null, everyMs: 60_000 });
  assert.deepEqual(await tablet({}, "theirs"), { version: null, printer: null, everyMs: 60_000 });
  await tablet({ have, status: { link: "sudo" } }, "tablet", 400);
  await tablet({ have, status: { link: "ok", serial: SERIAL, state: "finished", name: PRINT } }, "theirs");
  assert.equal(await printerStatus(2), null, "a report about another household's code is dropped");

  // ── a print, followed: found finished says nothing; seen going, it's done once ──
  const report = (state: string, more: object = {}) => tablet({ have, status: { link: "ok", serial: SERIAL, state, ...more } });
  const quiet = async (why: string) => {
    assert.deepEqual(await printerAlerts([1, 2], Date.now()), [], why);
    assert.deepEqual(await expect("GET", "/kiosk/printer", "home", 200), { finished: null }, why);
  };
  assert.deepEqual(await report("finished"), { version: have, everyMs: 30_000 }, "the code isn't sent twice");
  await quiet("it was already done when HomeHub connected");
  await report("printing", { percent: 25, minutesLeft: 90, layer: 2, layers: 80, name: PRINT, job: "0123456789abcdef" });
  await quiet("printing");
  const { card } = await expect("GET", "/printer/status", "parent", 200);
  assert.equal(card.name, PRINT);
  assert.equal(card.percent, 25);
  assert.equal(card.minutesLeft, 90);
  assert.deepEqual(await expect("GET", "/printer/status", "neighbor", 200), { card: null });
  assert.equal((await expect("GET", "/printer/connection", "owner", 200)).status, "connected");
  await report("help", { problem: "filament", percent: 40, job: "0123456789abcdef" });
  const [help] = await printerAlerts([1, 2], Date.now());
  assert.equal(help.deliveryKind, "parent.printer-help");
  await report("printing", { percent: 41, job: "0123456789abcdef" });
  // The tablet restarts and HomeHub's memory is gone: the same print.
  const again = await tablet({}, "tablet", 200, false);
  assert.deepEqual(again.printer, { code: CODE, serial: SERIAL, address: ADDRESS }, "and it's told which printer is this household's");
  await report("printing", { percent: 60, job: "0123456789abcdef" });
  await report("finished", { job: "0123456789abcdef" });
  const [done, ...others] = await printerAlerts([1, 2], Date.now());
  assert.equal(others.length, 0);
  assert.equal(done.deliveryKind, "parent.printer-done");
  assert.equal(done.householdId, 1);
  assert.ok(!JSON.stringify([done, help]).includes(PRINT), "no print name in a push");
  const popup = await expect("GET", "/kiosk/printer", "home", 200);
  assert.deepEqual(Object.keys(popup), ["finished"]);
  assert.deepEqual(Object.keys(popup.finished), ["id"]);
  assert.match(popup.finished.id, /^[A-Za-z0-9_-]{16}$/);
  await tablet({ have, status: { link: "unreachable" } });
  await report("finished", { job: "0123456789abcdef" });
  await report("idle");
  await report("finished", { job: "0123456789abcdef" });
  assert.deepEqual((await printerAlerts([1], Date.now())).map(alert => alert.key), [done.key], "the same key, so no phone hears it twice");
  assert.deepEqual(await expect("GET", "/kiosk/printer", "home", 200), popup, "and the same pop-up");
  assert.deepEqual(await expect("GET", "/printer/status", "parent", 200), { card: null }, "done: the card goes");
  mock.timers.setTime(Date.now() + 11 * 60_000);
  assert.deepEqual(await expect("GET", "/kiosk/printer", "home", 200), { finished: null });

  // ── another printer's certificate, a refused code, a new code ──
  await tablet({ have, status: { link: "ok", serial: "01P00TEST000002", state: "printing" } });
  assert.equal((await expect("GET", "/printer/connection", "owner", 200)).status, "certificate");
  assert.equal((await tablet({ have, status: { link: "code_refused" } })).version, null, "never handed out again");
  assert.equal((await tablet({}, "tablet", 200, false)).printer, null, "nor to a tablet that starts over");
  assert.equal((await expect("GET", "/printer/connection", "owner", 200)).status, "code_refused");
  const health = await expect("GET", "/connections/health", "owner", 200);
  assert.ok(JSON.stringify(health).includes('"printer"'), "parents are told");
  await expect("POST", "/printer/connection", "owner", 200, { code: "e5f6a7b8" });
  assert.ok(!JSON.stringify(await expect("GET", "/connections/health", "owner", 200)).includes('"printer"'));
  await tablet({ have, status: { link: "code_refused" } });
  const fresh = await tablet({});
  assert.deepEqual(fresh.printer, { code: "e5f6a7b8", serial: null, address: null }, "a late word about the old code doesn't touch the new one");
  assert.equal(await printerStatus(1), null);

  // ── a sealed row copied to another household doesn't open ──
  await admin.query(`INSERT INTO printer_connections (household_id, encrypted_login, version) SELECT 2, encrypted_login, version FROM printer_connections WHERE household_id = 1`);
  assert.equal((await tablet({}, "theirs", 200, false)).printer, null);

  // ── disconnecting, and a removed tablet ──
  await expect("DELETE", "/printer/connection", "owner", 200);
  assert.equal((await tablet({ have: fresh.version, status: { link: "ok", serial: SERIAL, state: "printing" } }, "tablet", 200, false)).version, null);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM printer_status WHERE household_id = 1`)).rows[0].n, 0);
  await admin.query(`UPDATE sonos_relays SET revoked_at = now(), token_hash = NULL WHERE name = 'tablet'`);
  await tablet({}, "tablet", 401);

  for (const secret of [CODE, "e5f6a7b8", SERIAL, ADDRESS]) assert.ok(!heard.includes(secret), "never in an answer to a browser or the wall screen");
  mock.timers.reset();
  console.log("printer routes: ok");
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

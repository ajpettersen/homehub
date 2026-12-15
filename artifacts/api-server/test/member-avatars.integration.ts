// Photo avatars through the real app (routes/memberAvatars.ts,
// routes/kioskAvatars.ts): who may see, set and remove them, that the wall
// screen gets only its own household's crops by member id, the cache
// headers, migration 0124 before and after, and that a photo goes with its
// member.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), with migration 0124
// applied to it, dropped at the end.
// Run: pnpm --filter @workspace/api-server run test:member-avatars-routes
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
const schema = `avatars_test_${crypto.randomUUID().replaceAll("-", "")}`;
const KEY = crypto.randomBytes(32).toString("hex");
const PAIRING_KEY = crypto.randomBytes(24).toString("hex");
const OWNER_EMAIL = "owner@avatars-test.example";
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0124_member_avatars.sql"), "utf8");
const screensMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0106_kiosk_screens.sql"), "utf8").catch(() => null);

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

// A small, well-formed square JPEG (structure only) with EXIF location in it.
function segment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff; head[1] = marker; head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
function jpeg(side: number, tag: string): Buffer {
  const frame = Buffer.alloc(15);
  frame[0] = 8; frame.writeUInt16BE(side, 1); frame.writeUInt16BE(side, 3); frame[5] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.from("Exif\0\0GPS 44.97N 93.26W secret location")),
    segment(0xdb, Buffer.from(`quant-${tag}`)),
    segment(0xc0, frame),
    segment(0xda, Buffer.from([1, 2, 3])), Buffer.from([9, 9, 0xff, 0x00, 9]), Buffer.from([0xff, 0xd9]),
  ]);
}
const image = (tag: string, side = 256) => `data:image/jpeg;base64,${jpeg(side, tag).toString("base64")}`;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    // A database that already has 0124 applied: leave it out, so "before" really is before.
    if (tablename === "member_avatars") continue;
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text <> 'member_avatars'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  if (screensMigration) await admin.query(screensMigration);

  // Household 1: AJ (owner), Emily, a kid with a sign-in, a second kid, a
  // cleaner. Household 2: a neighbour. The wall screen is household 1's.
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Pettersen test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'AJ', 'parent', 'AJ'), (2, 1, 'Emily', 'parent', 'E'), (3, 1, 'Holden', 'child', 'H'),
      (4, 1, 'Daphne', 'child', 'D'), (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO properties (id, household_id, name) VALUES (1, 1, 'Main House'), (3, 2, 'Next door');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id, allowed_property_id) VALUES
      ('user_owner', 1, 'family', true, 1, NULL), ('user_emily', 1, 'family', false, 2, NULL),
      ('user_kid', 1, 'family', false, 3, NULL), ('user_cleaner', 1, 'cleaner', false, NULL, 1),
      ('user_neighbor', 2, 'family', true, 10, NULL);
    INSERT INTO user_credentials (clerk_id, email) VALUES ('user_owner', '${OWNER_EMAIL}'),
      ('user_emily', 'emily@avatars-test.example'), ('user_kid', 'kid@avatars-test.example'),
      ('user_cleaner', 'cleaner@avatars-test.example'), ('user_neighbor', 'n@avatars-test.example');
    INSERT INTO kiosk_screens (id, household_id, name, role) VALUES
      ('home_screen_0000000001', 1, 'Kitchen', 'home'), ('gym_screen_00000000001', 1, 'Gym', 'workout');
  `);
  const sessions: Record<string, string> = {};
  for (const who of ["owner", "emily", "kid", "cleaner", "neighbor"]) {
    const token = crypto.randomBytes(32).toString("base64url");
    sessions[who] = token;
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(token).digest("hex"), `user_${who}`],
    );
  }

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.AVATARS_TEST_LOG ?? "silent";
  process.env.HOMEHUB_AGENT_API_KEY = KEY;
  process.env.HOMEHUB_AGENT_ACCOUNT_EMAIL = OWNER_EMAIL;
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { createKioskCookieValue, KIOSK_COOKIE_NAME } = await import("../src/lib/kioskAccess");
  closePool = () => pool.end();
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const homeCookie = `${KIOSK_COOKIE_NAME}=${createKioskCookieValue(PAIRING_KEY, "home_screen_0000000001")}`;
  const gymCookie = `${KIOSK_COOKIE_NAME}=${createKioskCookieValue(PAIRING_KEY, "gym_screen_00000000001")}`;

  const call = async (method: string, url: string, who: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (who === "key") headers.authorization = `Bearer ${KEY}`;
    else if (who === "home") headers.cookie = homeCookie;
    else if (who === "gym") headers.cookie = gymCookie;
    else if (who !== "none") headers.cookie = `homehub_session=${sessions[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const bytes = Buffer.from(await response.arrayBuffer());
    let parsed: any = null;
    try { parsed = bytes.length ? JSON.parse(bytes.toString("utf8")) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, bytes, headers: response.headers };
  };
  const expect = async (method: string, url: string, who: string, status: number, body?: unknown) => {
    const result = await call(method, url, who, body);
    assert.equal(result.status, status, `${method} ${url} as ${who}: ${result.status} ${result.body ? JSON.stringify(result.body) : ""}`);
    return result;
  };

  // --- Before 0124: letters everywhere, saving says it isn't on yet ----------------
  assert.deepEqual((await expect("GET", "/family-members/avatars", "owner", 200)).body, { avatars: [] });
  assert.deepEqual((await expect("GET", "/kiosk/avatars", "home", 200)).body, { avatars: [] });
  await expect("GET", "/family-members/3/avatar", "owner", 404);
  await expect("PUT", "/family-members/3/avatar", "owner", 503, { image: image("a") });
  await admin.query(migration);
  await admin.query(migration);

  // --- A parent sets a kid's photo -------------------------------------------------------
  const saved = (await expect("PUT", "/family-members/3/avatar", "owner", 200, { image: image("holden") })).body;
  assert.equal(saved.memberId, 3);
  assert.match(saved.version, /^\d+$/);
  const list = (await expect("GET", "/family-members/avatars", "emily", 200)).body;
  assert.deepEqual(list, { avatars: [{ memberId: 3, version: saved.version }] });
  const photo = await expect("GET", `/family-members/3/avatar?v=${saved.version}`, "emily", 200);
  assert.equal(photo.headers.get("content-type"), "image/jpeg");
  assert.equal(photo.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(photo.headers.get("x-content-type-options"), "nosniff");
  assert.ok(photo.bytes.includes(Buffer.from("quant-holden")), "the picture");
  assert.ok(!photo.bytes.includes(Buffer.from("secret location")), "no EXIF location saved");
  const stored = (await admin.query(`SELECT bytes, mime_type FROM member_avatars WHERE family_member_id = 3`)).rows[0];
  assert.ok(!Buffer.from(stored.bytes).includes(Buffer.from("secret location")), "the database never holds the location");
  assert.equal((await expect("GET", "/family-members/3/avatar", "emily", 200)).headers.get("cache-control"), "private, no-cache", "no version: not cached for good");
  assert.equal((await expect("GET", "/family-members/3/avatar?v=1", "emily", 200)).headers.get("cache-control"), "private, no-cache", "an old version: not cached for good");
  // Kids with their own sign-in see photos but can't change them.
  await expect("GET", "/family-members/avatars", "kid", 200);
  await expect("PUT", "/family-members/3/avatar", "kid", 403, { image: image("kid") });
  await expect("DELETE", "/family-members/3/avatar", "kid", 403);
  // Cleaners get nothing at all.
  await expect("GET", "/family-members/avatars", "cleaner", 403);
  await expect("GET", `/family-members/3/avatar?v=${saved.version}`, "cleaner", 403);
  await expect("PUT", "/family-members/4/avatar", "cleaner", 403, { image: image("c") });
  await expect("DELETE", "/family-members/3/avatar", "cleaner", 403);
  // Signed out: nothing.
  await expect("GET", "/family-members/avatars", "none", 401);
  await expect("GET", "/family-members/3/avatar", "none", 401);

  // --- Bad uploads ------------------------------------------------------------------------
  await expect("PUT", "/family-members/4/avatar", "owner", 400, { image: image("big", 1024) });
  await expect("PUT", "/family-members/4/avatar", "owner", 400, { image: "data:image/png;base64,iVBORw0KGgo=" });
  await expect("PUT", "/family-members/4/avatar", "owner", 400, {});
  await expect("PUT", "/family-members/4/avatar", "owner", 413, { image: `data:image/jpeg;base64,${"A".repeat(400_000)}` });
  await expect("PUT", "/family-members/abc/avatar", "owner", 404, { image: image("x") });
  await expect("PUT", "/family-members/999/avatar", "owner", 404, { image: image("x") });

  // --- Another household's members are out of reach both ways ------------------------------
  await expect("PUT", "/family-members/10/avatar", "owner", 404, { image: image("x") });
  const theirs = (await expect("PUT", "/family-members/10/avatar", "neighbor", 200, { image: image("neighbor") })).body;
  await expect("GET", `/family-members/10/avatar?v=${theirs.version}`, "owner", 404);
  await expect("GET", `/family-members/3/avatar?v=${saved.version}`, "neighbor", 404);
  await expect("DELETE", "/family-members/10/avatar", "owner", 404);
  assert.deepEqual((await expect("GET", "/family-members/avatars", "neighbor", 200)).body.avatars.map((a: any) => a.memberId), [10]);

  // --- The owner's API key may read and set them, like the owner ------------------------------
  const byKey = (await expect("PUT", "/family-members/4/avatar", "key", 200, { image: image("daphne") })).body;
  await expect("GET", `/family-members/4/avatar?v=${byKey.version}`, "key", 200);
  assert.deepEqual((await expect("GET", "/family-members/avatars", "key", 200)).body.avatars.map((a: any) => a.memberId), [3, 4]);

  // --- The wall screen: its own household's crops by member id, nothing else --------------------
  await expect("GET", "/kiosk/avatars", "none", 401);
  await expect("GET", "/kiosk/avatars/3", "none", 401);
  await expect("GET", "/kiosk/avatars", "gym", 403);
  await expect("GET", "/kiosk/avatars/3", "gym", 403);
  await expect("GET", "/kiosk/avatars", "owner", 401, undefined);
  const kioskList = (await expect("GET", "/kiosk/avatars", "home", 200)).body;
  assert.deepEqual(kioskList.avatars.map((a: any) => a.memberId), [3, 4]);
  assert.deepEqual(Object.keys(kioskList.avatars[0]).sort(), ["memberId", "version"], "ids and versions only");
  const kioskPhoto = await expect("GET", `/kiosk/avatars/3?v=${saved.version}`, "home", 200);
  assert.equal(kioskPhoto.headers.get("cache-control"), "private, max-age=31536000, immutable", "cached on the screen");
  assert.ok(kioskPhoto.bytes.equals(photo.bytes));
  await expect("GET", `/kiosk/avatars/10?v=${theirs.version}`, "home", 404);
  await expect("GET", "/kiosk/avatars/abc", "home", 404);
  // No route writes from the screen: it falls through to the sign-in check.
  await expect("PUT", "/kiosk/avatars/3", "home", 401, { image: image("x") });
  await expect("DELETE", "/kiosk/avatars/3", "home", 401);

  // --- A new photo gets a new version; removing goes back to the letter --------------------------
  await new Promise(resolve => setTimeout(resolve, 5));
  const again = (await expect("PUT", "/family-members/3/avatar", "emily", 200, { image: image("holden2") })).body;
  assert.notEqual(again.version, saved.version);
  assert.ok((await expect("GET", `/kiosk/avatars/3?v=${again.version}`, "home", 200)).bytes.includes(Buffer.from("quant-holden2")));
  await expect("DELETE", "/family-members/3/avatar", "owner", 200);
  await expect("GET", "/family-members/3/avatar", "owner", 404);
  await expect("GET", "/kiosk/avatars/3", "home", 404);
  await expect("DELETE", "/family-members/3/avatar", "owner", 200);

  // --- The photo goes with its member ---------------------------------------------------------------
  await expect("DELETE", "/family-members/4", "owner", 204);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM member_avatars WHERE family_member_id = 4`)).rows[0].n, 0, "deleted with the member");
  console.log("member avatar routes: ok");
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

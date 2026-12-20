// Reminders that repeat on school rotation days through the real app
// (routes/reminders.ts, lib/reminderRotations.ts, the wall screen summary and
// voice): before migration 0141 reads work and saving one answers 503; after
// it, only parents (and Harper's key) save them, exactly one kind of repeat,
// switching kinds both ways, the wall screen shows one only on a school day
// with its rotation day (days off from the school calendar are covered by
// test:school-rotation), and voice saves nothing when Day N isn't known.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// Run: pnpm --filter @workspace/api-server run test:reminder-rotations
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
const schema = `rotation_reminders_test_${crypto.randomUUID().replaceAll("-", "")}`;
const KEY = crypto.randomBytes(32).toString("hex");
const PAIRING_KEY = crypto.randomBytes(24).toString("hex");
const OWNER_EMAIL = "owner@rotation-test.example";
const TIME_ZONE = "America/Chicago";
const migrationsDir = path.resolve(process.cwd(), "../../lib/db/migrations");
const migration = await readFile(path.join(migrationsDir, "0141_reminder_rotation_days.sql"), "utf8");
const screensMigration = await readFile(path.join(migrationsDir, "0106_kiosk_screens.sql"), "utf8").catch(() => null);
const rotationMigration = await readFile(path.join(migrationsDir, "0129_wall_morning_rotation_idle.sql"), "utf8").catch(() => null);

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let failed = false;

// The household's today in a zone, and whether it's a weekday (the summary's rotation reminders need a school day).
const todayIn = (zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const isWeekday = (date: string) => [1, 2, 3, 4, 5].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
const today = todayIn(TIME_ZONE);
// The screen asks with its own zone; zones around the world usually give both a weekday and a weekend.
const SCREEN_ZONES = ["Pacific/Kiritimati", "Asia/Tokyo", "Europe/London", "America/Chicago", "Pacific/Pago_Pago"];

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    // A database that already has 0141 applied: leave it out, so "before" really is before.
    if (tablename === "kiosk_reminder_rotations") continue;
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND conrelid::regclass::text <> 'kiosk_reminder_rotations'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  if (screensMigration) await admin.query(screensMigration);
  if (rotationMigration) await admin.query(rotationMigration);
  // As production had it before 0141: every reminder needs weekdays or a date.
  await admin.query(`ALTER TABLE kiosk_reminders DROP CONSTRAINT IF EXISTS kiosk_reminders_not_both`);
  await admin.query(`ALTER TABLE kiosk_reminders DROP CONSTRAINT IF EXISTS kiosk_reminders_repeat_or_once`);
  await admin.query(`ALTER TABLE kiosk_reminders ADD CONSTRAINT kiosk_reminders_repeat_or_once CHECK ((days > 0) <> (on_date IS NOT NULL))`);

  // Household 1: AJ (owner), Emily, Holden with a sign-in, Daphne, a cleaner. Household 2: a neighbour.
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
      ('user_emily', 'emily@rotation-test.example'), ('user_kid', 'kid@rotation-test.example'),
      ('user_cleaner', 'cleaner@rotation-test.example'), ('user_neighbor', 'n@rotation-test.example');
    INSERT INTO kiosk_screens (id, household_id, name, role) VALUES ('home_screen_0000000001', 1, 'Kitchen', 'home');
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
  process.env.LOG_LEVEL = process.env.ROTATION_TEST_LOG ?? "silent";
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

  const call = async (method: string, url: string, who: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (who === "key") headers.authorization = `Bearer ${KEY}`;
    else if (who === "home") headers.cookie = homeCookie;
    else if (who !== "none") headers.cookie = `homehub_session=${sessions[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed };
  };
  const expect = async (method: string, url: string, who: string, status: number, body?: unknown) => {
    const result = await call(method, url, who, body);
    assert.equal(result.status, status, `${method} ${url} as ${who}: ${result.status} ${result.body ? JSON.stringify(result.body) : ""}`);
    return result.body;
  };
  const count = async (sql: string) => Number((await admin.query(sql)).rows[0].n);
  const summaryTitles = async (zone = TIME_ZONE) => {
    const summary = await expect("GET", `/kiosk/summary?timezone=${encodeURIComponent(zone)}`, "home", 200);
    return (summary.reminders as Array<{ title: string }>).map(reminder => reminder.title).sort();
  };
  const everyDay = 127;

  // --- Before 0141: reads work, weekday and one-day reminders save, rotation ones answer 503 -------
  const brush = await expect("POST", "/reminders", "owner", 201, { title: "Brush teeth", time: "19:30", days: everyDay, familyMemberId: "3" });
  assert.equal(brush.rotationDays, null);
  assert.deepEqual((await expect("GET", "/reminders", "emily", 200)).map((reminder: { title: string }) => reminder.title), ["Brush teeth"]);
  assert.deepEqual(await expect("GET", `/reminders/rotation-days?timezone=${encodeURIComponent(TIME_ZONE)}`, "owner", 200), { ready: false, known: false, cycle: 6 });
  const early = await expect("POST", "/reminders", "owner", 503, { title: "Wings", time: "07:30", rotationDays: [3], familyMemberId: "3" });
  assert.equal(early.code, "not_ready");
  await expect("PATCH", `/reminders/${brush.id}`, "owner", 503, { days: 0, rotationDays: [2] });
  assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminders`), 1, "nothing saved");
  assert.equal((await admin.query(`SELECT days FROM kiosk_reminders WHERE id = $1`, [brush.id])).rows[0].days, everyDay, "nothing changed");
  // Bad input is still a 400, before or after.
  await expect("POST", "/reminders", "owner", 400, { title: "Two kinds", time: "07:30", days: 2, rotationDays: [3] });
  assert.deepEqual(await summaryTitles(), ["Brush teeth"], "the wall screen works as before");

  // --- 0141 (twice: it's safe to rerun) ------------------------------------------------------------------
  await admin.query(migration);
  await admin.query(migration);
  assert.deepEqual(await expect("GET", `/reminders/rotation-days?timezone=${encodeURIComponent(TIME_ZONE)}`, "owner", 200), { ready: true, known: false, cycle: 6 });
  await expect("GET", "/reminders/rotation-days?timezone=Not/AZone", "owner", 200);
  await expect("GET", "/reminders/rotation-days", "none", 401);
  // Asked only by the form, which only parents see.
  await expect("GET", "/reminders/rotation-days", "emily", 200);
  await expect("GET", "/reminders/rotation-days", "key", 200);
  await expect("GET", "/reminders/rotation-days", "kid", 403);
  await expect("GET", "/reminders/rotation-days", "cleaner", 403);

  // Parents only (and the owner's key); kids and cleaners can't, the neighbour can't see them.
  await expect("POST", "/reminders", "kid", 403, { title: "Wings", time: "07:30", rotationDays: [3] });
  await expect("POST", "/reminders", "cleaner", 403, { title: "Wings", time: "07:30", rotationDays: [3] });
  // Exactly one kind, Day 1–6.
  await expect("POST", "/reminders", "owner", 400, { title: "Two kinds", time: "07:30", days: 2, rotationDays: [3] });
  await expect("POST", "/reminders", "owner", 400, { title: "Two kinds", time: "07:30", onDate: today, rotationDays: [3] });
  await expect("POST", "/reminders", "owner", 400, { title: "Day 7", time: "07:30", rotationDays: [7] });
  await expect("POST", "/reminders", "owner", 400, { title: "No days", time: "07:30", rotationDays: [] });
  await expect("POST", "/reminders", "owner", 400, { title: "A number", time: "07:30", rotationDays: 4 });

  const wings = await expect("POST", "/reminders", "emily", 201, { title: "Wings", time: "07:30", rotationDays: [3], familyMemberId: "3" });
  assert.deepEqual([wings.days, wings.onDate, wings.rotationDays], [0, null, [3]]);
  const library = await expect("POST", "/reminders", "key", 201, { title: "Library books", time: "07:15", rotationDays: [1, 4], familyMemberId: "4" });
  assert.deepEqual(library.rotationDays, [1, 4], "Harper's key works like the owner's sign-in");
  assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminder_rotations`), 2);
  const listed = await expect("GET", "/reminders", "kid", 200);
  assert.deepEqual(listed.find((reminder: { id: string }) => reminder.id === wings.id).rotationDays, [3], "anyone in the household sees them");
  assert.equal(listed.find((reminder: { id: string }) => reminder.id === brush.id).rotationDays, null);
  assert.deepEqual(await expect("GET", "/reminders", "neighbor", 200), [], "another household sees nothing");
  await expect("PATCH", `/reminders/${wings.id}`, "neighbor", 404, { time: "08:00" });
  await expect("PATCH", `/reminders/${wings.id}`, "kid", 403, { time: "08:00" });

  // Switching kinds: weekdays → rotation days → one date → rotation days → weekdays.
  const switched = await expect("PATCH", `/reminders/${brush.id}`, "owner", 200, { days: 0, onDate: null, rotationDays: [2, 5] });
  assert.deepEqual([switched.days, switched.onDate, switched.rotationDays], [0, null, [2, 5]]);
  const kept = await expect("PATCH", `/reminders/${brush.id}`, "owner", 200, { time: "19:45" });
  assert.deepEqual([kept.time, kept.rotationDays], ["19:45", [2, 5]], "unsent rotation days are kept");
  const once = await expect("PATCH", `/reminders/${brush.id}`, "owner", 200, { onDate: today, rotationDays: null });
  assert.deepEqual([once.onDate, once.rotationDays], [today, null]);
  assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminder_rotations WHERE reminder_id = ${Number(brush.id)}`), 0);
  await expect("PATCH", `/reminders/${brush.id}`, "owner", 200, { onDate: null, rotationDays: [6] });
  const back = await expect("PATCH", `/reminders/${brush.id}`, "owner", 200, { days: everyDay, rotationDays: null });
  assert.deepEqual([back.days, back.onDate, back.rotationDays], [everyDay, null, null]);
  assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminder_rotations WHERE reminder_id = ${Number(brush.id)}`), 0);
  // The database refuses weekdays and a date both, even past the route.
  await assert.rejects(admin.query(`INSERT INTO kiosk_reminders (household_id, title, time, days, on_date) VALUES (1, 'x', '08:00', 2, '${today}')`));

  // --- Two edits at once run one after the other, and the rotation row always matches --------------------
  // (Before the row lock, an edit read before the other's commit could leave weekdays plus a rotation row,
  // or no days, no date and no rotation row: never on, yet counted toward the cap.)
  const oneKind = async (reminderId: string, label: string) => {
    const row = (await admin.query(`SELECT days, on_date FROM kiosk_reminders WHERE id = $1`, [reminderId])).rows[0];
    const rotationRows = await count(`SELECT count(*) AS n FROM kiosk_reminder_rotations WHERE reminder_id = ${Number(reminderId)}`);
    const kinds = Number(row.days > 0) + Number(row.on_date !== null) + rotationRows;
    assert.equal(kinds, 1, `${label}: days ${row.days}, date ${row.on_date}, ${rotationRows} rotation rows`);
  };
  const race = await expect("POST", "/reminders", "owner", 201, { title: "Race", time: "06:00", days: everyDay });
  for (let round = 0; round < 10; round++) {
    await Promise.all([
      expect("PATCH", `/reminders/${race.id}`, "owner", 200, { rotationDays: [3] }),
      expect("PATCH", `/reminders/${race.id}`, "emily", 200, { days: 62 }),
    ]);
    await oneKind(race.id, `round ${round}: rotation days and weekdays at once`);
    await expect("PATCH", `/reminders/${race.id}`, "owner", 200, { rotationDays: [2] });
    await Promise.all([
      expect("PATCH", `/reminders/${race.id}`, "owner", 200, { days: everyDay }),
      expect("PATCH", `/reminders/${race.id}`, "emily", 200, { title: `Race ${round}` }),
    ]);
    await oneKind(race.id, `round ${round}: weekdays and a new title at once`);
    await Promise.all([
      expect("PATCH", `/reminders/${race.id}`, "owner", 200, { onDate: today }),
      expect("PATCH", `/reminders/${race.id}`, "emily", 200, { rotationDays: [5] }),
    ]);
    await oneKind(race.id, `round ${round}: one date and rotation days at once`);
    await expect("PATCH", `/reminders/${race.id}`, "owner", 200, { days: everyDay });
  }
  await expect("DELETE", `/reminders/${race.id}`, "owner", 200);

  // --- The wall screen: only on a school day whose rotation day is in the reminder's days -------------
  // No rotation known yet: never on.
  assert.deepEqual(await summaryTitles(), ["Brush teeth"]);
  const covered = new Set<string>();
  for (const zone of SCREEN_ZONES) {
    const date = todayIn(zone);
    const school = isWeekday(date);
    covered.add(school ? "a school day" : "a weekend");
    // A parent's "today is Day 3" (for that zone's today).
    await admin.query(`
      INSERT INTO kiosk_school_rotation (household_id, anchor_date, anchor_day) VALUES (1, $1, 3)
      ON CONFLICT (household_id) DO UPDATE SET anchor_date = EXCLUDED.anchor_date, anchor_day = 3
    `, [date]);
    assert.equal((await expect("GET", `/reminders/rotation-days?timezone=${encodeURIComponent(zone)}`, "owner", 200)).known, true);
    assert.deepEqual(await summaryTitles(zone), school ? ["Brush teeth", "Wings"] : ["Brush teeth"], `${zone} ${date}: ${school ? "Day 3 today" : "a weekend has no rotation day"}`);
    await admin.query(`UPDATE kiosk_school_rotation SET anchor_day = 4 WHERE household_id = 1`);
    assert.deepEqual(await summaryTitles(zone), school ? ["Brush teeth", "Library books"] : ["Brush teeth"], `${zone} ${date}: Day 4, the other one`);
  }
  // Switched off: not on, whatever the day.
  await expect("PATCH", `/reminders/${library.id}`, "owner", 200, { enabled: false });
  assert.deepEqual(await summaryTitles(), ["Brush teeth"]);

  // --- Voice: one-off only, nothing saved when Day N isn't known ----------------------------------------
  const voice = (text: string) => expect("POST", "/kiosk/voice/command", "home", 200, { text, timezone: TIME_ZONE });
  await admin.query(`DELETE FROM kiosk_school_rotation WHERE household_id = 1`);
  const before = await count(`SELECT count(*) AS n FROM kiosk_reminders`);
  const unknown = await voice("Remind me I have Wings on Day 3 at 7:30");
  assert.equal(unknown.reply, "I don't know when Day 3 is this week.");
  const repeat = await voice("Remind me every Day 3 at 7:30 that I have Wings");
  assert.match(repeat.reply, /A parent can make one repeat on a rotation day in the HomeHub app/);
  assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminders`), before, "voice saved nothing");
  // Saving one needs moderation: run with the fake OpenAI (test/fake-openai.mjs) and ROTATION_TEST_VOICE_SAVES=1.
  if (process.env.ROTATION_TEST_VOICE_SAVES === "1") {
    // Day 3 is the first weekday after today, so it's never today's (whose 7:30 may have gone).
    let next = today;
    do next = new Date(Date.parse(`${next}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10); while (!isWeekday(next));
    await admin.query(`INSERT INTO kiosk_school_rotation (household_id, anchor_date, anchor_day) VALUES (1, $1, 3)`, [next]);
    const saved = await voice("Remind me I have Wings on Day 3 at 7:30");
    const weekdayName = new Date(`${next}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
    const daysAhead = Math.round((Date.parse(`${next}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
    assert.equal(saved.reply, `Okay, ${daysAhead === 1 ? "tomorrow" : `on ${weekdayName}`}, Day 3, at 7:30 AM: I have wings. Who's the reminder for?`);
    const row = (await admin.query(`SELECT title, on_date::text AS on_date, days, family_member_id FROM kiosk_reminders WHERE source = 'voice' ORDER BY id DESC LIMIT 1`)).rows[0];
    assert.deepEqual(row, { title: "I have wings", on_date: next, days: 0, family_member_id: null }, "a one-off on the next Day 3");
    assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminder_rotations r JOIN kiosk_reminders k ON k.id = r.reminder_id WHERE k.source = 'voice'`), 0, "never a repeat");
    const answered = await expect("POST", "/kiosk/voice/command", "home", 200, { text: "Holden", timezone: TIME_ZONE, followUp: true });
    assert.match(answered.reply, /^Okay, I'll remind Holden .*Day 3|^Okay, I'll remind Holden /);
    assert.equal((await admin.query(`SELECT title FROM kiosk_reminders WHERE source = 'voice' ORDER BY id DESC LIMIT 1`)).rows[0].title, "You have wings");
    await admin.query(`DELETE FROM kiosk_school_rotation WHERE household_id = 1`);
  }

  // --- Deleting a reminder takes its rotation days with it --------------------------------------------------
  await expect("DELETE", `/reminders/${wings.id}`, "kid", 403);
  await expect("DELETE", `/reminders/${wings.id}`, "owner", 200);
  assert.equal(await count(`SELECT count(*) AS n FROM kiosk_reminder_rotations WHERE reminder_id = ${Number(wings.id)}`), 0);

  console.log(`reminder rotation routes: ok (the wall screen checked on ${[...covered].join(" and ")})`);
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

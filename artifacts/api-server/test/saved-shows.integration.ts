// Saved cartoon shows over HTTP and Postgres (lib/savedShows.ts, migration 0161): off before the migration, only lines
// this server made for this household, one copy a show, two weeks and thirty shows, parents only, and share links that
// end. A throwaway schema copied from the database DATABASE_URL points at (development only), dropped at the end.
// Nothing here calls a model or the network.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import express from "express";
import type PgModule from "pg";
import { cutClips } from "../../home-hub-web/src/lib/showReplay.ts";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;
const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `saved_shows_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0161_saved_shows.sql"), "utf8");
process.env.SESSION_SECRET = "saved-shows-test-secret";
process.env.KIOSK_PAIRING_KEY = "saved-shows-test-pairing-key";
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "http://127.0.0.1:9/v1";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test";

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: http.Server | null = null;
let closePool: (() => Promise<void>) | null = null;
try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const { rows: tables } = await admin.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('show_lines', 'saved_shows')");
  for (const { tablename } of tables) await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  await admin.query(`SET search_path TO "${schema}"`);
  await admin.query(`INSERT INTO households (id, name) VALUES (1, 'The Sample Family'), (2, 'Others');
    CREATE TABLE IF NOT EXISTS "${schema}".kiosk_clock_fonts (household_id integer PRIMARY KEY, font text NOT NULL);
    INSERT INTO kiosk_clock_fonts (household_id, font) VALUES (1, 'rounded')`);
  const url = new URL(baseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  const shows = await import("../src/lib/savedShows");
  const { default: parentRoutes } = await import("../src/routes/savedShows");
  const { default: sharedRoutes } = await import("../src/routes/sharedShow");
  const { default: kioskRoutes } = await import("../src/routes/kioskShows");
  const { parsePlayedShow, SHOWS_MAX, SPARE_LINES_MAX } = await import("../src/lib/savedShowRules");
  closePool = async () => { await (await import("@workspace/db")).pool.end(); };

  const logged: unknown[] = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const who = String(req.headers["x-who"] ?? "1");
    if (who === "cleaner") res.locals.homeHubScope = { role: "cleaner", householdId: 1, linkedFamilyMemberId: null, propertyIds: [] };
    else if (who !== "nobody") res.locals.homeHubScope = { role: "family", householdId: who === "2" ? 2 : 1, linkedFamilyMemberId: who === "unlinked" ? null : 5, propertyIds: [] };
    if (who === "key") (req as unknown as { homehubAgent: boolean }).homehubAgent = true;
    const note = (...entry: unknown[]) => { logged.push(entry); };
    (req as unknown as { log: unknown }).log = { error: note, info: note, warn: note };
    next();
  });
  app.use(sharedRoutes, kioskRoutes, parentRoutes);
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server!.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, at: string, who = "1", body?: unknown) => {
    const response = await fetch(root + at, { method, headers: { "x-who": who, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes, body: response.headers.get("content-type")?.includes("json") ? JSON.parse(bytes.toString()) : null };
  };
  const shared = (token: unknown, sound = "") => call("POST", `/shared-show${sound}`, "nobody", { token });

  // ── Before 0161 ──
  assert.equal(await shows.checkSavingShows(), false);
  assert.equal(shows.showLineName(1, "coral+booth-host", "Hello."), null, "no line is named, so the screen has nothing to send");
  assert.deepEqual((await call("GET", "/saved-shows")).body, { ready: false, keepDays: 14, shareDays: 7, shows: [] });
  for (const [method, at] of [["GET", "/saved-shows/1"], ["GET", "/saved-shows/1/sound"], ["DELETE", "/saved-shows/1"], ["POST", "/saved-shows/1/share"], ["DELETE", "/saved-shows/1/share"]]) assert.equal((await call(method, at)).status, 503, `${method} ${at}`);
  assert.equal((await shared("a".repeat(43))).status, 404, "a link says the same as any that doesn't work");
  await admin.query(migration);
  await admin.query(migration);
  shows.forgetSavingShows();
  assert.equal(await shows.checkSavingShows(), true);

  // ── Lines ──
  const HOST = "coral+booth-host";
  const tone = (hz: number, seconds = 0.5) => { const pcm = Buffer.alloc(Math.round(24_000 * seconds) * 2); for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * hz * i / 24_000)), i * 2); return pcm; };
  const line = async (household: number, text: string, { fixed = false, seconds = 0.5 } = {}) => {
    const name = shows.showLineName(household, HOST, text)!;
    shows.rememberShowLine(household, name, text, tone(200 + text.length, seconds), fixed);
    await shows.showLinesKept();
    return name;
  };
  const hello = await line(1, "Good morning, Samples!", { fixed: true });
  const plans = await line(1, "Mia has soccer at five.");
  const bye = await line(1, "See you tomorrow!", { fixed: true });
  const theirs = await line(2, "Other people's plans.");
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM show_lines")).rows[0].n, 4);
  await line(1, "Mia has soccer at five.");
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM show_lines")).rows[0].n, 4, "the same line again is the same row");

  const at = (day: string, hour = 13) => new Date(`2027-${day}T${String(hour).padStart(2, "0")}:00:00Z`);
  const T0 = at("01-11");
  const news = (ids: string[], more: object = {}) => ({ kind: "news", ms: 60_000, jumps: [500], cues: [{ name: "news-open", at: 0, ms: 3000 }], lines: ids.map((id, i) => ({ ids: [id], who: "host", at: 3000 + i * 3000, ms: 2500 })), ...more });
  const save = (household: number, body: object, now: Date) => shows.saveShow(household, parsePlayedShow(body, now.getTime())!, "America/Chicago", now);

  // Another household's line, or a made-up one, is never in it, and is reported so the tablet forgets it.
  const made = "f".repeat(32);
  const first = await save(1, news([hello, plans, theirs, bye, made]), T0);
  assert.equal(first.saved, "saved");
  assert.deepEqual(first.missing.sort(), [theirs, made].sort());
  assert.equal((await save(1, news([theirs, made, hello]), at("01-12"))).saved, "nothing", "mostly lines that aren't its own");
  assert.equal((await save(2, news([hello, plans]), T0)).saved, "nothing");
  // The same news again that day, whatever the zone's clock says in UTC; the next day is another show.
  assert.equal((await save(1, news([hello, bye]), at("01-12", 3))).saved, "already", "still the 11th at home");
  assert.equal((await save(1, news([hello, bye]), at("01-12"))).saved, "saved");
  // Pregame shows: only one of the household's own teams, once a game even when its start moves.
  const game = (team: string, startsAt: Date) => news([hello, bye], { kind: "game", team, startsAt: startsAt.toISOString() });
  assert.equal((await save(1, game("Made-ups", T0), T0)).saved, "unknown-team");
  assert.equal((await save(1, game("Vikings", T0), T0)).saved, "saved");
  assert.equal((await save(1, game("Vikings", new Date(T0.getTime() + 20 * 60_000)), T0)).saved, "already");
  {
    const { rows } = await admin.query("SELECT kind, day::text AS day, family_name, font, team, sport FROM saved_shows ORDER BY id LIMIT 1");
    assert.deepEqual(rows[0], { kind: "news", day: "2027-01-11", family_name: "Sample", font: "rounded", team: null, sport: "other" }, "from the server's own tables");
  }

  // ── Watching ── (the routes use the real clock: this household's shows are moved to now)
  await admin.query("DELETE FROM saved_shows WHERE id > 1; UPDATE saved_shows SET created_at = now()");
  const list = (await call("GET", "/saved-shows")).body;
  assert.deepEqual([list.ready, list.shows.length, list.shows[0].kind, list.shows[0].sharedUntil], [true, 1, "news", null]);
  const show = (await call("GET", "/saved-shows/1")).body;
  assert.deepEqual(show.lines.map((each: { text: string }) => each.text), ["Good morning, Samples!", "Mia has soccer at five.", "See you tomorrow!"]);
  assert.deepEqual(Object.keys(show).sort(), ["clips", "cues", "day", "familyName", "font", "jumps", "kind", "lines", "ms", "sport", "team"], "no ids of anything");
  const sound = await call("GET", "/saved-shows/1/sound");
  assert.equal(sound.bytes.length, show.clips.reduce((sum: number, samples: number) => sum + Math.ceil(samples / 2), 0));
  assert.ok(cutClips(sound.bytes, show.clips).every(clip => clip && clip.length > 10_000));
  assert.match(sound.headers.get("cache-control")!, /no-store/);
  // A line whose sound has gone: words, and a length of 0.
  await admin.query("UPDATE show_lines SET audio = NULL WHERE household_id = 1 AND line_id = $1", [plans]);
  assert.deepEqual((await call("GET", "/saved-shows/1")).body.clips.map((samples: number) => samples > 0), [true, false, true]);

  const everything: Array<[string, string]> = [["GET", "/saved-shows"], ["GET", "/saved-shows/1"], ["GET", "/saved-shows/1/sound"], ["DELETE", "/saved-shows/1"], ["POST", "/saved-shows/1/share"], ["DELETE", "/saved-shows/1/share"]];
  for (const who of ["cleaner", "unlinked"]) for (const [method, path] of everything) assert.equal((await call(method, path, who)).status, 403, `${who} ${method} ${path}`);
  assert.deepEqual((await call("GET", "/saved-shows", "2")).body.shows, []);
  for (const [method, path] of everything.slice(1)) assert.equal((await call(method, path, "2")).status, 404, `another household ${method} ${path}`);
  for (const id of ["0", "x", "1e3", "99999999999", "1%27"]) assert.equal((await call("GET", `/saved-shows/${id}`)).status, 404, id);
  assert.equal((await call("GET", "/saved-shows/1", "key")).status, 200, "the assistant's key acts as the owner");
  for (const method of ["POST", "DELETE"]) assert.equal((await call(method, "/saved-shows/1/share", "key")).status, 403, `but not ${method} a link`);
  assert.equal((await call("POST", "/kiosk/shows/played", "1", news([hello, bye]))).status, 401, "a sign-in isn't a paired screen");

  // ── Links ──
  const link = (await call("POST", "/saved-shows/1/share")).body as { token: string; until: string };
  assert.ok(Math.abs(Date.parse(link.until) - Date.now() - 7 * 86_400_000) < 60_000);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM saved_shows s WHERE s::text LIKE $1", [`%${link.token}%`])).rows[0].n, 0, "only its hash is stored");
  const opened = await shared(link.token);
  assert.deepEqual([opened.status, opened.body.lines.length], [200, 3]);
  assert.match(opened.headers.get("cache-control")!, /no-store/);
  assert.match(opened.headers.get("x-robots-tag")!, /noindex/);
  assert.equal(opened.headers.get("referrer-policy"), "no-referrer");
  assert.ok((await shared(link.token, "/sound")).bytes.length > 1000);
  assert.ok((await call("GET", "/saved-shows")).body.shows[0].sharedUntil);

  const refusals: Array<[string, { status: number; bytes: Buffer; headers: Headers }]> = [];
  const refused = async (why: string, token: unknown) => { for (const part of ["", "/sound"]) refusals.push([`${why}${part}`, await shared(token, part)]); };
  await refused("wrong", "a".repeat(43));
  await refused("malformed", "../../etc");
  await refused("missing", undefined);
  const second = (await call("POST", "/saved-shows/1/share")).body as { token: string };
  await refused("replaced", link.token);
  assert.equal((await shared(second.token)).status, 200);
  assert.equal((await call("DELETE", "/saved-shows/1/share")).status, 204);
  await refused("turned off", second.token);
  const third = (await call("POST", "/saved-shows/1/share")).body as { token: string };
  await admin.query("UPDATE saved_shows SET share_expires_at = now() - interval '1 second'");
  await refused("ended", third.token);
  assert.equal((await call("GET", "/saved-shows")).body.shows[0].sharedUntil, null);
  await admin.query("UPDATE saved_shows SET share_expires_at = now() + interval '1 day', created_at = now() - interval '14 days 1 minute'");
  await refused("its show too old", third.token);
  assert.deepEqual((await call("GET", "/saved-shows")).body.shows, [], "two weeks, to the minute, even before the tidy runs");
  await admin.query("UPDATE saved_shows SET created_at = now()");
  assert.equal((await shared(third.token)).status, 200);
  assert.equal((await call("DELETE", "/saved-shows/1")).status, 204);
  await refused("its show deleted", third.token);
  for (const [why, answer] of refusals) assert.deepEqual([answer.status, answer.bytes.toString(), answer.headers.get("cache-control")], [404, refusals[0][1].bytes.toString(), "no-store"], why);

  // Deleted: the words and that day's lines are gone; playing it again that day doesn't bring it back.
  {
    const { rows } = await admin.query("SELECT timeline::text AS t, line_ids, family_name FROM saved_shows WHERE id = 1");
    assert.deepEqual([JSON.parse(rows[0].t), rows[0].line_ids, rows[0].family_name], [{ lines: [], cues: [], jumps: [] }, [], null]);
    assert.deepEqual((await admin.query("SELECT text FROM show_lines WHERE household_id = 1 ORDER BY text")).rows.map(row => row.text), ["Good morning, Samples!", "See you tomorrow!"]);
    assert.equal((await save(1, news([hello, bye]), T0)).saved, "already");
    assert.deepEqual((await call("GET", "/saved-shows")).body.shows, []);
    assert.equal((await call("DELETE", "/saved-shows/1")).status, 404);
  }

  // ── One link's limit ──
  {
    const token = crypto.randomBytes(32).toString("base64url");
    const statuses = [];
    for (let i = 0; i < 31; i++) statuses.push((await shared(token)).status);
    assert.deepEqual([statuses.slice(0, 30).every(status => status === 404), statuses[30]], [true, 429]);
    // Made-up links by the hundred don't use up anybody else's.
    const flood = await Promise.all(Array.from({ length: 400 }, (_, i) => shared(i % 2 ? "junk" : crypto.randomBytes(32).toString("base64url"))));
    assert.ok(flood.every(each => each.status === 404), "each says only that it doesn't work");
    assert.equal((await shared(crypto.randomBytes(32).toString("base64url"))).status, 404, "and the next link still gets its answer");
  }

  // ── Three new pregame shows a day ──
  await admin.query("DELETE FROM saved_shows");
  {
    const start = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);
    for (const hours of [0, 3, 6]) assert.equal((await save(1, game("Vikings", start(hours)), T0)).saved, "saved");
    assert.equal((await save(1, game("Vikings", start(9)), T0)).saved, "day-full", "a fourth that day");
    assert.equal((await save(1, game("Vikings", start(3)), T0)).saved, "already", "one that's there is still that");
    await admin.query("UPDATE saved_shows SET removed_at = now() WHERE starts_at = $1", [start(0)]);
    assert.equal((await save(1, game("Vikings", start(9)), T0)).saved, "day-full", "deleting one doesn't make room");
    assert.equal((await save(1, game("Vikings", start(0)), T0)).saved, "already");
    assert.equal((await save(1, news([hello, bye]), T0)).saved, "saved", "the news isn't a game show");
    assert.equal((await save(1, game("Vikings", start(24)), start(24))).saved, "saved", "the next day has its own three");
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM saved_shows WHERE kind = 'game'")).rows[0].n, 4);
  }

  // ── How much is kept ──
  await admin.query("DELETE FROM saved_shows");
  await admin.query("UPDATE show_lines SET keep_until = '2027-06-01'");
  // Thirty shows at most, the newest: thirty-three games in eleven days.
  for (let i = 0; i < SHOWS_MAX + 3; i++) {
    const start = new Date(T0.getTime() + i * 8 * 3_600_000);
    assert.equal((await save(1, game("Vikings", start), start)).saved, "saved");
  }
  const later = new Date(T0.getTime() + 32 * 8 * 3_600_000);
  assert.equal((await shows.listSavedShows(1, later)).length, SHOWS_MAX);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM saved_shows")).rows[0].n, SHOWS_MAX);
  // Two weeks on they're deleted, not only hidden, and other households keep theirs.
  const others = await Promise.all(["Hi!", "Bye!"].map(text => line(2, text, { fixed: true })));
  const lastDay = new Date(T0.getTime() + 24 * 86_400_000);
  assert.equal((await save(2, news(others), lastDay)).saved, "saved");
  await shows.tidySavedShows(new Date(lastDay.getTime() + 86_400_000));
  assert.deepEqual((await admin.query("SELECT household_id FROM saved_shows")).rows, [{ household_id: 2 }]);
  // Lines no show uses go after their time; a saved show's lines stay while it does.
  await admin.query("UPDATE show_lines SET keep_until = '2027-01-01'");
  await shows.tidySavedShows(lastDay);
  assert.deepEqual((await admin.query("SELECT text FROM show_lines ORDER BY text")).rows.map(row => row.text), ["Bye!", "Hi!"]);
  await admin.query(`INSERT INTO show_lines (household_id, line_id, text, samples, keep_until) SELECT 1, md5(n::text), 'x', 0, now() + n * interval '1 minute' FROM generate_series(1, ${SPARE_LINES_MAX + 40}) n`);
  await shows.tidySavedShows();
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM show_lines WHERE household_id = 1")).rows[0].n, SPARE_LINES_MAX);

  // A show's size: past 4 MB the words are kept without the sound; one line over 20 seconds has none.
  {
    await admin.query("DELETE FROM show_lines WHERE household_id = 1; DELETE FROM saved_shows");
    const long = [];
    for (let i = 0; i < 20; i++) long.push(await line(1, `A long line number ${i}.`, { seconds: 19.8 }));
    long.push(await line(1, "One that goes on and on.", { seconds: 21 }));
    assert.equal((await save(1, news(long, { ms: 500_000 }), T0)).saved, "saved");
    const { rows } = await admin.query("SELECT audio_bytes, cardinality(line_ids) AS clips, jsonb_array_length(timeline->'lines') AS lines FROM saved_shows");
    assert.ok(rows[0].audio_bytes <= 4 * 1024 * 1024 && rows[0].audio_bytes > 3.8 * 1024 * 1024);
    assert.deepEqual([rows[0].lines, rows[0].clips < 20], [21, true]);
  }
  // A household that goes takes its shows with it, as the migration says.
  assert.match(migration, /REFERENCES "?households"?[^,]*ON DELETE CASCADE/);

  const log = JSON.stringify(logged);
  for (const secret of ["Mia", "Sample", "Vikings", link.token, second.token, third.token, hello]) assert.ok(!log.includes(secret), "nothing said, nobody's name and no link in the log");
  console.log("saved shows integration passed");
} finally {
  server?.closeAllConnections();
  await new Promise(resolve => (server ? server.close(resolve) : resolve(null)));
  await closePool?.();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(err => console.error("Couldn't drop the test schema", err));
  await admin.end();
}

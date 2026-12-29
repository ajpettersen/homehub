// Pregame shows over HTTP and Postgres (routes/gameShows.ts, lib/gameShows.ts, migration 0159): 503 before the
// migration, the idempotent PUT, one show per game, each household its own, moderation before saving, parents only.
// A throwaway schema in the database DATABASE_URL points at (development only), dropped at the end; moderation is a
// local fake, so nothing leaves this machine.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import express from "express";
import type PgModule from "pg";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;
const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `game_shows_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0159_game_shows.sql"), "utf8");
const showAtMigration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0163_game_show_at.sql"), "utf8");

let moderation: "ok" | "down" = "ok";
let moderationCalls = 0;
const fake = http.createServer((req, res) => {
  let raw = "";
  req.on("data", chunk => { raw += chunk; });
  req.on("end", () => {
    moderationCalls++;
    if (moderation === "down") { res.writeHead(500).end("{}"); return; }
    const input = (JSON.parse(raw) as { input: string[] }).input;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "m", model: "m", results: input.map(text => ({ flagged: /flagme/.test(text), categories: {}, category_scores: {} })) }));
  });
});
await new Promise<void>(resolve => fake.listen(0, "127.0.0.1", resolve));
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test";

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: http.Server | null = null;
let closePool: (() => Promise<void>) | null = null;
try {
  await admin.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"; CREATE TABLE households (id serial PRIMARY KEY); INSERT INTO households (id) VALUES (1), (2); CREATE TABLE household_notification_preferences (household_id integer, timezone text); CREATE TABLE workout_preferences (household_id integer, timezone text); INSERT INTO household_notification_preferences VALUES (1, 'America/Chicago');`);
  const url = new URL(baseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  const { default: router } = await import("../src/routes/gameShows");
  const { gameShowsForScreen, SHOWS_AHEAD_MAX } = await import("../src/lib/gameShows");
  closePool = async () => { await (await import("@workspace/db")).pool.end(); };

  const logged: unknown[] = [];
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const who = String(req.headers["x-who"] ?? "1");
    res.locals.homeHubScope = who === "cleaner"
      ? { role: "cleaner", householdId: 1, linkedFamilyMemberId: null, propertyIds: [] }
      : { role: "family", householdId: Number(who === "unlinked" ? 1 : who), linkedFamilyMemberId: who === "unlinked" ? null : 5, propertyIds: [] };
    (req as unknown as { log: unknown }).log = { error: (obj: unknown) => logged.push(obj), info: () => undefined, warn: () => undefined };
    next();
  });
  app.use(router);
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server!.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/game-shows`;
  const call = async (method: string, id = "", body?: unknown, who = "1") => {
    const response = await fetch(root + (id && `/${id}`), { method, headers: { "content-type": "application/json", "x-who": who }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const inHours = (hours: number) => new Date(Math.floor(Date.now() / 60_000) * 60_000 + hours * 3_600_000).toISOString();
  const show = (startsAt: string, last = "Let's go, Vikings!") => ({ team: "Vikings", startsAt, lines: [{ role: "host", text: "Welcome to the pregame show!" }, { role: "cohost", text: last }] });

  // Before 0159: nothing for the screen, 503 for everything else.
  assert.deepEqual(await gameShowsForScreen(1), []);
  for (const result of [await call("GET"), await call("GET", "a"), await call("PUT", "a", show(inHours(5))), await call("DELETE", "a")]) assert.equal(result.status, 503);
  await admin.query(migration);
  await admin.query(migration);

  // Create, the same again, replace.
  const start = inHours(5);
  let result = await call("PUT", "vikings-1", show(start));
  assert.equal(result.status, 201);
  assert.equal(result.body.changed, true);
  assert.deepEqual([result.body.id, result.body.team, result.body.sport, result.body.startsAt], ["vikings-1", "Vikings", "football", start]);
  const calls = moderationCalls;
  result = await call("PUT", "vikings-1", show(start));
  assert.deepEqual([result.status, result.body.changed], [200, false]);
  assert.equal(moderationCalls, calls, "the same show again checks and changes nothing");
  result = await call("PUT", "vikings-1", show(start, "One more win, and they're in!"));
  assert.deepEqual([result.status, result.body.changed, result.body.lines[1].text], [200, true, "One more win, and they're in!"]);
  assert.equal((await call("GET")).body.length, 1);
  assert.equal((await call("GET", "vikings-1")).body.lines[1].text, "One more win, and they're in!");

  // Before 0163 (rows without the column): everything above works, showAt reads as null, and sending one is a 503 that saves nothing.
  const evening = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const late = (showAt?: unknown) => ({ ...show(`${evening}T21:30:00-06:00`), ...(showAt === undefined ? {} : { showAt }) });
  assert.equal(result.body.showAt, null);
  result = await call("PUT", "late", late(`${evening}T18:00:00-06:00`));
  assert.equal(result.status, 503);
  assert.match(result.body.error, /showAt/);
  assert.equal((await call("GET", "late")).status, 404);
  assert.equal((await gameShowsForScreen(1))[0]?.showAt, null);
  assert.equal((await call("PUT", "late", late(null))).status, 201, "without one it saves as before");
  await admin.query(showAtMigration);
  await admin.query(showAtMigration);
  assert.equal((await call("GET", "late")).body.showAt, null, "an old row has none");
  assert.equal((await call("PUT", "late", late())).body.changed, false, "and is the same show");
  result = await call("PUT", "late", late(`${evening}T18:00:00-06:00`));
  const opens = new Date(`${evening}T18:00:00-06:00`).toISOString();
  assert.deepEqual([result.status, result.body.changed, result.body.showAt], [200, true, opens]);
  assert.equal((await call("GET", "late")).body.showAt, opens);
  assert.equal((await call("GET")).body.find((entry: { id: string }) => entry.id === "late").showAt, opens);
  assert.equal((await call("PUT", "late", late(`${evening}T18:00:00-06:00`))).body.changed, false);
  assert.equal((await gameShowsForScreen(1, new Date(`${evening}T12:00:00-06:00`)))[0]?.showAt, opens, "the screen's read has it");
  assert.equal((await call("PUT", "late", late(`${evening}T22:00:00-06:00`))).status, 400);
  result = await call("PUT", "late", { ...late(`${evening}T03:00:00-06:00`) });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /10 PM and 6 AM/, "by the household's clock");
  result = await call("PUT", "late", late());
  assert.deepEqual([result.body.changed, result.body.showAt], [true, null], "a PUT without it clears it");
  assert.equal((await call("GET", "late")).body.showAt, null);
  assert.equal((await call("DELETE", "late")).status, 204);

  // One show per game; moderation decides before anything is saved; mistakes are 400s.
  result = await call("PUT", "other-id", show(inHours(6)));
  assert.equal(result.status, 409);
  assert.match(result.body.error, /vikings-1/);
  result = await call("PUT", "vikings-2", show(inHours(30), "Please flagme now."));
  assert.equal(result.status, 422);
  assert.match(result.body.error, /line 2\b/);
  moderation = "down";
  assert.equal((await call("PUT", "vikings-2", show(inHours(30)))).status, 503);
  moderation = "ok";
  assert.equal((await call("PUT", "vikings-2", show(inHours(30), "They can't be stopped!"))).status, 400);
  assert.equal((await call("PUT", "bad%20id", show(inHours(30)))).status, 400);
  assert.equal((await call("GET", "vikings-2")).status, 404, "none of those saved anything");

  // Each household its own; only parents (and the key, which acts as one).
  assert.deepEqual((await call("GET", "", undefined, "2")).body, []);
  assert.equal((await call("DELETE", "vikings-1", undefined, "2")).status, 404);
  assert.equal((await call("PUT", "vikings-1", show(start), "2")).status, 201, "ids are per household");
  for (const who of ["cleaner", "unlinked"]) {
    for (const [method, body] of [["GET", undefined], ["PUT", show(start)], ["DELETE", undefined]] as const) assert.equal((await call(method, "vikings-1", body, who)).status, 403, `${who} ${method}`);
  }

  // The screen: games from two hours ago to a day ahead, this household's only.
  await call("PUT", "vikings-3", show(inHours(100)));
  assert.deepEqual((await gameShowsForScreen(1)).map(entry => entry.id), ["vikings-1"]);

  // More than a hundred finished games (inside the two weeks): one show per game and the count ahead still hold.
  await admin.query("INSERT INTO game_shows (household_id, show_id, team, sport, starts_at, lines) SELECT 1, 'past-' || n, team, sport, now() - interval '3 days' - n * interval '1 hour', lines FROM game_shows, generate_series(1, 120) n WHERE household_id = 1 AND show_id = 'vikings-1'");
  result = await call("PUT", "same-game", show(inHours(6)));
  assert.equal(result.status, 409, "the game's show is found past 120 old ones");
  assert.match(result.body.error, /vikings-1/);
  result = await call("PUT", "vikings-1", show(start, "One more win, and they're in!"));
  assert.deepEqual([result.status, result.body.changed], [200, false], "and so is this id's own row");
  assert.equal((await call("PUT", "past-120", show(inHours(60)))).body.changed, true, "an old id can be used again");
  assert.equal((await call("DELETE", "past-120")).status, 204);

  // Old ones go with the next save; at most twenty games ahead.
  await admin.query("INSERT INTO game_shows (household_id, show_id, team, sport, starts_at, lines) SELECT 1, 'old', team, sport, now() - interval '15 days', lines FROM game_shows WHERE household_id = 1 AND show_id = 'vikings-1'");
  for (let i = 0; i < SHOWS_AHEAD_MAX - 2; i++) assert.equal((await call("PUT", `more-${i}`, show(inHours(110 + i * 3)))).status, 201);
  assert.equal((await call("GET", "old")).status, 404, "two weeks after its game a show is gone");
  assert.equal((await call("PUT", "one-too-many", show(inHours(200)))).status, 409);

  assert.equal((await call("DELETE", "vikings-1")).status, 204);
  assert.equal((await call("DELETE", "vikings-1")).status, 404);
  assert.deepEqual(logged, [], "nothing went wrong, nothing was logged");
  console.log("game shows integration tests passed");
} finally {
  server?.close();
  fake.close();
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin.end();
}

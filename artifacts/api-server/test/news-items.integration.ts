// News sent in for the wall screen's family news, over HTTP and Postgres (routes/newsItems.ts, lib/newsItems.ts,
// migration 0160): 503 before the migration, the idempotent PUT, eight a day, each household its own, moderation before
// saving, parents only, gone after a week. A throwaway schema in the database DATABASE_URL points at (development only),
// dropped at the end; moderation is a local fake, so nothing leaves this machine.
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
const schema = `news_items_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0160_news_items.sql"), "utf8");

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
  await admin.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}"; CREATE TABLE households (id serial PRIMARY KEY); INSERT INTO households (id) VALUES (1), (2); CREATE TABLE family_members (id serial PRIMARY KEY, household_id integer, name text, role text); INSERT INTO family_members (household_id, name, role) VALUES (1, 'Mia Sample', 'child'), (1, 'Leo', 'child'), (1, 'Dana', 'parent'), (2, 'Zed', 'child'); CREATE TABLE workout_preferences (household_id integer, timezone text); CREATE TABLE household_notification_preferences (household_id integer, timezone text); INSERT INTO workout_preferences VALUES (1, 'America/Chicago'), (2, 'America/Chicago');`);
  const url = new URL(baseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  const { default: router } = await import("../src/routes/newsItems");
  const { newsItemsForScreen } = await import("../src/lib/newsItems");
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
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/news-items`;
  const call = async (method: string, id = "", body?: unknown, who = "1") => {
    const response = await fetch(root + (id && `/${id}`), { method, headers: { "content-type": "application/json", "x-who": who }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const { addMaintenanceDays, dateInMaintenanceTimeZone } = await import("../src/lib/maintenanceDates");
  const today = dateInMaintenanceTimeZone("America/Chicago");
  const item = (date = today, text = ["Mia's team won 32 to 28."], more = {}) => ({ date, kind: "score", text, kid: "Mia", outcome: "win", sourceName: "League page", sourceUrl: "https://example.org/x", ...more });

  // Before 0160: nothing for the screen, 503 for everything else.
  assert.deepEqual(await newsItemsForScreen(1, today), []);
  for (const result of [await call("GET"), await call("GET", "a"), await call("PUT", "a", item()), await call("DELETE", "a")]) assert.equal(result.status, 503);
  await admin.query(migration);
  await admin.query(migration);

  // Create, the same again, replace.
  let result = await call("PUT", "a", item());
  assert.deepEqual([result.status, result.body.changed, result.body.id, result.body.kid, result.body.sourceUrl], [201, true, "a", "Mia", "https://example.org/x"]);
  const calls = moderationCalls;
  result = await call("PUT", "a", item());
  assert.deepEqual([result.status, result.body.changed, moderationCalls], [200, false, calls], "the same item again checks and changes nothing");
  result = await call("PUT", "a", item(today, ["Mia's team won 34 to 28."]));
  assert.deepEqual([result.status, result.body.changed], [200, true]);
  assert.equal((await call("GET")).body.length, 1);
  assert.deepEqual((await call("GET", "a")).body.text, ["Mia's team won 34 to 28."]);

  // Nothing is saved that's flagged, unchecked, wrong, or about somebody who isn't one of the kids.
  result = await call("PUT", "b", item(today, ["Fine words here.", "Please flagme now."]));
  assert.equal(result.status, 422);
  assert.match(result.body.error, /sentence 2\b/);
  moderation = "down";
  assert.equal((await call("PUT", "b", item(today, ["Other words."]))).status, 503);
  moderation = "ok";
  for (const bad of [item(addMaintenanceDays(today, -1)), item(today, ["Mia has the flu."]), { ...item(), kid: "Dana" }, { ...item(), kid: "Zed" }]) assert.equal((await call("PUT", "b", bad)).status, 400);
  assert.equal((await call("PUT", "bad%20id", item())).status, 400);
  assert.equal((await call("GET", "b")).status, 404, "none of those saved anything");

  // Each household its own; only parents (and the key, which acts as one).
  assert.deepEqual((await call("GET", "", undefined, "2")).body, []);
  assert.equal((await call("DELETE", "a", undefined, "2")).status, 404);
  for (const who of ["cleaner", "unlinked"]) for (const [method, body] of [["GET", undefined], ["PUT", item()], ["DELETE", undefined]] as const) assert.equal((await call(method, "a", body, who)).status, 403, `${who} ${method}`);

  // The screen: today's only, this household's only. Eight a day, but an item already there can change.
  assert.equal((await call("PUT", "tomorrow", item(addMaintenanceDays(today, 1)))).status, 201);
  assert.deepEqual((await newsItemsForScreen(1, today)).map(entry => entry.id), ["a"]);
  assert.deepEqual(await newsItemsForScreen(2, today), []);
  for (let i = 0; i < 7; i++) assert.equal((await call("PUT", `more-${i}`, item())).status, 201);
  assert.equal((await call("PUT", "ninth", item())).status, 409);
  assert.equal((await call("PUT", "tomorrow", item())).status, 409, "nor moved onto a full day");
  assert.equal((await call("PUT", "a", item(today, ["Mia's team won 35 to 28."]))).status, 200);

  // Gone a week after its day, with the screen's own read.
  await admin.query("UPDATE news_items SET day = $1 WHERE item_id = 'more-0'", [addMaintenanceDays(today, -8)]);
  await admin.query("UPDATE news_items SET day = $1 WHERE item_id = 'more-1'", [addMaintenanceDays(today, -7)]);
  await newsItemsForScreen(1, today);
  assert.deepEqual([(await call("GET", "more-0")).status, (await call("GET", "more-1")).status], [404, 200]);

  assert.equal((await call("DELETE", "a")).status, 204);
  assert.equal((await call("DELETE", "a")).status, 404);
  assert.deepEqual(logged, [], "nothing went wrong, nothing was logged");
  console.log("news items integration tests passed");
} finally {
  server?.close();
  fake.close();
  await closePool?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin.end();
}

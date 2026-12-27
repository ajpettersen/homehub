// Connections health (lib/connectionHealth.ts). The registry runs with fake
// checks; the Activity sync runs against a real Postgres in a throwaway
// schema inside a transaction that is rolled back.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, pool, householdActivityTable } from "@workspace/db";
import {
  CONNECTION_CHECKS, connectionProblems, featureNeedsParent, screenNeedsParent, settingsHref, syncConnectionActivity,
  type ConnectionCheck, type ConnectionProblem,
} from "../src/lib/connectionHealth";
import { activityText } from "../src/lib/householdActivity";

// Every registry entry is complete and unique, and links somewhere real.
const ids = CONNECTION_CHECKS.map(entry => entry.id);
assert.equal(new Set(ids).size, ids.length, "ids are unique");
for (const entry of CONNECTION_CHECKS) {
  assert.match(settingsHref(entry.settingsSection), /^\/settings\/[a-z-]+#[a-z-]+$/, entry.id);
}
for (const id of ["spotify", "sonos", "sonos-relay", "ecobee", "honeywell", "simplisafe", "ring", "roborock", "printer", "hatch", "calendars", "espn"]) {
  assert.ok(ids.includes(id), `${id} is checked`);
}

// One check throwing never hides the others; messages fill in; "update" doesn't touch the screen.
const fake = (id: string, result: Awaited<ReturnType<ConnectionCheck["check"]>> | Error, screenFeature: ConnectionCheck["screenFeature"] = "music"): ConnectionCheck => ({
  id, label: id.toUpperCase(), settingsSection: "music#spotify", screenFeature,
  check: async () => { if (result instanceof Error) throw result; return result; },
});
const errors: string[] = [];
const { onConnectionCheckError } = await import("../src/lib/connectionHealth");
onConnectionCheckError((id, name) => errors.push(`${id}:${name}`));
const problems = await connectionProblems(1, { checks: [
  fake("a", { problem: "reconnect" }),
  fake("b", new TypeError("boom")),
  fake("c", null),
  fake("d", { problem: "update", message: "D wants more", affectsScreen: false }),
  fake("e", { problem: "failing" }, "calendar"),
] });
assert.deepEqual(problems.map(problem => [problem.id, problem.problem, problem.message, problem.screenFeature]), [
  ["a", "reconnect", "A needs you to sign in again", "music"],
  ["d", "update", "D wants more", null],
  ["e", "failing", "E keeps failing to load", "calendar"],
]);
assert.deepEqual(errors, ["b:TypeError"], "only the error's name is reported");
assert.equal(screenNeedsParent(problems, "music"), true);
assert.equal(screenNeedsParent(problems, "calendar"), true);
assert.equal(screenNeedsParent(problems.filter(problem => problem.id !== "a"), "music"), false, "an update alone doesn't bother the wall screen");
assert.equal(screenNeedsParent(problems, "alarms"), false);

// Activity wording.
const said = (detail: string) => activityText({ kind: "connection.broken", count: 1, target: null, detail, subjectName: null });
assert.equal(said("reconnect"), "needs you to sign in again");
assert.equal(said("failing"), "keeps failing to load");

class Rollback extends Error {}
const schemaName = `connhealth_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0080_household_activity.sql"), "utf8");
const problem = (id: string, kind: ConnectionProblem["problem"] = "reconnect"): ConnectionProblem => ({
  id, label: id === "spotify" ? "Spotify" : "Hatch", problem: kind, message: "", settingsSection: id === "spotify" ? "music#spotify" : "connections#hatch", screenFeature: null,
});

try {
  await db.transaction(async tx => {
    await tx.execute(sql.raw(`CREATE SCHEMA "${schemaName}"; SET LOCAL search_path TO "${schemaName}";`));
    await tx.execute(sql.raw(`
      CREATE TABLE households (id serial PRIMARY KEY);
      CREATE TABLE family_members (id serial PRIMARY KEY, household_id integer NOT NULL, name text NOT NULL);
      INSERT INTO households (id) VALUES (1), (2);
    `));
    await tx.execute(sql.raw(migration));
    const rows = async (householdId = 1) => (await tx.select().from(householdActivityTable)
      .where(eq(householdActivityTable.householdId, householdId)).orderBy(householdActivityTable.id));

    // A break gets one item, adults only, linking to its Settings card.
    await syncConnectionActivity(1, [problem("spotify")], tx);
    await syncConnectionActivity(1, [problem("spotify")], tx);
    await syncConnectionActivity(1, [problem("spotify")], tx);
    let now = await rows();
    assert.equal(now.length, 1, "no repeats while it stays broken");
    assert.equal(now[0].actorLabel, "Spotify");
    assert.equal(now[0].audience, "adults");
    assert.equal(now[0].link, "/settings?section=spotify");
    assert.equal(now[0].detail, "reconnect");
    const firstId = now[0].id;

    // A second break is its own item; the first stays as it was (not new again).
    await syncConnectionActivity(1, [problem("spotify"), problem("hatch")], tx);
    now = await rows();
    assert.deepEqual(now.map(row => row.actorLabel), ["Spotify", "Hatch"]);
    assert.equal(now[0].id, firstId);

    // Fixed: its item goes away. Another household is untouched.
    await syncConnectionActivity(2, [problem("spotify")], tx);
    await syncConnectionActivity(1, [problem("hatch")], tx);
    assert.deepEqual((await rows()).map(row => row.actorLabel), ["Hatch"]);
    assert.equal((await rows(2)).length, 1);

    // Breaking again later is a new item.
    await syncConnectionActivity(1, [problem("hatch"), problem("spotify")], tx);
    now = await rows();
    assert.equal(now.length, 2);
    assert.notEqual(now.find(row => row.actorLabel === "Spotify")!.id, firstId);

    // "update" turning into "reconnect" replaces the item rather than hiding the worse news.
    await syncConnectionActivity(1, [problem("spotify", "update")], tx);
    await syncConnectionActivity(1, [problem("spotify", "reconnect")], tx);
    now = await rows();
    assert.deepEqual(now.map(row => [row.actorLabel, row.detail]), [["Spotify", "reconnect"]]);

    // Everything fixed: nothing left.
    await syncConnectionActivity(1, [], tx);
    assert.equal((await rows()).length, 0);

    // Thermostats (PR #91 handed its sign-in alert to this registry): a lost
    // ecobee or Honeywell sign-in is exactly one alert, gone once reconnected.
    await tx.execute(sql.raw(`
      CREATE TABLE ecobee_connections (household_id integer PRIMARY KEY, needs_reconnect boolean NOT NULL DEFAULT false);
      CREATE TABLE honeywell_connections (household_id integer PRIMARY KEY, needs_reconnect boolean NOT NULL DEFAULT false);
      INSERT INTO ecobee_connections VALUES (1, false), (2, true);
      INSERT INTO honeywell_connections VALUES (1, false);
    `));
    const thermostatChecks = CONNECTION_CHECKS.filter(entry => entry.screenFeature === "thermostats");
    const thermostatRun = async () => {
      const found = await connectionProblems(1, { checks: thermostatChecks, ex: tx });
      await syncConnectionActivity(1, found, tx);
      return found;
    };
    assert.deepEqual(await thermostatRun(), [], "signed in: nothing");
    assert.equal(await featureNeedsParent(1, "thermostats", tx), false);
    await tx.execute(sql.raw("UPDATE ecobee_connections SET needs_reconnect = true WHERE household_id = 1"));
    for (let i = 0; i < 3; i++) {
      const found = await thermostatRun();
      assert.deepEqual(found.map(p => [p.id, p.problem, p.message, p.settingsSection]), [["ecobee", "reconnect", "ecobee needs you to sign in again", "connections#thermostats"]]);
    }
    let thermostatRows = await rows();
    assert.equal(thermostatRows.length, 1, "a lost ecobee sign-in is exactly one alert, however often the check runs");
    assert.equal(thermostatRows[0].link, "/settings?section=thermostats");
    assert.equal(await featureNeedsParent(1, "thermostats", tx), true, "the wall screen hears a yes/no");
    await tx.execute(sql.raw("UPDATE honeywell_connections SET needs_reconnect = true"));
    await thermostatRun();
    assert.deepEqual((await rows()).map(row => row.actorLabel).sort(), ["Honeywell", "ecobee"], "one per provider");
    await tx.execute(sql.raw("UPDATE ecobee_connections SET needs_reconnect = false WHERE household_id = 1; UPDATE honeywell_connections SET needs_reconnect = false"));
    await thermostatRun();
    assert.equal((await rows()).length, 0, "reconnected: the alerts go");
    assert.equal(await featureNeedsParent(1, "thermostats", tx), false);
    thermostatRows = await rows(2);
    assert.equal(thermostatRows.length, 1, "household 2's own Spotify item from above is untouched");

    // A database problem never throws out of the sync.
    await tx.execute(sql.raw("SAVEPOINT broken; DROP TABLE household_activity CASCADE;"));
    await syncConnectionActivity(1, [problem("spotify")], tx);
    await tx.execute(sql.raw("ROLLBACK TO SAVEPOINT broken"));
    throw new Rollback();
  });
} catch (err) {
  if (!(err instanceof Rollback)) throw err;
} finally {
  await pool.end();
}
console.log("connection health tests passed");

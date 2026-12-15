// Sitter mode check-in over HTTP on the dev database (routes/babysitter.ts,
// lib/babysitterTonight.ts): who can write tonight's notes, the wall screen
// sees them only while sitter mode is on, they're wiped when it's turned off
// or runs out, the last values stay as defaults, and length caps hold.
// Needs migrations 0069 and 0125.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { babysitterInfoTable, babysitterTonightTable, familyMembersTable, householdsTable } from "@workspace/db/schema";
import babysitterRouter from "../src/routes/babysitter";
import { loadKioskSitterTab, loadTonight } from "../src/lib/babysitterTonight";
import type { PropertyAuthorizationScope } from "../src/lib/propertyAuthorization";

const suffix = crypto.randomUUID().slice(0, 8);
const householdIds: number[] = [];
try {
  const [home, other] = await db.insert(householdsTable).values([{ name: `Sitter ${suffix}` }, { name: `Other ${suffix}` }]).returning();
  householdIds.push(home.id, other.id);
  const [aj, older, younger, stranger] = await db.insert(familyMembersTable).values([
    { householdId: home.id, name: "AJ", role: "parent", color: "#2563EB", avatarInitials: "A" },
    { householdId: home.id, name: "Holden P", role: "child", color: "#DB2777", avatarInitials: "H", birthDate: "2014-03-01" },
    { householdId: home.id, name: "Daphne", role: "child", color: "#059669", avatarInitials: "D", birthDate: "2020-05-01" },
    { householdId: other.id, name: "Sam", role: "child", color: "#059669", avatarInitials: "S" },
  ]).returning();
  const base = { householdId: home.id, clerkId: `x_${suffix}`, propertyIds: [], isAdmin: false };
  const SCOPES: Record<string, PropertyAuthorizationScope> = {
    parent: { ...base, role: "family", linkedFamilyMemberId: aj.id },
    kid: { ...base, role: "family", linkedFamilyMemberId: null },
    cleaner: { ...base, role: "cleaner", linkedFamilyMemberId: null },
  };
  const app = express();
  app.use(express.json());
  const logged: unknown[] = [];
  app.use((req, res, next) => {
    const log = (...args: unknown[]) => { logged.push(args); };
    (req as unknown as { log: unknown }).log = { error: log, warn: log, info: log };
    res.locals.homeHubScope = SCOPES[req.header("x-who") ?? "parent"];
    next();
  });
  app.use(babysitterRouter);
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  type Body = Record<string, any>;
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(root + path, { method, headers: { "x-who": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Body };
  };
  const wall = () => loadKioskSitterTab(home.id, []);
  const notes = {
    bedtimes: [{ memberId: String(younger.id), time: "19:30" }, { memberId: String(older.id), flexible: true }, { memberId: String(stranger.id), time: "20:00" }],
    screenChoice: "one_show", screenNote: "Then reading", food: "Mac and cheese", where: "Dinner at the Larsons'", homeAt: "22:30", notes: "Dog out at 9",
  };
  const later = new Date(Date.now() + 10 * 3600_000).toISOString();
  try {
    // Kids come oldest first; nothing tonight yet.
    const first = await call("parent", "GET", "/babysitter");
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.kids, [{ id: String(older.id), name: "Holden P" }, { id: String(younger.id), name: "Daphne" }]);
    assert.equal(first.body.tonight, null);
    assert.equal(first.body.tonightReady, true);

    // Who can write: only an approved adult linked to a family record.
    assert.equal((await call("kid", "PUT", "/babysitter/tonight", { ...notes, shown: { mode: "until", until: later } })).status, 403);
    assert.equal((await call("cleaner", "PUT", "/babysitter/tonight", { ...notes, shown: { mode: "on" } })).status, 403);
    // Sitter mode off and no `shown`: refused.
    assert.equal((await call("parent", "PUT", "/babysitter/tonight", notes)).status, 409);
    assert.equal((await call("parent", "PUT", "/babysitter/tonight", { ...notes, shown: { mode: "off" } })).status, 400);
    // Caps.
    assert.equal((await call("parent", "PUT", "/babysitter/tonight", { food: "x".repeat(301), shown: { mode: "on" } })).status, 400);
    assert.equal((await call("parent", "PUT", "/babysitter/tonight", { screenChoice: "all_night", shown: { mode: "on" } })).status, 400);
    assert.equal((await wall()).on, false, "a refused save turned nothing on");

    // Save & turn on: one call.
    const saved = await call("parent", "PUT", "/babysitter/tonight", { ...notes, shown: { mode: "until", until: later } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.shownNow, true);
    assert.deepEqual(saved.body.tonight.bedtimes, [
      { memberId: String(younger.id), time: "19:30", flexible: false }, { memberId: String(older.id), time: null, flexible: true },
    ], "another household's kid is dropped");
    const kidView = await call("kid", "GET", "/babysitter");
    assert.equal(kidView.body.tonight.food, "Mac and cheese", "family can read tonight's notes");
    assert.equal(kidView.body.tonightDefaults, null, "defaults are for parents");
    assert.equal((await call("cleaner", "GET", "/babysitter")).status, 403);

    // The wall screen: first names, oldest first, formatted times.
    const shown = await wall();
    assert.deepEqual(shown.tonight, {
      bedtimes: [{ name: "Holden", time: "Flexible" }, { name: "Daphne", time: "7:30 PM" }],
      screens: "1 show · Then reading", food: "Mac and cheese", where: "Dinner at the Larsons'", homeAt: "10:30 PM", notes: "Dog out at 9",
    });

    // Update one field while it's on; the rest stay.
    const updated = await call("parent", "PUT", "/babysitter/tonight", { notes: "", homeAt: "23:00" });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.tonight.notes, "");
    assert.equal(updated.body.tonight.food, "Mac and cheese");
    assert.equal((await wall()).tonight?.homeAt, "11 PM");
    assert.equal((await wall()).tonight?.notes, null);

    // Switching mode while on keeps the notes.
    assert.equal((await call("parent", "PUT", "/babysitter/shown", { mode: "on" })).body.tonight.food, "Mac and cheese");

    // Off clears them everywhere; the defaults stay.
    const off = await call("parent", "PUT", "/babysitter/shown", { mode: "off" });
    assert.equal(off.body.tonight, null);
    assert.equal(off.body.tonightDefaults.food, "Mac and cheese");
    assert.equal(off.body.tonightDefaults.homeAt, "23:00");
    const [afterOff] = await db.select().from(babysitterTonightTable).where(eq(babysitterTonightTable.householdId, home.id));
    assert.equal(afterOff.tonight, null);
    assert.deepEqual(await wall(), { on: false, until: null, sections: [], contacts: [], tonight: null });

    // Skip: on with no notes (defaults untouched).
    const skipped = await call("parent", "PUT", "/babysitter/shown", { mode: "until", until: later });
    assert.equal(skipped.body.shownNow, true);
    assert.equal(skipped.body.tonight, null);
    assert.equal((await wall()).tonight, null);
    assert.equal(skipped.body.tonightDefaults.food, "Mac and cheese");

    // Runs out by itself: the next read wipes the notes, and they never show.
    await call("parent", "PUT", "/babysitter/tonight", { food: "Tacos" });
    assert.equal((await wall()).tonight?.food, "Tacos");
    await db.update(babysitterInfoTable).set({ shownUntil: new Date(Date.now() - 60_000) }).where(eq(babysitterInfoTable.householdId, home.id));
    assert.equal((await wall()).tonight, null);
    const [afterExpiry] = await db.select().from(babysitterTonightTable).where(eq(babysitterTonightTable.householdId, home.id));
    assert.equal(afterExpiry.tonight, null, "the wall screen's read wiped them");
    const expired = await call("parent", "GET", "/babysitter");
    assert.equal(expired.body.shownNow, false);
    assert.equal(expired.body.tonight, null);
    assert.equal(expired.body.tonightDefaults.food, "Tacos", "the last values stay as defaults");
    // The expiry wipe judged on a stale read never clears notes saved since sitter mode came back on.
    await db.update(babysitterTonightTable).set({ tonight: { food: "Fresh" } }).where(eq(babysitterTonightTable.householdId, home.id));
    await db.update(babysitterInfoTable).set({ shownMode: "on", shownUntil: null }).where(eq(babysitterInfoTable.householdId, home.id));
    await loadTonight(home.id, { shownMode: "until", shownUntil: new Date(Date.now() - 60_000) });
    const [raced] = await db.select().from(babysitterTonightTable).where(eq(babysitterTonightTable.householdId, home.id));
    assert.deepEqual(raced.tonight, { food: "Fresh" }, "the stale wipe left the new notes alone");
    await db.update(babysitterInfoTable).set({ shownMode: "until", shownUntil: new Date(Date.now() - 60_000) }).where(eq(babysitterInfoTable.householdId, home.id));
    // Old notes don't come back when it's turned on afresh, even if a read never wiped them.
    await db.update(babysitterTonightTable).set({ tonight: { food: "Stale" } }).where(eq(babysitterTonightTable.householdId, home.id));
    assert.equal((await call("parent", "PUT", "/babysitter/shown", { mode: "on" })).body.tonight, null);
    // An update that empties everything leaves no notes (and the defaults alone).
    await call("parent", "PUT", "/babysitter/tonight", { food: "Soup" });
    const emptied = await call("parent", "PUT", "/babysitter/tonight", { food: "" });
    assert.equal(emptied.body.tonight, null);
    assert.equal(emptied.body.tonightDefaults.food, "Soup");

    // Never log the text.
    assert.ok(!JSON.stringify(logged).includes("Larsons"), "notes never reach the log");
    console.log("babysitter tonight routes: ok");
  } finally {
    server.close();
  }
} catch (err) {
  // The finally below exits, so say what failed first.
  console.error(err);
  process.exitCode = 1;
} finally {
  if (householdIds.length) await db.delete(householdsTable).where(inArray(householdsTable.id, householdIds));
  process.exit(process.exitCode ?? 0);
}

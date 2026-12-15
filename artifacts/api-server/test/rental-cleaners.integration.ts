// A cleaner's view of rental turnovers (routes/rentals.ts), over HTTP: only
// their assigned property, cleanings without calendars or the stay list, and
// marking done / ticking the checklist. Kids still can't mark, and nobody
// reaches another property. Also GET /workout-status (routes/workouts.ts):
// yes/no about the caller's own workouts. Needs the dev DATABASE_URL and
// migration 0097; everything made is removed at the end.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  familyMembersTable,
  householdsTable,
  propertiesTable,
  rentalCalendarsTable,
  rentalPropertiesTable,
  rentalStaysTable,
  workoutParticipantsTable,
  workoutsTable,
} from "@workspace/db/schema";
import rentalsRouter from "../src/routes/rentals";
import workoutsRouter from "../src/routes/workouts";
import type { PropertyAuthorizationScope } from "../src/lib/propertyAuthorization";

const suffix = crypto.randomUUID().slice(0, 8);
const householdIds: number[] = [];
const workoutIds: number[] = [];
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

try {
  const [household] = await db.insert(householdsTable).values({ name: `Rental cleaners ${suffix}` }).returning();
  householdIds.push(household.id);
  const [cabin, house] = await db.insert(propertiesTable).values([
    { householdId: household.id, name: "Cabin", type: "cabin" },
    { householdId: household.id, name: "House", type: "house" },
  ]).returning();
  const [parent, kid, other] = await db.insert(familyMembersTable).values([
    { householdId: household.id, name: "Pat", role: "parent", color: "#2563EB", avatarInitials: "P" },
    { householdId: household.id, name: "Kit", role: "child", color: "#DB2777", avatarInitials: "K" },
    { householdId: household.id, name: "Sam", role: "parent", color: "#059669", avatarInitials: "S" },
  ]).returning();
  await db.insert(rentalPropertiesTable).values({ propertyId: cabin.id, householdId: household.id, checklist: ["Sheets", "Trash"] });
  const calendars = await db.insert(rentalCalendarsTable).values([
    { householdId: household.id, propertyId: cabin.id, label: "Airbnb secret label", urlEncrypted: "x", sourceHost: "airbnb.example", lastSyncedAt: new Date() },
    { householdId: household.id, propertyId: house.id, label: "House", urlEncrypted: "x", sourceHost: "vrbo.example", lastSyncedAt: new Date() },
  ]).returning();
  const [stay, , houseStay] = await db.insert(rentalStaysTable).values([
    { householdId: household.id, propertyId: cabin.id, calendarId: calendars[0].id, uidHash: "a", kind: "reserved", checkIn: day(-2), checkOut: day(1) },
    { householdId: household.id, propertyId: cabin.id, calendarId: calendars[0].id, uidHash: "b", kind: "reserved", checkIn: day(1), checkOut: day(4) },
    { householdId: household.id, propertyId: house.id, calendarId: calendars[1].id, uidHash: "c", kind: "reserved", checkIn: day(-1), checkOut: day(2) },
  ]).returning();

  const base = { householdId: household.id, clerkId: `x_${suffix}` };
  const SCOPES: Record<string, PropertyAuthorizationScope> = {
    parent: { ...base, propertyIds: [cabin.id, house.id], role: "family", isAdmin: false, linkedFamilyMemberId: parent.id },
    other: { ...base, propertyIds: [cabin.id, house.id], role: "family", isAdmin: false, linkedFamilyMemberId: other.id },
    kid: { ...base, propertyIds: [cabin.id, house.id], role: "family", isAdmin: false, linkedFamilyMemberId: null },
    cleaner: { ...base, propertyIds: [cabin.id], role: "cleaner", isAdmin: false, linkedFamilyMemberId: null },
  };
  void kid;

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    (req as unknown as { log: unknown }).log = { error: () => undefined, warn: () => undefined, info: () => undefined };
    res.locals.homeHubScope = SCOPES[req.header("x-who") ?? "parent"];
    next();
  });
  app.use(rentalsRouter);
  app.use(workoutsRouter);
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${url}${path}`, {
      method, headers: { "x-who": who, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => null) as Record<string, unknown> | null };
  };

  try {
    // The cleaner sees the cabin's cleanings, and nothing about calendars or stays.
    const seen = await call("cleaner", "GET", `/rentals/properties/${cabin.id}?timezone=UTC`);
    assert.equal(seen.status, 200);
    assert.deepEqual(seen.body?.calendars, [], "no calendar names or sources");
    assert.deepEqual(seen.body?.stays, [], "no stay list");
    assert.equal(seen.body?.canManage, false);
    assert.equal(seen.body?.canClean, true);
    assert.ok(!JSON.stringify(seen.body).includes("secret label"));
    const cleanings = seen.body?.cleanings as Array<{ stayId: number; nextCheckIn: string | null; sameDay: boolean }>;
    const first = cleanings.find(cleaning => cleaning.stayId === stay.id)!;
    assert.equal(first.nextCheckIn, day(1), "next guests arrive");
    assert.equal(first.sameDay, true, "same-day flag");
    assert.deepEqual((seen.body?.settings as { checklist: string[] }).checklist, ["Sheets", "Trash"]);

    // Not another property, by id or by stay.
    assert.equal((await call("cleaner", "GET", `/rentals/properties/${house.id}`)).status, 404);
    assert.equal((await call("cleaner", "POST", `/rentals/cleanings/${houseStay.id}/done`, {})).status, 404);
    // Not the settings or calendars.
    assert.equal((await call("cleaner", "GET", "/rentals/settings")).status, 403);
    assert.equal((await call("cleaner", "PUT", `/rentals/properties/${cabin.id}/settings`, { checklist: [] })).status, 403);

    // Checklist, done, undo.
    const ticked = await call("cleaner", "PUT", `/rentals/cleanings/${stay.id}/checklist`, { item: "Sheets", done: true });
    assert.equal(ticked.status, 200);
    assert.deepEqual(ticked.body?.checklistDone, ["Sheets"]);
    assert.equal((await call("cleaner", "POST", `/rentals/cleanings/${stay.id}/done`, { cleanedBy: "Maria" })).status, 200);
    const [row] = await db.select().from(rentalStaysTable).where(inArray(rentalStaysTable.id, [stay.id]));
    assert.ok(row.cleanedAt);
    assert.equal(row.cleanedBy, "Maria");
    assert.equal((await call("cleaner", "DELETE", `/rentals/cleanings/${stay.id}/done`)).status, 200);

    // Home's line covers only the cleaner's property.
    const upcoming = await call("cleaner", "GET", "/rentals/upcoming?timezone=UTC");
    assert.deepEqual((upcoming.body?.cleanings as Array<{ propertyId: string }>).map(entry => entry.propertyId), [String(cabin.id)]);

    // A kid still can't mark; a parent sees everything as before.
    assert.equal((await call("kid", "POST", `/rentals/cleanings/${stay.id}/done`, {})).status, 403);
    const parentView = await call("parent", "GET", `/rentals/properties/${cabin.id}?timezone=UTC`);
    assert.equal((parentView.body?.calendars as unknown[]).length, 1);
    assert.ok((parentView.body?.stays as unknown[]).length > 0);
    assert.equal(parentView.body?.canClean, true);

    // Workout status: yes/no about the caller only.
    assert.deepEqual((await call("parent", "GET", "/workout-status")).body, { mine: false });
    const [workout] = await db.insert(workoutsTable).values({ memberId: parent.id, title: "Run", workoutDate: day(0) }).returning();
    workoutIds.push(workout.id);
    await db.insert(workoutParticipantsTable).values({ workoutId: workout.id, memberId: parent.id });
    assert.deepEqual((await call("parent", "GET", "/workout-status")).body, { mine: true });
    assert.deepEqual((await call("other", "GET", "/workout-status")).body, { mine: false }, "someone else's workout isn't yours");
    assert.deepEqual((await call("cleaner", "GET", "/workout-status")).body, { mine: false });
    assert.deepEqual((await call("kid", "GET", "/workout-status")).body, { mine: false });
    console.log("rental cleaners + workout status: ok");
  } finally {
    server.close();
  }
} finally {
  if (workoutIds.length) await db.delete(workoutsTable).where(inArray(workoutsTable.id, workoutIds));
  if (householdIds.length) await db.delete(householdsTable).where(inArray(householdsTable.id, householdIds));
  process.exit(process.exitCode ?? 0);
}

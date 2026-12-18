// Parents' phone alerts against the dev database (lib/parentAlerts.ts): who
// is a recipient (parents only), what each one is planned, and that nothing
// is planned twice once sent. Nothing is pushed: the test plans, then records
// deliveries itself. Needs migrations 0087, 0103 and 0121 and the dev
// DATABASE_URL; everything it makes is removed at the end. The get-ready
// ideas part needs 0130 and is skipped (with a note) before it.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { db } from "@workspace/db";
import {
  calendarSuggestionsTable,
  familyMembersTable,
  groceryRequestsTable,
  householdNotificationPreferencesTable,
  householdsTable,
  kioskTabletBatteryTable,
  parentAlertSettingsTable,
  thermostatAlertsTable,
  userCredentialsTable,
  userProfilesTable,
  userSessionsTable,
  webPushSubscriptionsTable,
} from "@workspace/db/schema";
import { eq, inArray } from "drizzle-orm";
import { planParentAlertRun } from "../src/lib/parentAlerts";
import { claimDelivery, markSent } from "../src/lib/notificationDelivery";

const suffix = crypto.randomUUID().replaceAll("-", "");
const now = new Date();
// A zone where it's about midday right now: otherwise the defaults' quiet hours (22:00–06:30)
// hold everything but thermostats whenever this runs at night, UTC.
const middayZone = (() => { const offset = 12 - now.getUTCHours(); return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`; })();
const householdIds: number[] = [];
const clerkIds: string[] = [];
const report = (what: string, detail: string | undefined) => { throw new Error(`source failed: ${what} ${detail}`); };

try {
  const [household] = await db.insert(householdsTable).values({ name: `Parent alerts ${suffix}` }).returning();
  householdIds.push(household.id);
  // A zone where it's never quiet right now: quiet hours are tested by pinning the window below.
  await db.insert(householdNotificationPreferencesTable).values({ householdId: household.id, timezone: middayZone });
  const [adam, sara, holden, uncle] = await db.insert(familyMembersTable).values([
    { householdId: household.id, name: "Adam", role: "parent", color: "#2563EB", avatarInitials: "A" },
    { householdId: household.id, name: "Sara", role: "parent", color: "#DB2777", avatarInitials: "S" },
    { householdId: household.id, name: "Holden Pettersen", role: "child", color: "#16A34A", avatarInitials: "H" },
    { householdId: household.id, name: "Uncle", role: "parent", color: "#CA8A04", avatarInitials: "U" },
  ]).returning();
  const profile = (name: string, role: string, linkedFamilyMemberId: number | null) => {
    clerkIds.push(`${name}_${suffix}`);
    return { clerkId: `${name}_${suffix}`, householdId: household.id, role, linkedFamilyMemberId };
  };
  await db.insert(userProfilesTable).values([
    profile("adam", "family", adam.id),
    profile("sara", "family", sara.id),
    profile("holden", "family", holden.id), // a kid's own login
    profile("cleaner", "cleaner", null),
    profile("unlinked", "family", null),
    profile("pending", "pending", uncle.id),
  ]);
  // Every account signed in somewhere (Sara signs out everywhere below).
  const signedIn = ["adam", "sara", "holden", "cleaner", "unlinked", "pending"];
  await db.insert(userCredentialsTable).values(signedIn.map(name => ({ clerkId: `${name}_${suffix}`, email: `${name}_${suffix}@example.test` })));
  await db.insert(userSessionsTable).values(signedIn.map(name => ({ tokenHash: `${name}_${suffix}`, clerkId: `${name}_${suffix}`, expiresAt: new Date(now.getTime() + 86_400_000) })));
  const subs = await db.insert(webPushSubscriptionsTable).values(
    ["adam", "sara", "holden", "cleaner", "unlinked", "pending"].map(name => ({
      householdId: household.id, clerkId: `${name}_${suffix}`, endpoint: `https://push.example/${suffix}/${name}`, keys: { p256dh: "x", auth: "y" },
    })),
  ).returning();
  const sub = (name: string) => subs.find(row => row.endpoint.endsWith(`/${name}`))!.id;

  // Something happening: a cold cabin, a hot tablet, a kid's grocery ask.
  const [alert] = await db.insert(thermostatAlertsTable).values({
    householdId: household.id, thermostatKey: `test-${suffix}`, kind: "low", name: "Main floor", place: "Cabin", temperatureF: 51, limitF: 55, startedAt: now,
  }).returning();
  const startedAt = new Date(now.getTime() - 10 * 60_000);
  await db.insert(kioskTabletBatteryTable).values({ householdId: household.id, temperatureF: 116, reportedAt: now, alertStartedAt: startedAt, alertPeakF: 116 });
  const [askRow] = await db.insert(groceryRequestsTable).values({ householdId: household.id, memberId: holden.id, text: "takis", status: "pending" }).returning();
  // Sara: no thermostats, kids' asks on.
  await db.insert(parentAlertSettingsTable).values({ householdId: household.id, memberId: sara.id, thermostats: false, kidsAsks: true, quietHours: false });

  const plan = async () => (await planParentAlertRun(now, report, [household.id])).plans;
  let plans = await plan();
  const to = (name: string) => plans.filter(p => p.device.subscriptionId === sub(name)).map(p => p.alert.deliveryKind).sort();
  assert.deepEqual([...new Set(plans.map(p => p.device.subscriptionId))].sort(), [sub("adam"), sub("sara")].sort(), "parents only: never a kid, cleaner, unlinked or pending account");
  assert.deepEqual(to("adam"), ["parent.tablet-hot", "parent.thermostat"], "Adam: the defaults");
  assert.deepEqual(to("sara"), ["parent.kids-grocery", "parent.tablet-hot"], "Sara: her own switches");
  const groceryPush = plans.find(p => p.alert.deliveryKind === "parent.kids-grocery")!;
  assert.equal(groceryPush.alert.body, "Holden asked for something on the grocery list. Add it or decline it in Kitchen.");
  assert.ok(!JSON.stringify(plans.map(p => p.alert)).includes("takis"), "never what the kid typed");
  assert.equal(plans.find(p => p.alert.deliveryKind === "parent.thermostat")!.alert.entityId, alert.id);

  // Send them (recorded as sent, nothing pushed): nothing again.
  for (const p of plans) {
    const id = await claimDelivery({ dedupeKey: p.dedupeKey, householdId: household.id, recipient: `web:${p.device.subscriptionId}`, channel: "web", kind: p.alert.deliveryKind, entityId: p.alert.entityId, localDate: now.toISOString().slice(0, 10) });
    assert.ok(id !== null);
    await markSent(id!);
  }
  plans = await plan();
  assert.equal(plans.length, 0, "no repeats while it's still true");

  // A second ask within 30 minutes: still nothing for Sara.
  await db.insert(groceryRequestsTable).values({ householdId: household.id, memberId: holden.id, text: "milk", status: "pending" });
  assert.equal((await plan()).length, 0, "kids' asks are grouped: one push per 30 minutes");

  // The tablet cools down: "cooled down" goes to both (both were told it was hot).
  await db.update(kioskTabletBatteryTable).set({ alertStartedAt: null, alertPeakF: null, alertClearedAt: new Date(), temperatureF: 104 })
    .where(eq(kioskTabletBatteryTable.householdId, household.id));
  plans = await plan();
  assert.deepEqual(plans.map(p => p.alert.deliveryKind), ["parent.tablet-ok", "parent.tablet-ok"]);
  assert.equal(plans[0].alert.body, "Its battery is back to 104°F.");

  // Signed out everywhere: Sara's phone hears nothing more, even a new alert.
  await db.delete(userSessionsTable).where(eq(userSessionsTable.clerkId, `sara_${suffix}`));
  await db.insert(thermostatAlertsTable).values({ householdId: household.id, thermostatKey: `test3-${suffix}`, kind: "high", name: "Den", place: "Home", temperatureF: 90, limitF: 82, startedAt: now });
  plans = await plan();
  assert.ok(!plans.some(p => p.device.subscriptionId === sub("sara")), "a signed-out account gets nothing");
  assert.ok(plans.some(p => p.device.subscriptionId === sub("adam")), "Adam still does");
  for (const p of plans) {
    const id = await claimDelivery({ dedupeKey: p.dedupeKey, householdId: household.id, recipient: `web:${p.device.subscriptionId}`, channel: "web", kind: p.alert.deliveryKind, entityId: p.alert.entityId, localDate: now.toISOString().slice(0, 10) });
    await markSent(id!);
  }

  // Quiet hours: Adam's window covers now. A thermostat alert still gets through; the rest waits.
  const hhmm = (offset: number) => new Date(now.getTime() + offset * 60_000).toISOString().slice(11, 16);
  await db.insert(parentAlertSettingsTable).values({ householdId: household.id, memberId: adam.id, quietStart: hhmm(-30), quietEnd: hhmm(30), timezone: "UTC" });
  const [second] = await db.insert(thermostatAlertsTable).values({
    householdId: household.id, thermostatKey: `test2-${suffix}`, kind: "offline", name: "Upstairs", place: "Cabin", startedAt: now,
  }).returning();
  plans = (await plan()).filter(p => p.device.subscriptionId === sub("adam"));
  assert.deepEqual(plans.map(p => p.alert.deliveryKind), ["parent.thermostat"], "quiet hours: only the thermostat");
  assert.equal(plans[0].alert.entityId, second.id);
  void askRow;

  // Get-ready ideas (migration 0130): one grouped push at 5 PM (8 PM if that's
  // near Adam's quiet window above), counts only, never twice.
  const ready = await db.select({ id: calendarSuggestionsTable.id }).from(calendarSuggestionsTable).limit(1).then(() => true, () => false);
  if (!ready) {
    console.log("(get-ready ideas skipped: migration 0130 not applied)");
  } else {
    const evening = new Date(now);
    evening.setUTCHours(Math.abs(now.getUTCHours() - 17) < 2 ? 20 : 17, 0, 0, 0);
    const day = evening.toISOString().slice(0, 10);
    const next = new Date(evening.getTime() + 86_400_000).toISOString().slice(0, 10);
    const hex = (n: number) => crypto.createHash("sha256").update(`${suffix}${n}`).digest("hex").slice(0, 32);
    await db.insert(calendarSuggestionsTable).values([0, 1].map(slot => ({
      householdId: household.id, eventKey: hex(1), slot, title: slot ? "Buy groceries for the cabin" : "Pack for the cabin",
      forWho: slot ? "parents" : "kids", dueDate: day, eventDate: next,
    })));
    const ideaPlans = async () => (await planParentAlertRun(evening, report, [household.id])).plans.filter(p => p.alert.deliveryKind === "parent.calendar-ideas");
    plans = await ideaPlans();
    assert.deepEqual(plans.map(p => p.device.subscriptionId), [sub("adam")], "Adam (on by default); Sara is signed out");
    assert.equal(plans[0].alert.body, "2 ideas from your calendar. Tap to add them or skip them on Home.");
    assert.ok(!/cabin|pack/i.test(JSON.stringify(plans[0].alert)), "never what the event or ideas say");
    const id = await claimDelivery({ dedupeKey: plans[0].dedupeKey, householdId: household.id, recipient: `web:${sub("adam")}`, channel: "web", kind: plans[0].alert.deliveryKind, entityId: plans[0].alert.entityId, localDate: day });
    await markSent(id!);
    assert.equal((await ideaPlans()).length, 0, "the same ideas never push twice");
    // Switched off: nothing even for a new idea.
    await db.update(parentAlertSettingsTable).set({ calendarIdeas: false }).where(eq(parentAlertSettingsTable.memberId, adam.id));
    await db.insert(calendarSuggestionsTable).values({ householdId: household.id, eventKey: hex(2), slot: 0, title: "Wrap the gift", forWho: "parents", dueDate: day, eventDate: next });
    assert.equal((await planParentAlertRun(new Date(evening.getTime() + 40 * 60_000), report, [household.id])).plans.filter(p => p.alert.deliveryKind === "parent.calendar-ideas").length, 0, "the switch is off");
  }
} finally {
  if (householdIds.length) {
    await db.delete(userProfilesTable).where(inArray(userProfilesTable.clerkId, clerkIds));
    await db.delete(householdsTable).where(inArray(householdsTable.id, householdIds));
  }
}

console.log("parent-alerts integration tests passed");
process.exit(0);

// The "mark your workout" push (lib/workoutReminders.ts through
// notificationPlanner.ts): opt-in per adult, only their own planned
// workouts for today, only to their own devices. Needs migration 0114 and the
// dev DATABASE_URL; everything it makes is removed at the end.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { db } from "@workspace/db";
import {
  familyMembersTable,
  householdsTable,
  userProfilesTable,
  webPushSubscriptionsTable,
  workoutParticipantsTable,
  workoutPreferencesTable,
  workoutReminderSettingsTable,
  workoutsTable,
} from "@workspace/db/schema";
import { inArray } from "drizzle-orm";
import { buildDueWebPushMessages } from "../src/notificationPlanner";

const suffix = crypto.randomUUID().replaceAll("-", "");
const now = new Date();
const today = now.toISOString().slice(0, 10);
const tomorrow = new Date(now.valueOf() + 86_400_000).toISOString().slice(0, 10);
const hhmm = now.toISOString().slice(11, 16);
const householdIds: number[] = [];
const workoutIds: number[] = [];

try {
  const [household] = await db.insert(householdsTable).values({ name: `Workout reminder ${suffix}` }).returning();
  householdIds.push(household.id);
  await db.insert(workoutPreferencesTable).values({ householdId: household.id, timezone: "UTC" });
  const [adam, sara] = await db.insert(familyMembersTable).values([
    { householdId: household.id, name: "Adam", role: "parent", color: "#2563EB", avatarInitials: "A" },
    { householdId: household.id, name: "Sara", role: "parent", color: "#DB2777", avatarInitials: "S" },
  ]).returning();
  await db.insert(userProfilesTable).values([
    { clerkId: `adam_${suffix}`, householdId: household.id, role: "family", linkedFamilyMemberId: adam.id },
    { clerkId: `sara_${suffix}`, householdId: household.id, role: "family", linkedFamilyMemberId: sara.id },
  ]);
  const [adamPhone, saraPhone] = await db.insert(webPushSubscriptionsTable).values([
    { householdId: household.id, clerkId: `adam_${suffix}`, endpoint: `https://push.example/${suffix}/a`, keys: { p256dh: "x", auth: "y" } },
    { householdId: household.id, clerkId: `sara_${suffix}`, endpoint: `https://push.example/${suffix}/s`, keys: { p256dh: "x", auth: "y" } },
  ]).returning();

  const plan = async (title: string, people: number[], date: string, status = "scheduled") => {
    const [row] = await db.insert(workoutsTable).values({
      memberId: people[0], title, workoutDate: date, scheduledDate: date, scheduledTimezone: "UTC",
      sessionStatus: status, sessionKind: "weekly_plan",
    }).returning();
    workoutIds.push(row.id);
    await db.insert(workoutParticipantsTable).values(people.map(memberId => ({ workoutId: row.id, memberId })));
    return row.id;
  };
  const together = await plan("Upper body", [adam.id, sara.id], today);
  const adamOnly = await plan("Easy run", [adam.id], today);
  await plan("Done already", [adam.id], today, "completed");
  await plan("Tomorrow's", [adam.id], tomorrow);
  await plan("Sara's yoga", [sara.id], today);

  const workoutPlans = async () => (await buildDueWebPushMessages(now)).filter(message => message.payload.kind === "workout" && message.delivery.householdId === household.id);

  // Nobody turned it on: nothing.
  assert.equal((await workoutPlans()).length, 0, "off until turned on");

  // Sara turns it on for a time that hasn't come yet; Adam for 05:00 (or now, if it's before 05:00 UTC… then later than now isn't due).
  const due = hhmm >= "05:00" && hhmm < "23:00" ? "05:00" : null;
  await db.insert(workoutReminderSettingsTable).values([
    { householdId: household.id, memberId: adam.id, enabled: true, remindAt: due ?? "22:59" },
    { householdId: household.id, memberId: sara.id, enabled: false, remindAt: "05:00" },
  ]);
  const plans = await workoutPlans();
  if (due) {
    assert.deepEqual(plans.map(message => message.payload.workoutId).sort(), [together, adamOnly].sort(), "Adam's two open workouts today");
    assert.ok(plans.every(message => message.subscriptionId === adamPhone.id), "only Adam's own device");
    assert.ok(!plans.some(message => message.subscriptionId === saraPhone.id), "Sara has it off");
    const one = plans.find(message => message.payload.workoutId === adamOnly)!;
    assert.equal(one.payload.url, `/workouts?view=plan&mark=${adamOnly}`);
    assert.equal(one.payload.title, "Mark your workout");
    assert.match(one.payload.body, /^Easy run: done, skipped or pushed/);
    assert.equal(one.delivery.kind, "workout");
    assert.equal(one.delivery.dedupeKey, `web:${adamPhone.id}:workout:${adamOnly}:${today}`, "once a day per device");
    // Expo (the parked app) never gets it.
  } else {
    assert.equal(plans.length, 0, "not due yet");
    console.log("(run between 05:00 and 23:00 UTC to check the due case)");
  }
  console.log("workout reminder integration: ok");
} finally {
  if (workoutIds.length) await db.delete(workoutsTable).where(inArray(workoutsTable.id, workoutIds));
  if (householdIds.length) {
    await db.delete(userProfilesTable).where(inArray(userProfilesTable.householdId, householdIds));
    await db.delete(householdsTable).where(inArray(householdsTable.id, householdIds));
  }
  process.exit(process.exitCode ?? 0);
}

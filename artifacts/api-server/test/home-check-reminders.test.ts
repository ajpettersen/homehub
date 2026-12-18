// Home check reminders: when a home comes due, how long it shows, and the
// phone alert's words and timing. Pure: no database.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  addMonths, daysBetween, homeNameForAlert, isRemindEvery, reminderState, REMIND_EVERY, REMIND_SHOW_DAYS,
} from "../src/lib/homeCheckReminderRules";
import { isSnoozeKey } from "../src/lib/homeSnoozes";
import {
  DEFAULT_PARENT_ALERT_PREFS, dedupeKey, homeCheckDueAlert, planParentAlerts, prefsOrDefaults, pushPayload,
  type Device, type ParentAlertPrefs, type PlanInput,
} from "../src/lib/parentAlertRules";

// ── months ───────────────────────────────────────────────────────────────────
assert.equal(addMonths("2026-12-17", 3), "2027-03-17");
assert.equal(addMonths("2026-01-31", 1), "2026-02-28", "the month's last day when it's shorter");
assert.equal(addMonths("2024-01-31", 1), "2024-02-29", "a leap year");
assert.equal(addMonths("2026-01-31", 2), "2026-03-31", "counted from the start, so the 31st comes back");
assert.equal(addMonths("2026-11-30", 12), "2027-11-30");
assert.equal(addMonths("2026-10-15", 6), "2027-04-15", "across a year end");
for (const bad of ["", "2026-13-01", "2026-00-10", "2026-1-5", "tomorrow", "2026-12-17T00:00:00Z"]) assert.equal(addMonths(bad, 1), null, bad);
assert.equal(addMonths("2026-12-17", 1.5), null);
assert.equal(daysBetween("2026-12-17", "2026-12-31"), 14);
assert.equal(daysBetween("2026-03-01", "2026-02-27"), -2);
assert.equal(daysBetween("2026-03-07", "2026-03-09"), 2, "a clock change in between is still two days");

assert.deepEqual([...REMIND_EVERY], [1, 3, 6, 12]);
for (const bad of [0, 2, 4, 24, "3", null, undefined, 3.5]) assert.equal(isRemindEvery(bad), false, String(bad));

// ── when it's due ────────────────────────────────────────────────────────────
// A check finished Dec 17, reminded every 3 months.
assert.deepEqual(reminderState("2026-12-17", 3, "2026-12-17"), { dueDay: null, nextDay: "2027-03-17", showing: false }, "just done");
assert.deepEqual(reminderState("2026-12-17", 3, "2027-03-16"), { dueDay: null, nextDay: "2027-03-17", showing: false }, "the day before");
assert.deepEqual(reminderState("2026-12-17", 3, "2027-03-17"), { dueDay: "2027-03-17", nextDay: "2027-06-17", showing: true }, "the day it comes due");
assert.equal(reminderState("2026-12-17", 3, "2027-03-30").showing, true, "still showing on day 14");
assert.equal(daysBetween("2027-03-17", "2027-03-30"), REMIND_SHOW_DAYS - 1);
assert.deepEqual(reminderState("2026-12-17", 3, "2027-03-31"), { dueDay: "2027-03-17", nextDay: "2027-06-17", showing: false }, "after two weeks it stops asking");
assert.deepEqual(reminderState("2026-12-17", 3, "2027-06-17"), { dueDay: "2027-06-17", nextDay: "2027-09-17", showing: true }, "and asks again next time round");
assert.deepEqual(reminderState("2026-12-17", 3, "2027-06-20").dueDay, "2027-06-17");
// Doing the check moves the start: nothing is due until a whole time frame later.
assert.deepEqual(reminderState("2027-03-25", 3, "2027-03-26"), { dueDay: null, nextDay: "2027-06-25", showing: false });
assert.equal(reminderState("2026-01-31", 1, "2026-03-31").dueDay, "2026-03-31", "monthly from the 31st doesn't drift to the 28th");
assert.equal(reminderState("2026-12-17", 12, "2027-12-17").showing, true);
assert.equal(reminderState("2026-12-17", 1, "2027-01-17").showing, true);
assert.deepEqual(reminderState("2027-05-01", 3, "2026-12-17"), { dueDay: null, nextDay: "2027-08-01", showing: false }, "a start day in the future just waits");
assert.deepEqual(reminderState("nonsense", 3, "2026-12-17"), { dueDay: null, nextDay: null, showing: false });
assert.deepEqual(reminderState("2026-12-17", 2 as never, "2027-12-17"), { dueDay: null, nextDay: null, showing: false });
assert.equal(reminderState("1990-01-01", 1, "2026-12-17").dueDay, "2026-12-01", "decades of months are counted");

// ── the phone alert ──────────────────────────────────────────────────────────
assert.equal(homeNameForAlert("  Lake\n<b>Cabin</b>  "), "Lake b Cabin /b");
assert.equal(homeNameForAlert("x".repeat(80)).length, 40);
assert.equal(homeNameForAlert(null), "");
const due = homeCheckDueAlert({ householdId: 1, propertyId: 7, name: "Cabin", dueDay: "2027-03-17" });
assert.deepEqual(
  [due.kind, due.deliveryKind, due.key, due.entityId, due.url, due.tag, due.title, due.body],
  ["homeChecks", "parent.home-check", "home-check:7:2027-03-17", 7, "/home-check/start/7", "home-check-7", "Time for a home check", "Cabin is due for its photo check-up. Tap to start."],
);
assert.deepEqual(due.between, ["09:00", "20:00"]);
assert.ok(!due.ignoresQuiet && !due.urgent);
assert.equal(homeCheckDueAlert({ householdId: 1, propertyId: 7, name: "", dueDay: "2027-03-17" }).body, "One of your homes is due for its photo check-up. Tap to start.");
assert.ok(JSON.stringify(pushPayload(due)).length < 512);

// On by default; a row from before migration 0136 has no column and reads as on.
assert.equal(DEFAULT_PARENT_ALERT_PREFS.homeChecks, true);
assert.equal(prefsOrDefaults({ kidsAsks: true }).homeChecks, true);
assert.equal(prefsOrDefaults({ homeChecks: false }).homeChecks, false);

// Chicago, March 17 2027 (daylight time, UTC-5).
const chi = (local: string) => Date.parse(`${local}-05:00`);
const device = (subscriptionId: number, prefs: Partial<ParentAlertPrefs> = {}, extra: Partial<Device> = {}): Device => ({
  subscriptionId, householdId: 1, memberId: subscriptionId, prefs: { ...DEFAULT_PARENT_ALERT_PREFS, timezone: "America/Chicago", ...prefs }, quiet: false, ...extra,
});
const base = (over: Partial<PlanInput>): PlanInput => ({
  alerts: [due], kidAsks: { grocery: [], reward: [] }, devices: [device(1)], sent: new Set(), lastKidsPush: new Map(), now: chi("2027-03-17T12:00"), ...over,
});
assert.equal(planParentAlerts(base({})).length, 1, "midday: sent");
assert.equal(planParentAlerts(base({ now: chi("2027-03-17T08:59") })).length, 0, "not before 9");
assert.equal(planParentAlerts(base({ now: chi("2027-03-17T09:00") })).length, 1);
assert.equal(planParentAlerts(base({ now: chi("2027-03-17T19:59") })).length, 1);
assert.equal(planParentAlerts(base({ now: chi("2027-03-17T20:00") })).length, 0, "not from 8 PM: it waits for tomorrow");
assert.equal(planParentAlerts(base({ now: chi("2027-03-17T00:05") })).length, 0, "never at midnight, even with quiet hours off");
assert.equal(planParentAlerts(base({ devices: [device(1, {}, { quiet: true })] })).length, 0, "quiet hours hold it");
assert.equal(planParentAlerts(base({ devices: [device(1, { homeChecks: false })] })).length, 0, "the parent's switch");
assert.equal(planParentAlerts(base({ devices: [device(1, {}, { householdId: 2 })] })).length, 0, "another household's phone");
assert.equal(planParentAlerts(base({ sent: new Set([dedupeKey(due.key, 1)]) })).length, 0, "once per device per due day");
assert.equal(planParentAlerts(base({ devices: [device(1), device(2)], sent: new Set([dedupeKey(due.key, 1)]) })).length, 1, "the other parent's phone still gets it");
// The parent's own clock decides: the household's when they never saved one.
assert.equal(planParentAlerts(base({ devices: [device(1, { timezone: null })], zones: new Map([[1, "America/Los_Angeles"]]), now: chi("2027-03-17T10:30") })).length, 0, "8:30 in Los Angeles");
assert.equal(planParentAlerts(base({ devices: [device(1, { timezone: null })], zones: new Map([[1, "America/Los_Angeles"]]), now: chi("2027-03-17T11:30") })).length, 1);
// Alerts without a time window are untouched by it.
// No clock we know (no saved zone, and the household's reads "UTC" until someone sets one): not sent at all,
// rather than at 9 AM UTC, the middle of the night here. A parent who saved UTC themselves still gets it.
for (const zones of [undefined, new Map<number, string>(), new Map([[1, "UTC"]])]) {
  for (const hour of ["03", "10", "15", "23"]) {
    assert.equal(planParentAlerts(base({ devices: [device(1, { timezone: null })], zones, now: Date.parse(`2027-03-17T${hour}:30:00Z`) })).length, 0, `unknown clock at ${hour}:30 UTC`);
  }
}
assert.equal(planParentAlerts(base({ devices: [device(1, { timezone: "UTC" })], now: Date.parse("2027-03-17T10:30:00Z") })).length, 1, "their own UTC");
const anytime = { ...due, key: "x", between: undefined };
assert.equal(planParentAlerts(base({ alerts: [anytime], now: chi("2027-03-17T03:00") })).length, 1);

// ── Home's "Not today" ───────────────────────────────────────────────────────
assert.equal(isSnoozeKey("home-check-due:7"), true);
for (const bad of ["home-check-due:", "home-check-due:0", "home-check-due:7x", "home-check-due:-1", "home-check:7", "home-check-due:12345678901"]) assert.equal(isSnoozeKey(bad), false, bad);

// ── never the wall screen or voice ───────────────────────────────────────────
// Reminders are the signed-in app's: no kiosk or voice file reads them.
{
  const { readdir } = await import("node:fs/promises");
  const src = path.resolve(process.cwd(), "src");
  for (const dir of ["routes", "lib"]) {
    for (const name of await readdir(path.join(src, dir))) {
      if (!/^(kiosk|voice)/i.test(name)) continue;
      const text = await readFile(path.join(src, dir, name), "utf8");
      assert.ok(!/homeCheckReminder/.test(text), `${dir}/${name} must not read home check reminders`);
    }
  }
  const routes = await readFile(path.join(src, "routes", "homeChecks.ts"), "utf8");
  const handlers = routes.split(/\n(?=router\.(?:get|put)\("\/home-check-reminders)/).slice(1);
  assert.equal(handlers.length, 2);
  for (const handler of handlers) assert.match(handler.slice(0, 400), /requireApprovedLinkedAdult\(res\)/, "parents only");
}

console.log("home check reminders tests passed");

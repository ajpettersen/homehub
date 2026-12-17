import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { choreDueAgain, choreDueAgainOn, choreIsOverdue, choresToReopen, namedTimeZoneOrUtc, reopenedDueDate } from "../src/lib/choreRecurrence";

// Repeating chores come back in the household's own calendar days, never after a fixed number of hours.
const CHI = "America/Chicago"; // December: UTC-6
const at = (iso: string) => new Date(iso);
const done = (frequency: string, completedAt: string) => ({ frequency, completedAt: at(completedAt) });

// ── daily: checked off 9 pm Monday Chicago (03:00 UTC Tuesday) ──────────────
{
  const chore = done("daily", "2026-12-15T03:00:00Z"); // Mon Dec 14, 9:00 pm Chicago
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T05:59:59Z")), false, "11:59:59 pm Monday: still done");
  // Local midnight has passed, but it stays done 6 hours (see the farming check below).
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T06:00:00Z")), false, "midnight: not yet, under 6 hours");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T08:59:00Z")), false, "2:59 am: not yet");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T09:00:00Z")), true, "3 am Tuesday: back");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T13:00:00Z")), true, "7 am Tuesday: on the wall for the morning");
}
// 11:30 pm Chicago is already the next day in UTC: same answer.
{
  const chore = done("daily", "2026-12-15T05:30:00Z"); // Mon Dec 14, 11:30 pm Chicago
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T05:45:00Z")), false, "11:45 pm Monday: still done");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T11:29:00Z")), false, "5:29 am: under 6 hours");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T11:30:00Z")), true, "5:30 am Tuesday Chicago: back, before anyone is up");
  // Read in UTC it would wrongly stay done all Tuesday Chicago; the zone matters.
  assert.equal(choreDueAgain(chore, "UTC", at("2026-12-15T13:00:00Z")), false);
}
// A bedtime chore done at 9 pm, read the next morning: on the wall for the morning.
assert.equal(choreDueAgain(done("daily", "2026-12-15T03:00:00Z"), CHI, at("2026-12-15T12:00:00Z")), true, "6 am");

// ── a caller can't force a reopen by choosing a zone ────────────────────────
// Whatever zone is sent, a daily chore stays done 6 hours: at most ~4 forced check-offs a day, not ~1,400.
{
  const checkedOff = at("2026-12-15T15:00:00Z");
  const zones = ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kathmandu", "Australia/Eucla", "Etc/GMT-14", "+13:59", "-11:01", "+00:07", CHI, "UTC"];
  for (let minute = 1; minute < 6 * 60; minute += 7) {
    const now = new Date(checkedOff.getTime() + minute * 60_000);
    for (const zone of zones) assert.equal(choreDueAgain({ frequency: "daily", completedAt: checkedOff }, zone, now), false, `${zone} after ${minute} min`);
  }
  assert.equal(namedTimeZoneOrUtc("+13:59"), "UTC", "offsets count as UTC");
  assert.equal(namedTimeZoneOrUtc("America/Chicago"), "America/Chicago");
  assert.equal(namedTimeZoneOrUtc("Not/AZone"), "UTC");
  assert.equal(namedTimeZoneOrUtc("Etc/GMT-14"), "UTC");
  assert.equal(namedTimeZoneOrUtc("Asia/Kolkata"), "Asia/Kolkata", "a real name Node's list leaves out still counts");
  assert.equal(namedTimeZoneOrUtc("UTC"), "UTC");
  // A frequency that happens to be an object key ("constructor") still gets the minimum.
  assert.equal(choreDueAgain({ frequency: "constructor", completedAt: at("2026-12-15T15:00:00Z") }, "Pacific/Kiritimati", at("2026-12-15T15:30:00Z")), false);
}

// Done just after midnight: stays done the rest of that day.
assert.equal(choreDueAgain(done("daily", "2026-12-15T06:05:00Z"), CHI, at("2026-12-16T05:00:00Z")), false);
// "custom" and unknown frequencies behave like daily, as before.
assert.equal(choreDueAgainOn("custom", "2026-12-14"), "2026-12-15");

// ── weekly / biweekly: 7 / 14 local days after the day it was done ───────────
{
  const chore = done("weekly", "2026-12-13T02:00:00Z"); // Sat Dec 12, 8 pm Chicago
  assert.equal(choreDueAgainOn("weekly", "2026-12-12"), "2026-12-19");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-19T05:59:00Z")), false, "Friday 11:59 pm: not yet");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-19T06:00:00Z")), true, "Saturday midnight: back");
  assert.equal(choreDueAgainOn("biweekly", "2026-12-12"), "2026-12-26");
  assert.equal(choreDueAgainOn("weekly", "2026-12-28"), "2027-01-04", "across the new year");
}
// Across the March DST change: still a calendar week, not 168 hours.
{
  const chore = done("weekly", "2027-03-14T03:00:00Z"); // Sat Mar 13, 9 pm CST; clocks go forward Mar 14
  assert.equal(choreDueAgain(chore, CHI, at("2027-03-20T04:59:00Z")), false, "Fri Mar 19 11:59 pm CDT: not yet");
  assert.equal(choreDueAgain(chore, CHI, at("2027-03-20T05:00:00Z")), true, "Sat Mar 20 midnight CDT: back");
}

// ── monthly: the same day next month, or that month's last day ───────────────
assert.equal(choreDueAgainOn("monthly", "2026-12-14"), "2027-01-14");
assert.equal(choreDueAgainOn("monthly", "2027-01-31"), "2027-02-28");
assert.equal(choreDueAgainOn("monthly", "2028-01-31"), "2028-02-29", "leap year");
assert.equal(choreDueAgainOn("monthly", "2027-03-31"), "2027-04-30");
{
  const chore = done("monthly", "2027-02-01T04:00:00Z"); // Jan 31, 10 pm Chicago
  assert.equal(choreDueAgain(chore, CHI, at("2027-02-28T05:59:00Z")), false, "Feb 27 11:59 pm: not yet");
  assert.equal(choreDueAgain(chore, CHI, at("2027-02-28T06:00:00Z")), true, "Feb 28: back");
}

// ── a one-off never comes back; nothing without a completion ─────────────────
assert.equal(choreDueAgainOn("once", "2026-12-14"), null);
assert.equal(choreDueAgain(done("once", "2026-01-01T00:00:00Z"), CHI, at("2026-12-15T00:00:00Z")), false);
assert.equal(choreDueAgain({ frequency: "daily", completedAt: null }, CHI), false);

// ── paid work waiting for a parent is never reopened ─────────────────────────
{
  const tuesdayMorning = at("2026-12-15T13:00:00Z");
  const base = { frequency: "daily", completedAt: at("2026-12-15T03:00:00Z") };
  const chores = [
    { id: 1, status: "approved", ...base },
    { id: 2, status: "pending", ...base },
    { id: 3, status: "open", frequency: "daily", completedAt: null },
  ];
  assert.deepEqual(choresToReopen(chores, CHI, tuesdayMorning).map(chore => chore.id), [1]);
}

// ── the routes use the caller's zone, and the guarded update is unchanged ────
{
  const chores = readFileSync(path.resolve("src/routes/chores.ts"), "utf8");
  const kiosk = readFileSync(path.resolve("src/routes/kiosk.ts"), "utf8");
  assert.ok(!/completionWindowElapsed|ageHours/.test(chores), "no hour-based window left");
  assert.match(chores, /reopenDueChores\(rows\.map\(row => row\.chore\), scopedPropertyIds, timeZone\)/);
  assert.match(kiosk, /reopenDueChoresIn\(scope\.propertyIds, timeZone\)/);
  const reopen = chores.slice(chores.indexOf("export async function reopenDueChores("), chores.indexOf("export async function reopenDueChoresIn("));
  assert.match(reopen, /eq\(choresTable\.status, "approved"\),\s*eq\(choresTable\.completedAt, chore\.completedAt!\)/, "only the exact approved completion that was read is reopened");
}

// ── a chore that comes back is due on the day it came back (2026-12-17) ─────
// Before, it kept its first due date, so a daily chore done every day read "Overdue" from day two.
{
  const daily = { frequency: "daily", completedAt: at("2026-12-15T03:00:00Z"), dueDate: "2026-12-01" }; // done Mon Dec 14, 9 pm Chicago
  assert.equal(reopenedDueDate(daily, CHI), "2026-12-15", "daily: tomorrow (the Chicago day), not Dec 1");
  assert.equal(reopenedDueDate({ ...daily, dueDate: "2026-12-20" }, CHI), "2026-12-20", "a later date a parent set stays");
  assert.equal(reopenedDueDate({ ...daily, dueDate: null }, CHI), null, "no date stays no date");
  const weekly = { frequency: "weekly", completedAt: at("2026-12-15T15:00:00Z"), dueDate: "2026-12-12" };
  assert.equal(reopenedDueDate(weekly, CHI), "2026-12-22");
  assert.equal(reopenedDueDate({ frequency: "monthly", completedAt: at("2027-01-31T18:00:00Z"), dueDate: "2027-01-31" }, CHI), "2027-02-28");
  // The reopen writes it, next to status "open".
  const chores = readFileSync(path.resolve("src/routes/chores.ts"), "utf8");
  assert.match(chores, /status: "open",[\s\S]{0,200}dueDate: reopenedDueDate\(chore, timeZone\)/);
}

// ── overdue: never a daily chore, never a done one, one-offs and longer repeats past their date ──
{
  const today = "2026-12-17";
  assert.equal(choreIsOverdue({ frequency: "daily", dueDate: "2026-12-01" }, today), false, "a daily chore is today's job, not overdue");
  assert.equal(choreIsOverdue({ frequency: "weekly", dueDate: "2026-12-16" }, today), true);
  assert.equal(choreIsOverdue({ frequency: "once", dueDate: "2026-12-10" }, today), true);
  assert.equal(choreIsOverdue({ frequency: "monthly", dueDate: today }, today), false, "due today isn't overdue");
  assert.equal(choreIsOverdue({ frequency: "once", dueDate: null }, today), false);
  assert.equal(choreIsOverdue({ frequency: "weekly", dueDate: "2026-12-10", completedAt: at("2026-12-16T12:00:00Z") }, today), false);
  assert.equal(choreIsOverdue({ frequency: "weekly", dueDate: "2026-12-10", startDate: "2026-12-20" }, today), false, "not started yet");
  const kiosk = readFileSync(path.resolve("src/routes/kiosk.ts"), "utf8");
  assert.match(kiosk, /isOverdue: choreIsOverdue\(chore, today\)/, "the wall screen uses the same rule");
  assert.match(kiosk, /frequency: choresTable\.frequency,/, "and reads the frequency for it");
}

console.log("chore-recurrence tests passed");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { choreDueAgain, choreDueAgainOn, choresToReopen } from "../src/lib/choreRecurrence";

// Repeating chores come back in the household's own calendar days, never after a fixed number of hours.
const CHI = "America/Chicago"; // December: UTC-6
const at = (iso: string) => new Date(iso);
const done = (frequency: string, completedAt: string) => ({ frequency, completedAt: at(completedAt) });

// ── daily: checked off 9 pm Monday Chicago (03:00 UTC Tuesday) ──────────────
{
  const chore = done("daily", "2026-12-15T03:00:00Z"); // Mon Dec 14, 9:00 pm Chicago
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T05:59:59Z")), false, "11:59:59 pm Monday: still done");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T06:00:00Z")), true, "midnight Tuesday Chicago: back");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T13:00:00Z")), true, "7 am Tuesday: on the wall for the morning");
}
// 11:30 pm Chicago is already the next day in UTC: same answer.
{
  const chore = done("daily", "2026-12-15T05:30:00Z"); // Mon Dec 14, 11:30 pm Chicago
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T05:45:00Z")), false, "11:45 pm Monday: still done");
  assert.equal(choreDueAgain(chore, CHI, at("2026-12-15T06:00:00Z")), true, "midnight Chicago, not midnight UTC");
  // Read in UTC it would wrongly stay done all Tuesday Chicago; the zone matters.
  assert.equal(choreDueAgain(chore, "UTC", at("2026-12-15T13:00:00Z")), false);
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

console.log("chore-recurrence tests passed");

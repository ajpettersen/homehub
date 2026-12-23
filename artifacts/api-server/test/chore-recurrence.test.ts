import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CHORE_SHOW_AHEAD_DAYS, SCHEDULED_MIN_DONE_HOURS, choreDueAgain, choreDueAgainOn, choreIsOverdue, choreReopensOn, choresToReopen, missedChoreNextDue, namedTimeZoneOrUtc, nextScheduledDue, reopenedDueDate } from "../src/lib/choreRecurrence";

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
    // An up-for-grabs posting a parent posted again is kept as history, never reopened.
    { id: 4, status: "approved", ...base, upForGrabs: true },
  ];
  assert.deepEqual(choresToReopen(chores, CHI, tuesdayMorning).map(chore => chore.id), [1]);
}

// ── the routes use the caller's zone, and the guarded update is unchanged ────
{
  const chores = readFileSync(path.resolve("src/routes/chores.ts"), "utf8");
  const kiosk = readFileSync(path.resolve("src/routes/kiosk.ts"), "utf8");
  assert.ok(!/completionWindowElapsed|ageHours/.test(chores), "no hour-based window left");
  assert.match(chores, /reopenDueChores\(rows\.map\(row => row\.chore\), scopedPropertyIds, timeZone\)/);
  assert.match(kiosk, /reopenDueChoresIn\(scope\.propertyIds, timeZone[,)]/);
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
  // Weekly keeps its weekday (2026-12-17): due Sat Dec 12, done late on Tue Dec 15 → Sat Dec 19, not Tue Dec 22.
  const weekly = { frequency: "weekly", completedAt: at("2026-12-15T15:00:00Z"), dueDate: "2026-12-12" };
  assert.equal(reopenedDueDate(weekly, CHI), "2026-12-19");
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
  // An up-for-grabs copy's deadline is 24 hours after the grab (lib/choreGrabs.ts), not its due date.
  assert.equal(choreIsOverdue({ frequency: "once", dueDate: "2026-12-16", grabbedFromId: 9 }, today), false, "a copy grabbed last night");
  const kiosk = readFileSync(path.resolve("src/routes/kiosk.ts"), "utf8");
  assert.match(kiosk, /isOverdue: choreIsOverdue\(chore, today\)/, "the wall screen uses the same rule");
  assert.match(kiosk, /frequency: choresTable\.frequency,/, "and reads the frequency for it");
  assert.match(kiosk, /grabbedFromId: choresTable\.grabbedFromId,/, "and whether it's a grabbed copy");
}

// ── weekly / biweekly / monthly with a due date: shown all week, kept on their weekday (2026-12-17) ──
{
  assert.deepEqual({ ...CHORE_SHOW_AHEAD_DAYS }, { weekly: 6, biweekly: 13, monthly: 7 });
  // Due Fri Dec 18. Done early (Mon), on the day (Fri) or a day late (Sat): next is Fri Dec 25.
  for (const doneDay of ["2026-12-14", "2026-12-18", "2026-12-19"]) assert.equal(nextScheduledDue("weekly", "2026-12-18", doneDay), "2026-12-25", doneDay);
  assert.equal(nextScheduledDue("weekly", "2026-12-18", "2027-01-05"), "2027-01-08", "weeks late: the first Friday after");
  assert.equal(nextScheduledDue("weekly", "2026-12-25", "2026-12-28"), "2027-01-01", "across the new year");
  assert.equal(nextScheduledDue("biweekly", "2026-12-18", "2026-12-18"), "2027-01-01");
  assert.equal(nextScheduledDue("biweekly", "2026-12-18", "2026-12-20"), "2027-01-01");
  assert.equal(nextScheduledDue("monthly", "2027-01-31", "2027-01-31"), "2027-02-28");
  assert.equal(nextScheduledDue("monthly", "2027-01-31", "2027-03-01"), "2027-03-31", "keeps the 31st, no drift to the 28th");
  assert.equal(nextScheduledDue("monthly", "2026-12-15", "2026-12-10"), "2027-01-15", "done early");

  // Comes back the day the next occurrence's window opens, never the day it was done.
  assert.deepEqual(choreReopensOn({ frequency: "weekly", dueDate: "2026-12-18" }, "2026-12-18"), { dueOn: "2026-12-25", opensOn: "2026-12-19" });
  assert.deepEqual(choreReopensOn({ frequency: "weekly", dueDate: "2026-12-18" }, "2026-12-14"), { dueOn: "2026-12-25", opensOn: "2026-12-19" }, "done early Monday: stays done till Saturday");
  assert.deepEqual(choreReopensOn({ frequency: "weekly", dueDate: "2026-12-18" }, "2026-12-19"), { dueOn: "2026-12-25", opensOn: "2026-12-20" }, "done late Saturday: back Sunday");
  assert.deepEqual(choreReopensOn({ frequency: "monthly", dueDate: "2027-01-31" }, "2027-01-31"), { dueOn: "2027-02-28", opensOn: "2027-02-21" });
  assert.equal(choreReopensOn({ frequency: "weekly", dueDate: null }, "2026-12-18"), null, "undated: as before");
  assert.equal(choreReopensOn({ frequency: "daily", dueDate: "2026-12-18" }, "2026-12-18"), null);

  // Checked off Monday 9 am Chicago for Friday: done through Friday, back Saturday midnight with next Friday's date.
  const early = { frequency: "weekly", dueDate: "2026-12-18", completedAt: at("2026-12-14T15:00:00Z") };
  assert.equal(choreDueAgain(early, CHI, at("2026-12-19T05:59:00Z")), false, "Fri 11:59 pm: still done (can't earn it twice this week)");
  assert.equal(choreDueAgain(early, CHI, at("2026-12-19T06:00:00Z")), true, "Sat midnight: next week's is up");
  assert.equal(reopenedDueDate(early, CHI), "2026-12-25");
  // Done Friday 8 pm: Saturday's window is open, but the 18-hour floor holds it to 2 pm.
  const onTheDay = { frequency: "weekly", dueDate: "2026-12-18", completedAt: at("2026-12-19T02:00:00Z") };
  assert.equal(choreDueAgain(onTheDay, CHI, at("2026-12-19T08:00:00Z")), false, "2 am Saturday: under 18 hours");
  assert.equal(choreDueAgain(onTheDay, CHI, at("2026-12-19T19:59:00Z")), false, "1:59 pm Saturday");
  assert.equal(choreDueAgain(onTheDay, CHI, at("2026-12-19T20:00:00Z")), true, "2 pm Saturday");
  // No zone brings it back sooner: within 18 hours never, and a reopen always moves the date a week on.
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "+13:59", CHI, "UTC"]) {
    for (let minute = 1; minute < 18 * 60; minute += 11) {
      assert.equal(choreDueAgain(onTheDay, zone, new Date(onTheDay.completedAt.getTime() + minute * 60_000)), false, `${zone} +${minute}`);
    }
    assert.ok(reopenedDueDate(onTheDay, zone)! >= "2026-12-25", zone);
  }
}

// ── missed repeating chores move on; nothing else does (2026-12-17) ─────────
{
  const open = (frequency: string, dueDate: string | null, extra: Record<string, unknown> = {}) => ({ frequency, dueDate, completedAt: null, status: "open", ...extra });
  // Due Fri Dec 18: overdue on Sat Dec 19, moved to Fri Dec 25 on Sun Dec 20.
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-18"), "2026-12-19"), null, "a day overdue: still shows");
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-18"), "2026-12-20"), "2026-12-25");
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-18"), "2026-12-25"), "2026-12-25", "a week unnoticed: due today");
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-25"), "2027-01-02"), "2027-01-08", "across the new year");
  assert.equal(missedChoreNextDue(open("biweekly", "2026-12-18"), "2026-12-20"), "2027-01-01");
  assert.equal(missedChoreNextDue(open("monthly", "2027-01-31"), "2027-02-02"), "2027-02-28", "into a short month");
  assert.equal(missedChoreNextDue(open("monthly", "2026-11-30"), "2026-12-02"), "2026-12-30");
  assert.equal(missedChoreNextDue(open("daily", "2026-12-01"), "2026-12-20"), null, "daily: always today's job");
  assert.equal(missedChoreNextDue(open("custom", "2026-12-01"), "2026-12-20"), null);
  assert.equal(missedChoreNextDue(open("once", "2026-12-01"), "2026-12-20"), null, "a one-off keeps its deadline");
  assert.equal(missedChoreNextDue(open("weekly", null), "2026-12-20"), null);
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-01", { status: "pending", completedAt: at("2026-12-02T00:00:00Z") }), "2026-12-20"), null, "waiting for approval: left alone");
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-01", { upForGrabs: true }), "2026-12-20"), null);
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-01", { startDate: "2026-12-30" }), "2026-12-20"), null, "not started yet");
  // The local day decides: 11 pm Saturday Chicago is already Sunday in UTC.
  const satNight = at("2026-12-20T05:00:00Z");
  const { dateInMaintenanceTimeZone } = await import("../src/lib/maintenanceDates");
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-18"), dateInMaintenanceTimeZone(CHI, satNight)), null, "Chicago: still Saturday");
  assert.equal(missedChoreNextDue(open("weekly", "2026-12-18"), dateInMaintenanceTimeZone("UTC", satNight)), "2026-12-25", "UTC: Sunday");
  // Moving it is the due date only: never a completion or stars.
  const chores = readFileSync(path.resolve("src/routes/chores.ts"), "utf8");
  const roll = chores.slice(chores.indexOf("export async function rollMissedChores("), chores.indexOf("export async function reopenDueChoresIn("));
  assert.match(roll, /\.set\(\{ dueDate: nextDue \}\)/, "sets only the due date");
  assert.doesNotMatch(roll, /award|points|completedAt:|recordActivity/, "no stars, no completion");
  assert.match(roll, /eq\(choresTable\.status, "open"\),\s*isNull\(choresTable\.completedAt\),\s*eq\(choresTable\.dueDate, chore\.dueDate\)/, "guarded on the open row that was read");
  assert.match(chores, /rollMissedChores\(rows\.map\(row => row\.chore\), scopedPropertyIds, timeZone\)/, "the app's list moves them too");
  assert.match(chores, /rollMissedChores\(missed, propertyIds, timeZone\)/, "and the wall screen / Home");
}

// ── a floor from the check-off, whatever the due date says (security review, 2026-12-17) ──
{
  assert.deepEqual({ ...SCHEDULED_MIN_DONE_HOURS }, { weekly: 18, biweekly: 18, monthly: 498 });
  // Due date moved back to today and ticked: not back before 18 hours, so at most once a day
  // even if a due-date edit got through (it's parent-only, lib/choreEditRules.ts).
  const sneaky = { frequency: "weekly", dueDate: "2026-12-14", completedAt: at("2026-12-14T15:00:00Z") }; // Mon 9 am Chicago
  assert.equal(choreReopensOn(sneaky, "2026-12-14")!.opensOn, "2026-12-15", "its window says Tuesday");
  assert.equal(choreDueAgain(sneaky, CHI, at("2026-12-15T08:59:00Z")), false, "Tue 2:59 am: under 18 hours");
  assert.equal(choreDueAgain(sneaky, CHI, at("2026-12-15T09:00:00Z")), true, "Tue 3 am");
  // Done on the due day in the morning: next week's is still up from Saturday.
  const friday = { frequency: "weekly", dueDate: "2026-12-18", completedAt: at("2026-12-18T14:00:00Z") }; // Fri 8 am Chicago
  assert.equal(choreDueAgain(friday, CHI, at("2026-12-19T06:00:00Z")), false, "Sat midnight: 16 hours, not yet");
  assert.equal(choreDueAgain(friday, CHI, at("2026-12-19T08:00:00Z")), true, "Sat 2 am");
  // Monthly: done the day after it was due is still back in under a month, but never under ~21 days.
  const monthly = { frequency: "monthly", dueDate: "2027-02-28", completedAt: at("2027-03-01T18:00:00Z") };
  assert.equal(choreReopensOn(monthly, "2027-03-01")!.opensOn, "2027-03-21");
  assert.equal(choreDueAgain(monthly, CHI, at("2027-03-21T12:00:00Z")), false, "20 days later: under the floor");
  assert.equal(choreDueAgain(monthly, CHI, at("2027-03-22T12:00:00Z")), true);
}

// ── monthly on the 31st doesn't slide to the 28th for good ───────────────────
{
  // With a start date on the 31st, the clamped Feb 28 still means "the 31st".
  let due = "2027-01-31";
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) { due = nextScheduledDue("monthly", due, due, "2027-01-31"); seen.push(due); }
  assert.deepEqual(seen, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30"]);
  // The same through a reopen and a missed month.
  assert.equal(reopenedDueDate({ frequency: "monthly", dueDate: "2027-02-28", startDate: "2027-01-31", completedAt: at("2027-02-28T18:00:00Z") }, CHI), "2027-03-31");
  assert.equal(missedChoreNextDue({ frequency: "monthly", dueDate: "2027-02-28", startDate: "2027-01-31", completedAt: null, status: "open" }, "2027-03-05"), "2027-03-31");
  // A parent who moved it to the 15th keeps the 15th; a chore really due the 28th stays the 28th.
  assert.equal(nextScheduledDue("monthly", "2027-02-15", "2027-02-15", "2027-01-31"), "2027-03-15");
  assert.equal(nextScheduledDue("monthly", "2027-02-28", "2027-02-28", "2027-01-28"), "2027-03-28");
  // Without a start date a month-end can't be told apart from a real 28th: it stays as stored.
  assert.equal(nextScheduledDue("monthly", "2027-02-28", "2027-02-28"), "2027-03-28");
  // Across a leap February.
  assert.equal(nextScheduledDue("monthly", "2028-01-30", "2028-01-30", "2027-12-30"), "2028-02-29");
  assert.equal(nextScheduledDue("monthly", "2028-02-29", "2028-02-29", "2027-12-30"), "2028-03-30");
}

console.log("chore-recurrence tests passed");

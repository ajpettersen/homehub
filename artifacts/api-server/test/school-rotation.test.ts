// The school rotation day ("Day 3" of 1–6; owner, 2026-12-16): the narrow title parse, the calendar's days, and
// the parent-anchored count over school days.
import assert from "node:assert/strict";
import {
  cleanMark, combineRotationDays, parseSchoolCalendar, rotationDayInTitle, rotationDaysFrom, schoolDaysFrom, type SchoolMark,
} from "../src/lib/schoolCalendar";
import { anchorShouldMove, hasSchool, offDaysOf, rotationByCount, rotationCycle, rotationFor, rotationOnSchoolDay } from "../src/lib/schoolRotationRules";
import { reminderIsOn } from "../src/lib/reminders";

// ── Titles: "Day N" plus only known words ──
assert.equal(rotationDayInTitle("Day 3"), 3);
assert.equal(rotationDayInTitle("DAY 6"), 6);
assert.equal(rotationDayInTitle("Day3"), 3);
assert.equal(rotationDayInTitle("Elementary Day 1"), 1);
assert.equal(rotationDayInTitle("Elem. Day 2"), 2);
assert.equal(rotationDayInTitle("Day 4 (Rotation)"), 4);
assert.equal(rotationDayInTitle("Specials: Day 5"), 5);
assert.equal(rotationDayInTitle("Day 2 - Elementary"), 2);
assert.equal(rotationDayInTitle("K-5 Day 3"), 3);
assert.equal(rotationDayInTitle("Day 7"), null, "outside 1–6");
assert.equal(rotationDayInTitle("Day 0"), null);
assert.equal(rotationDayInTitle("Day 100 Celebration"), null);
assert.equal(rotationDayInTitle("Field Day 3"), null, "unknown words");
assert.equal(rotationDayInTitle("Day 3 of camp"), null);
assert.equal(rotationDayInTitle("Picture Day"), null);
assert.equal(rotationDayInTitle("Day"), null);
assert.equal(rotationDayInTitle("Day 1 Day 2"), null, "two days");
assert.equal(rotationDayInTitle("Spirit Day 2"), null);
assert.equal(rotationDayInTitle("No School - Day 3"), null, "a day off isn't a rotation day");
assert.equal(rotationDayInTitle("Day 1 elementary elementary elementary elementary elementary"), null, "too long to be a label");

// ── A calendar: Day events become rotation marks (number only), next to the usual kinds ──
const ics = [
  "BEGIN:VCALENDAR", "VERSION:2.0",
  "BEGIN:VEVENT", "UID:a@x", "SUMMARY:Day 1", "DTSTART;VALUE=DATE:20261214", "DTEND;VALUE=DATE:20261215", "END:VEVENT",
  "BEGIN:VEVENT", "UID:b@x", "SUMMARY:Day 2", "DTSTART;VALUE=DATE:20261215", "DTEND;VALUE=DATE:20261216", "END:VEVENT",
  "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Elementary Day 3", "DTSTART;VALUE=DATE:20261216", "DTEND;VALUE=DATE:20261217", "END:VEVENT",
  "BEGIN:VEVENT", "UID:d@x", "SUMMARY:No School", "DTSTART;VALUE=DATE:20261217", "DTEND;VALUE=DATE:20261218", "END:VEVENT",
  "BEGIN:VEVENT", "UID:e@x", "SUMMARY:Day 4", "DTSTART;VALUE=DATE:20261218", "DTEND;VALUE=DATE:20261219", "END:VEVENT",
  // Far off: kept out so rotation marks never crowd out days off.
  "BEGIN:VEVENT", "UID:f@x", "SUMMARY:Day 5", "DTSTART;VALUE=DATE:20270601", "DTEND;VALUE=DATE:20270602", "END:VEVENT",
  "END:VCALENDAR", "",
].join("\r\n");
const marks = parseSchoolCalendar(ics, new Date("2026-12-16T12:00:00Z"));
const rotations = marks.filter(mark => mark.kind === "rotation");
assert.deepEqual(rotations.map(mark => [mark.start, mark.rotationDay]), [["2026-12-14", 1], ["2026-12-15", 2], ["2026-12-16", 3], ["2026-12-18", 4]]);
assert.ok(marks.some(mark => mark.kind === "off" && mark.start === "2026-12-17"));
assert.ok(rotations.every(mark => !("title" in mark) && Object.keys(mark).sort().join() === "allDay,delayMinutes,end,kind,rotationDay,start,time"), "only dates and a number");
// Days off ignore rotation marks; rotation days come out on their own.
assert.deepEqual(schoolDaysFrom(marks, "America/Chicago", "2026-12-14", "2026-12-18").map(day => [day.date, day.kind]), [["2026-12-17", "off"]]);
assert.deepEqual(rotationDaysFrom(marks, "America/Chicago", "2026-12-15", "2026-12-18"), [{ date: "2026-12-15", day: 2 }, { date: "2026-12-16", day: 3 }, { date: "2026-12-18", day: 4 }]);
// Stored copies read back; a bad day number doesn't.
assert.equal(cleanMark(rotations[0])?.rotationDay, 1);
assert.equal(cleanMark({ ...rotations[0], rotationDay: 9 }), null);
assert.equal(cleanMark({ ...rotations[0], rotationDay: undefined }), null);
assert.equal(cleanMark({ kind: "off", allDay: true, start: "2026-12-17", end: null, time: null, delayMinutes: null })?.rotationDay, undefined);
// Two calendars that disagree about a date: left out. One that says the same: kept.
assert.deepEqual(combineRotationDays([[{ date: "2026-12-16", day: 3 }, { date: "2026-12-18", day: 4 }], [{ date: "2026-12-16", day: 3 }, { date: "2026-12-18", day: 5 }]]),
  [{ date: "2026-12-16", day: 3 }]);
{
  const twice: SchoolMark[] = [{ ...rotations[2] }, { ...rotations[2], rotationDay: 5 }];
  assert.deepEqual(rotationDaysFrom(twice, "America/Chicago", "2026-12-14", "2026-12-18"), [], "one calendar naming two days for a date");
}

// ── Counting from a parent's anchor ──
const none = new Set<string>();
const anchor = { date: "2026-12-14", day: 5 }; // Monday
assert.equal(rotationByCount(anchor, "2026-12-14", none), 5);
assert.equal(rotationByCount(anchor, "2026-12-15", none), 6);
assert.equal(rotationByCount(anchor, "2026-12-16", none), 1, "wraps after 6");
assert.equal(rotationByCount(anchor, "2026-12-21", none), 4, "the weekend doesn't count");
assert.equal(rotationByCount(anchor, "2026-12-19", none), null, "no school on Saturday");
const snowDay = new Set(["2026-12-16"]);
assert.equal(rotationByCount(anchor, "2026-12-16", snowDay), null, "a day off has no rotation day");
assert.equal(rotationByCount(anchor, "2026-12-17", snowDay), 1, "a day off doesn't use a number");
assert.equal(rotationByCount({ date: "2026-12-17", day: 1 }, "2026-12-15", snowDay), 6, "counting back skips the day off too");
assert.equal(rotationByCount({ date: "2026-12-17", day: 1 }, "2026-12-14", snowDay), 5);
assert.equal(rotationByCount({ date: "2026-12-14", day: 7 }, "2026-12-15", none), null, "a bad anchor");
assert.equal(rotationByCount(anchor, "2027-12-14", none), null, "too far to count");
// Winter break from the school calendar: two weeks off, the count picks up after it.
{
  const days = schoolDaysFrom([{ kind: "off", allDay: true, start: "2026-12-21", end: "2027-01-02", time: null, delayMinutes: null }], "America/Chicago", "2026-12-14", "2027-01-08");
  const off = offDaysOf(days);
  assert.equal(hasSchool("2026-12-24", off), false);
  assert.equal(rotationByCount({ date: "2026-12-18", day: 2 }, "2027-01-04", off), 3, "the first day back is the next day");
}
// The calendar's day wins over the count; neither: null.
assert.deepEqual(rotationFor("2026-12-16", { calendar: [{ date: "2026-12-16", day: 2 }], anchor, offDays: none }), { day: 2, source: "calendar" });
assert.deepEqual(rotationFor("2026-12-16", { calendar: [], anchor, offDays: none }), { day: 1, source: "count" });
assert.equal(rotationFor("2026-12-16", { calendar: [], anchor: null, offDays: none }), null);
// An old anchor moves forward (so the count never reaches past the 150 days of marks kept).
assert.equal(anchorShouldMove({ date: "2026-10-01", day: 1 }, "2026-12-16"), true);
assert.equal(anchorShouldMove({ date: "2026-12-01", day: 1 }, "2026-12-16"), false);

// ── Reminders that repeat on rotation days (lib/schoolRotation.ts rotationDaysOn) ──
{
  // Mon 12-14 Day 1 … from the calendar; a snow day Thursday; Friday the anchor's count.
  const offDays = new Set(["2026-12-17"]);
  const calendar = [{ date: "2026-12-14", day: 1 }, { date: "2026-12-15", day: 2 }, { date: "2026-12-16", day: 3 }];
  const both = { calendar, anchor: { date: "2026-12-14", day: 1 }, offDays };
  assert.equal(rotationOnSchoolDay("2026-12-16", both), 3, "a school day: the calendar's day");
  assert.equal(rotationOnSchoolDay("2026-12-17", both), null, "a day off: none, even with an anchor");
  assert.equal(rotationOnSchoolDay("2026-12-18", both), 4, "no calendar day: the count (the snow day used no number)");
  assert.equal(rotationOnSchoolDay("2026-12-19", both), null, "Saturday");
  assert.equal(rotationOnSchoolDay("2026-12-16", { calendar: [{ date: "2026-12-16", day: 5 }], anchor: { date: "2026-12-14", day: 1 }, offDays: new Set() }), 5, "the calendar wins over the count");
  assert.equal(rotationOnSchoolDay("2026-12-18", { calendar, anchor: null, offDays }), null, "unknown: no calendar day and no anchor");
  assert.equal(rotationOnSchoolDay("2026-12-16", { calendar: [], anchor: null, offDays: new Set() }), null);
  // A calendar can't make a day off a school day.
  assert.equal(rotationOnSchoolDay("2026-12-17", { calendar: [{ date: "2026-12-17", day: 4 }], anchor: null, offDays }), null);
  assert.equal(rotationOnSchoolDay("not a date", both), null);

  // Wings on Day 3, at 7:30: on Wednesday (today), not on Tuesday; tomorrow's (Thursday) is a snow day.
  const wings = { days: 0, onDate: null, enabled: true, rotationDays: 1 << 2 };
  const on = (date: string) => reminderIsOn(wings, date, rotationOnSchoolDay(date, both));
  assert.equal(on("2026-12-16"), true);
  assert.equal(on("2026-12-15"), false);
  assert.equal(on("2026-12-17"), false, "tomorrow, a day off: not on");
  // Counted on: 18th Day 4, 21st Day 5, 22nd Day 6, 23rd Day 1, 24th Day 2, 25th Day 3.
  assert.equal(on("2026-12-23"), false, "not the same weekday next week");
  assert.equal(on("2026-12-25"), true, "the next Day 3, by the count");
}

// The rotation the form offers: the calendar's highest Day once it has gone round twice, else 6.
assert.equal(rotationCycle([], 6), 6);
assert.equal(rotationCycle([1, 2, 3, 4, 1, 2, 3, 4].map((day, index) => ({ date: `2026-12-${10 + index}`, day })), 6), 4);
assert.equal(rotationCycle([1, 2, 3, 4].map((day, index) => ({ date: `2026-12-${10 + index}`, day })), 6), 6, "not enough days to know");
assert.equal(rotationCycle([{ date: "2026-12-10", day: 1 }, { date: "2026-12-11", day: 1 }], 6), 6);

console.log("school rotation: ok");

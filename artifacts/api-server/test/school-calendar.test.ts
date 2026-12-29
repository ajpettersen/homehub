import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  classifySchoolTitle, cleanMark, tooFrequent, combineSchoolDays, delayInTitle, looksLikeIcal, looksLikeWebPage, parseSchoolCalendar,
  schoolDayOn, schoolDayRanges, schoolDayReply, schoolDaysFrom, timeInTitle, type SchoolDay,
} from "../src/lib/schoolCalendar";
import { departureTimeWithSchool, followsSchool } from "../src/lib/departures";
import { parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";

const kinds = (title: string) => classifySchoolTitle(title).map(item => item.kind);

// Titles.
assert.deepEqual(kinds("No School"), ["off"]);
assert.deepEqual(kinds("Winter Break - No School"), ["off"]);
assert.deepEqual(kinds("Teacher Workshop - No School for Students"), ["off"]);
assert.deepEqual(kinds("Non-School Day"), ["off"], "\"school day\" inside \"non-school day\" isn't a school day");
assert.deepEqual(kinds("Labor Day"), ["off"]);
assert.deepEqual(kinds("MLK Day"), ["off"]);
assert.deepEqual(kinds("Snow Day - Schools Closed"), ["off"]);
assert.deepEqual(kinds("Picture Day"), [], "an all-day event that isn't a day off");
assert.deepEqual(kinds("Holiday Concert"), []);
assert.deepEqual(kinds("Veterans Day Assembly"), [], "many schools are open on Veterans Day");
assert.deepEqual(kinds("Snow Make-up Day"), []);
assert.deepEqual(kinds("No School for Kindergarten"), [], "only some grades off: still school");
assert.deepEqual(kinds("No School Grades K-12"), ["off"], "all grades off");
assert.deepEqual(kinds("2 Hour Late Start"), ["late"]);
assert.deepEqual(kinds("Late Start - No School for Preschool"), [], "partial; skipped rather than guessed");
assert.deepEqual(kinds("Early Release"), ["early"]);
assert.deepEqual(kinds("Half Day"), ["early"]);
assert.deepEqual(kinds("Last Day of School - Early Release"), ["last", "early"]);
assert.deepEqual(kinds("First Day for Teachers"), [], "staff days don't start the school year");
assert.equal(delayInTitle("2 Hour Late Start"), 120);
assert.equal(delayInTitle("Two-hour delay"), 120);
assert.equal(delayInTitle("90 minute late start"), 90);
assert.equal(delayInTitle("Late Start"), null);
assert.equal(timeInTitle("Early Release - 1:15 pm dismissal"), "13:15");
assert.equal(timeInTitle("Late start, school begins 10:10"), "10:10", "a bare morning time");
assert.equal(timeInTitle("Early release 12:30"), "12:30");
assert.equal(timeInTitle("Early release at 1 PM"), "13:00");
assert.equal(timeInTitle("Grades 1 2 3"), null, "bare numbers aren't times");

// Web page or calendar.
assert(looksLikeIcal("BEGIN:VCALENDAR\r\nVERSION:2.0"));
assert(!looksLikeIcal("<!DOCTYPE html><html>…"));
assert(looksLikeWebPage("\n  <!DOCTYPE html><html><head>"));
assert(looksLikeWebPage("<html lang=\"en\">"));
assert(!looksLikeWebPage("BEGIN:VCALENDAR"));

// A sample school calendar (made-up data, test/fixtures/school-calendar-sample.ics).
const text = readFileSync(path.resolve(process.cwd(), "test/fixtures/school-calendar-sample.ics"), "utf8");
const marks = parseSchoolCalendar(text, new Date("2026-12-13T12:00:00Z"));
assert(marks.every(mark => !("title" in mark)), "no titles are kept");
const zone = "America/Chicago";
const days = schoolDaysFrom(marks, zone, "2026-12-14", "2027-09-30");
const on = (date: string) => days.find(day => day.date === date) ?? null;

assert.equal(on("2026-12-17"), null, "the holiday concert is a school day");
for (const date of ["2026-12-21", "2026-12-24", "2026-12-31", "2027-01-01"]) assert.equal(on(date)?.kind, "off", `winter break ${date}`);
assert.equal(on("2026-12-26"), null, "weekends aren't listed");
assert.equal(on("2027-01-04"), null, "DTEND is exclusive: back to school Monday");
assert.deepEqual(on("2027-01-06"), { date: "2027-01-06", kind: "late", time: "09:40", delayMinutes: null }, "a weekly timed late start, its own time");
assert.equal(on("2027-01-13")?.kind, "late", "the second Wednesday");
assert.equal(on("2027-01-20")?.kind, "late");
assert.equal(on("2027-01-20")?.delayMinutes, 120);
assert.equal(on("2027-01-18")?.kind, "off", "teacher workshop");
assert.equal(on("2027-01-21"), null, "picture day");
assert.equal(on("2027-01-22"), null, "kindergarten only");
assert.equal(on("2027-01-25"), null, "make-up day");
assert.equal(on("2027-01-26"), null, "a cancelled event");
assert.equal(on("2027-01-08"), null, "a basketball game");
assert.deepEqual(on("2027-02-12"), { date: "2027-02-12", kind: "early", time: "13:15", delayMinutes: null });
assert.equal(on("2027-02-15")?.kind, "off", "Presidents' Day");
assert.equal(on("2027-03-04")?.kind, "off", "a timed two-day no-school event, first day");
assert.equal(on("2027-03-05")?.kind, "off", "and second");
assert.equal(on("2027-03-08"), null);
assert.equal(on("2027-06-10"), null, "the last day of school is a school day");
for (const date of ["2027-06-11", "2027-07-15", "2027-09-06"]) assert.equal(on(date)?.kind, "off", `summer ${date}`);
assert.equal(on("2027-09-07"), null, "first day back");

// A rule that repeats within a day is refused before it's expanded (it would build ~800,000 instances).
{
  const flood = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:flood@example.test\r\nSUMMARY:No School\r\nDTSTART:20261214T000000Z\r\nDTEND:20261214T000100Z\r\nRRULE:FREQ=DAILY;BYHOUR=${Array.from({ length: 24 }, (_, i) => i).join(",")};BYMINUTE=${Array.from({ length: 60 }, (_, i) => i).join(",")}\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:weekly@example.test\r\nSUMMARY:No School\r\nDTSTART;VALUE=DATE:20270104\r\nDTEND;VALUE=DATE:20270105\r\nRRULE:FREQ=WEEKLY;COUNT=2\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const started = Date.now();
  const floodMarks = parseSchoolCalendar(flood, new Date("2026-12-13T12:00:00Z"));
  assert(Date.now() - started < 1_000, "refused without expanding");
  assert.equal(floodMarks.length, 2, "only the ordinary weekly event");
  assert(tooFrequent({ rrule: { options: { freq: "HOURLY" } } } as never), "node-ical's word form");
  assert(tooFrequent({ rrule: { options: { freq: 4 } } } as never), "rrule.js's number form");
  assert(!tooFrequent({ rrule: { options: { freq: "WEEKLY", byDay: ["WE"] } } } as never));
}

// Settings' preview: a break is one line across weekends.
const ranges = schoolDayRanges(days);
assert.deepEqual(ranges[0], { kind: "off", from: "2026-12-21", to: "2027-01-01", time: null, delayMinutes: null });
assert(ranges.some(range => range.kind === "off" && range.from === "2027-06-11" && range.to === "2027-09-06"), "summer as one line");

// Stored marks are checked when read back.
assert.equal(cleanMark({ kind: "party", allDay: true, start: "2027-01-01", end: null }), null);
assert.deepEqual(cleanMark({ kind: "late", allDay: true, start: "2027-01-01", end: null, time: "25:00", delayMinutes: 9999 }),
  { kind: "late", allDay: true, start: "2027-01-01", end: null, time: null, delayMinutes: null });

// Two kids at two schools: off only when both are.
{
  const a: SchoolDay[] = [{ date: "2027-01-18", kind: "off", time: null, delayMinutes: null }, { date: "2027-01-19", kind: "off", time: null, delayMinutes: null }];
  const b: SchoolDay[] = [{ date: "2027-01-18", kind: "off", time: null, delayMinutes: null }, { date: "2027-01-19", kind: "late", time: null, delayMinutes: 60 }];
  const both = combineSchoolDays([a, b]);
  assert.deepEqual(both.map(day => `${day.date}:${day.kind}`), ["2027-01-18:off", "2027-01-19:late"]);
  assert.deepEqual(combineSchoolDays([a, []]), [], "one kid has school");
}

// A day kept in case of snow is a school day until the school says otherwise (2026-12-29).
{
  const off = (title: string) => classifySchoolTitle(title).some(kind => kind.kind === "off");
  for (const title of ["Snow Day if needed", "Snow Day (if needed)", "Possible Snow Day", "Potential Snow Day", "Snow Day?", "Snow Make-up Day if needed", "Snow Day Makeup", "E-Learning Day if needed", "Weather Day (as needed)"]) assert.equal(off(title), false, title);
  for (const title of ["Snow Day", "Snow Day - No School", "No School - Snow Day if needed", "No School (snow make-up day if needed)", "Winter Break (snow day if needed)", "Built-in Snow Day", "Snow Day: email your teacher if you have questions", "E-Learning Day"]) assert.equal(off(title), true, title);
}

// Why a day is off: one fixed word, never the title, and only when the title leaves no doubt.
{
  const reason = (title: string) => classifySchoolTitle(title).find(kind => kind.kind === "off")?.reason ?? null;
  assert.deepEqual(["Winter Break - No School", "Spring Break", "No School - Teacher Workshop", "No School - Labor Day", "No School", "No School - Conferences"].map(reason), ["winter", "spring", "teacher", "holiday", null, null]);
  // A day kept in case of snow isn't a snow day, and one spring holiday isn't spring break.
  assert.deepEqual(["Snow Day - No School", "Snow Day (if needed)", "Built-in Snow Day", "Potential Snow Day", "No School - Snow Day Makeup", "Spring Holiday - No School", "Spring Holidays"].map(reason), ["snow", null, null, null, null, "holiday", "spring"]);
  const mark = { kind: "off", allDay: true, start: "2026-12-21", end: "2026-12-24", time: null, delayMinutes: null };
  assert.equal(cleanMark({ ...mark, reason: "winter" })?.reason, "winter");
  assert.ok(!("reason" in cleanMark({ ...mark, reason: "Mia's surgery" })!), "a stored copy can't bring any other word");
  assert.ok(!("reason" in cleanMark({ ...mark, kind: "late", reason: "winter" })!));
  const days = schoolDaysFrom([cleanMark({ ...mark, reason: "winter" })!], zone, "2026-12-01", "2026-12-31");
  assert.ok(days.length > 0 && days.every(day => day.reason === "winter" && Object.keys(day).sort().join() === "date,delayMinutes,kind,reason,time"));
  // Two schools, two reasons: just a day off.
  const teacher = days.map(day => ({ ...day, reason: "teacher" as const }));
  assert.ok(combineSchoolDays([days, teacher]).every(day => day.kind === "off" && !("reason" in day)));
  assert.ok(combineSchoolDays([days, days]).every(day => day.reason === "winter"));
}

// Is there school?
assert.equal(schoolDayOn(days, "2027-01-18").school, false);
assert.equal(schoolDayOn(days, "2027-01-19").school, true);
assert.equal(schoolDayOn(days, "2027-01-16").school, false, "a Saturday");
assert.equal(schoolDayReply(days, "2027-01-18", "tomorrow"), "No school tomorrow.");
assert.equal(schoolDayReply(days, "2027-01-19", "today"), "Yes, there's school today.");
assert.equal(schoolDayReply(days, "2027-01-20", "tomorrow"), "Yes, school tomorrow, but it's a late start (2 hours).");
assert.equal(schoolDayReply(days, "2027-01-06", "today"), "Yes, school today, but it's a late start, starting at 9:40 AM.");
assert.equal(schoolDayReply(days, "2027-02-12", "today"), "Yes, school today, with early release at 1:15 PM.");
assert.equal(schoolDayReply(days, "2027-01-16", "tomorrow"), "No school tomorrow, it's Saturday.");
assert.match(schoolDayReply(null, "2027-01-19", "today"), /A parent can add it in Settings/);

// Departures that follow the school calendar.
{
  const WEEKDAYS = 2 | 4 | 8 | 16 | 32;
  const bus = { time: "07:10", days: WEEKDAYS, exceptions: [{ date: "2027-01-18", time: "08:00" }], enabled: true };
  const day = (date: string) => schoolDayOn(days, date).day;
  assert.equal(departureTimeWithSchool(bus, "2026-12-21", day("2026-12-21"), true), null, "no countdown over winter break");
  assert.equal(departureTimeWithSchool(bus, "2026-12-21", day("2026-12-21"), false), "07:10", "a departure that doesn't follow school still runs");
  assert.equal(departureTimeWithSchool(bus, "2027-01-19", day("2027-01-19"), true), "07:10", "an ordinary school day");
  assert.equal(departureTimeWithSchool(bus, "2027-01-20", day("2027-01-20"), true), "09:10", "2 hour late start moves it");
  assert.equal(departureTimeWithSchool(bus, "2027-01-06", day("2027-01-06"), true), null, "late start without a delay: no countdown rather than a wrong one");
  assert.equal(departureTimeWithSchool(bus, "2027-02-12", day("2027-02-12"), true), "07:10", "early release doesn't change the morning");
  assert.equal(departureTimeWithSchool(bus, "2027-01-18", day("2027-01-18"), true), "08:00", "a parent's special date wins over the calendar");
  assert.equal(departureTimeWithSchool(bus, "2027-01-19", null, true), "07:10", "no school calendar: as before");
  assert.equal(departureTimeWithSchool({ ...bus, time: "23:00" }, "2027-01-20", day("2027-01-20"), true), null, "never past midnight");
  assert.equal(followsSchool({ id: 1, name: "School bus" }, {}), true, "by name");
  assert.equal(followsSchool({ id: 2, name: "Hockey" }, {}), false);
  assert.equal(followsSchool({ id: 2, name: "Hockey" }, { 2: true }), true, "a parent's choice wins");
  assert.equal(followsSchool({ id: 1, name: "School bus" }, { 1: false }), false);
}

// Voice: "is there school tomorrow?" is the school calendar; a question about a meal at school isn't.
for (const said of ["is there school tomorrow", "is there school today", "do we have school tomorrow", "does Brody have school today", "is tomorrow a school day", "is it a late start tomorrow", "is there a snow day today"]) {
  const action = parseVoiceCommand(said);
  assert.equal(action.type === "read" && action.topic, "school_day", said);
  assert.equal(voiceNeedsAi(action, said), said.includes("Brody"), `free answer: ${said}`);
}
assert.equal((parseVoiceCommand("is there school tomorrow") as { day?: string }).day, "tomorrow");
assert.notEqual((parseVoiceCommand("is there school lunch tomorrow") as { topic?: string }).topic, "school_day");
assert.notEqual((parseVoiceCommand("what's for lunch at school") as { topic?: string }).topic, "school_day");
assert.notEqual((parseVoiceCommand("do we have hockey after school") as { topic?: string }).topic, "school_day");
assert.notEqual((parseVoiceCommand("when's the bus") as { topic?: string }).topic, "school_day");

console.log("school calendar: ok");

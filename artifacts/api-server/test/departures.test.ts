import assert from "node:assert/strict";
import {
  dayBit, daysUntil, departureTimeOn, parseCountdownInput, parseDepartureInput, parseSchoolTodayChange, parseTravelMinutes, pruneExceptions,
  schoolTodayExceptions, schoolTodayState, screenCountdowns,
} from "../src/lib/departures";
import { departuresReply, parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";

const WEEKDAYS = 2 | 4 | 8 | 16 | 32; // Monday to Friday

// Departures: weekdays, special dates with another time or none.
{
  const bus = { time: "07:10", days: WEEKDAYS, exceptions: [{ date: "2026-12-16", time: "09:10" }, { date: "2026-12-18", time: null }, { date: "2026-12-19", time: "08:00" }], enabled: true };
  assert.equal(dayBit("2026-12-13"), 1, "Sunday = 1");
  assert.equal(departureTimeOn(bus, "2026-12-14"), "07:10", "a Monday");
  assert.equal(departureTimeOn(bus, "2026-12-13"), null, "not on Sundays");
  assert.equal(departureTimeOn(bus, "2026-12-16"), "09:10", "late start");
  assert.equal(departureTimeOn(bus, "2026-12-18"), null, "no school");
  assert.equal(departureTimeOn(bus, "2026-12-19"), "08:00", "a special Saturday runs");
  assert.equal(departureTimeOn({ ...bus, enabled: false }, "2026-12-14"), null, "switched off");
  assert.deepEqual(pruneExceptions(bus.exceptions, "2026-12-18").map(item => item.date), ["2026-12-18", "2026-12-19"], "gone dates dropped (a day's grace)");
}

// One tap for today: "No school today" / "Late start" / back to normal (Calendar → Leaving).
{
  const today = "2026-12-16"; // a Wednesday
  const bus = { time: "07:10", days: WEEKDAYS, exceptions: [{ date: "2027-01-04", time: null }], enabled: true };
  const pickup = { time: "15:20", days: WEEKDAYS, exceptions: [], enabled: true };
  assert.deepEqual(parseSchoolTodayChange({ kind: "off" }), { kind: "off" });
  assert.deepEqual(parseSchoolTodayChange({ kind: "late", delayMinutes: "120" }), { kind: "late", delayMinutes: 120 });
  assert.equal(parseSchoolTodayChange({ kind: "late", delayMinutes: 45 }), null, "only the offered delays");
  assert.equal(parseSchoolTodayChange({ kind: "late" }), null);
  assert.equal(parseSchoolTodayChange({ kind: "holiday" }), null);
  assert.equal(parseSchoolTodayChange(null), null);

  const off = schoolTodayExceptions(bus, today, { kind: "off" })!;
  assert.deepEqual(off, [{ date: today, time: null, quick: true }, { date: "2027-01-04", time: null }], "today off, other dates kept");
  assert.equal(departureTimeOn({ ...bus, exceptions: off }, today), null, "no bus today");
  assert.deepEqual(schoolTodayState([{ ...bus, exceptions: off }], today), { kind: "off" });
  assert.deepEqual(schoolTodayExceptions(pickup, today, { kind: "off" }), [{ date: today, time: null, quick: true }], "no pick-up either");

  const late = schoolTodayExceptions(bus, today, { kind: "late", delayMinutes: 120 })!;
  assert.equal(departureTimeOn({ ...bus, exceptions: late }, today), "09:10", "two hours later");
  assert.deepEqual(schoolTodayState([{ ...bus, exceptions: late }], today), { kind: "late", delayMinutes: 120 });
  assert.equal(schoolTodayExceptions(pickup, today, { kind: "late", delayMinutes: 120 }), null, "an afternoon pick-up doesn't move");
  // Changing its mind: off, then a late start, replaces today's one-tap date.
  const changed = schoolTodayExceptions({ ...bus, exceptions: off }, today, { kind: "late", delayMinutes: 60 })!;
  assert.deepEqual(changed.filter(item => item.date === today), [{ date: today, time: "08:10", quick: true }]);

  // Undo the same day: only the one-tap date goes.
  assert.deepEqual(schoolTodayExceptions({ ...bus, exceptions: late }, today, { kind: "normal" }), [{ date: "2027-01-04", time: null }]);
  assert.equal(schoolTodayExceptions(bus, today, { kind: "normal" }), null, "nothing to undo");
  assert.deepEqual(schoolTodayState([bus], today), { kind: "normal" });

  // A date a parent typed wins: never overwritten, never removed.
  const typed = { ...bus, exceptions: [{ date: today, time: "08:00" }] };
  assert.equal(schoolTodayExceptions(typed, today, { kind: "off" }), null);
  assert.equal(schoolTodayExceptions(typed, today, { kind: "normal" }), null);
  assert.deepEqual(schoolTodayState([typed], today), { kind: "normal" }, "a typed date isn't the one tap");
  // Not on a day it doesn't run, nor when it's off.
  assert.equal(schoolTodayExceptions(bus, "2026-12-19", { kind: "off" }), null, "a Saturday");
  assert.equal(schoolTodayExceptions({ ...bus, enabled: false }, today, { kind: "off" }), null);
  // Past midnight never happens.
  assert.equal(schoolTodayExceptions({ ...bus, time: "11:30" }, today, { kind: "late", delayMinutes: 120 })?.find(item => item.date === today)?.time, "13:30");
  // Editing a departure in the app keeps the mark, so undo still finds it.
  const kept = parseDepartureInput({ name: "Bus", time: "07:10", days: WEEKDAYS, exceptions: late }, null);
  assert.ok(kept.ok && kept.value.exceptions.some(item => item.date === today && item.quick === true));
  const forged = parseDepartureInput({ name: "Bus", time: "07:10", days: WEEKDAYS, exceptions: [{ date: today, time: null, quick: "yes" }] }, null);
  assert.ok(forged.ok && forged.value.exceptions.every(item => !("quick" in item)), "only true marks it");
}

// Departure input checks.
{
  const ok = parseDepartureInput({ name: "  School\nbus ", time: "07:10", days: WEEKDAYS, exceptions: [{ date: "2027-01-06", time: "" }, { date: "2027-01-06", time: "09:00" }] }, null);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.name, "School bus", "one line");
    assert.deepEqual(ok.value.exceptions, [{ date: "2027-01-06", time: "09:00" }], "one entry per date, the last wins");
    assert.equal(ok.value.windowMinutes, 10, "default window");
    assert.equal(ok.value.announce, true, "announced by default");
    assert.deepEqual(ok.value.memberIds, []);
  }
  assert.equal(parseDepartureInput({ name: "Bus", time: "7:10", days: WEEKDAYS }, null).ok, false, "HH:MM only");
  assert.equal(parseDepartureInput({ name: "Bus", time: "07:10", days: 0 }, null).ok, false, "needs days");
  assert.equal(parseDepartureInput({ name: "Bus", time: "07:10", days: WEEKDAYS, windowMinutes: 45 }, null).ok, false, "window capped at 30");
  assert.equal(parseDepartureInput({ name: "Bus", time: "07:10", days: WEEKDAYS, memberIds: ["1"] }, null).ok, false, "member ids are numbers");
  const members = parseDepartureInput({ name: "Bus", time: "07:10", days: WEEKDAYS, memberIds: [3, 3, 5] }, null);
  assert.ok(members.ok && members.value.memberIds.join() === "3,5", "deduped");
  const sneaky = parseDepartureInput({ name: "Bus\u202e sub", time: "07:10", days: WEEKDAYS }, null);
  assert.ok(sneaky.ok && !/[\u202a-\u202e]/.test(sneaky.value.name), "no direction overrides");
  assert.equal(parseDepartureInput({ name: "Bus", time: "07:10", days: WEEKDAYS, exceptions: Array.from({ length: 61 }, (_, i) => ({ date: `2027-02-${String((i % 28) + 1).padStart(2, "0")}`, time: null })) }, null).ok, false, "special dates capped");
  assert.equal(parseDepartureInput({ name: "x".repeat(41), time: "07:10", days: WEEKDAYS }, null).ok, false);
  const patched = parseDepartureInput({ announce: false }, { name: "Bus", time: "07:10", days: WEEKDAYS, exceptions: [], windowMinutes: 20, announce: true, memberIds: [4], enabled: true });
  assert.ok(patched.ok && !patched.value.announce && patched.value.windowMinutes === 20 && patched.value.memberIds[0] === 4, "a PATCH keeps the rest");
}

// Countdowns: input, days left, hidden when past, nearest first.
{
  const today = "2026-12-13";
  assert.ok(parseCountdownInput({ name: "Disney", onDate: "2027-01-05", emoji: "🏰" }, null, today).ok);
  assert.ok(parseCountdownInput({ name: "Trip", onDate: "2027-01-05", emoji: "🇺🇸" }, null, today).ok, "a flag is one emoji");
  assert.equal(parseCountdownInput({ name: "Disney", onDate: "2026-12-12" }, null, today).ok, false, "not in the past");
  assert.equal(parseCountdownInput({ name: "Disney", onDate: "2031-01-01" }, null, today).ok, false, "not too far");
  assert.equal(parseCountdownInput({ name: "Disney", onDate: "2027-01-05", emoji: "hi" }, null, today).ok, false, "an icon isn't text");
  assert.equal(parseCountdownInput({ name: "Disney", onDate: "2027-01-05", emoji: "🏰🏰" }, null, today).ok, false, "one emoji");
  assert.equal(daysUntil(today, "2027-01-05"), 23);
  assert.equal(daysUntil("2027-03-13", "2027-03-15"), 2, "across a clock change");
  const shown = screenCountdowns([
    { id: "countdown:1", name: "Disney", date: "2027-01-05", emoji: "🏰", source: "countdown" },
    { id: "countdown:2", name: "Old", date: "2026-12-12", emoji: null, source: "countdown" },
    { id: "calendar:a", name: "Holden's birthday", date: "2026-12-18", emoji: null, source: "calendar" },
    { id: "calendar:b", name: "holden's birthday", date: "2026-12-18", emoji: null, source: "calendar" },
    { id: "countdown:3", name: "Today!", date: today, emoji: null, source: "countdown" },
  ], today);
  assert.deepEqual(shown.map(item => [item.name, item.daysLeft]), [["Today!", 0], ["Holden's birthday", 5], ["Disney", 23]], "past hidden, duplicates once, nearest first");
}

// Travel minutes: none or 1–180, nothing guessed.
{
  assert.deepEqual(parseTravelMinutes(null), { ok: true, value: null });
  assert.deepEqual(parseTravelMinutes(0), { ok: true, value: null });
  assert.deepEqual(parseTravelMinutes(15), { ok: true, value: 15 });
  assert.equal(parseTravelMinutes(181).ok, false);
  assert.equal(parseTravelMinutes(2.5).ok, false);
}

// Voice: the bus question has a fixed, free answer; more than that goes to the AI.
{
  for (const said of ["When's the bus?", "when is the bus", "What time is carpool", "When do we need to leave", "how long until the bus", "is it time to leave"]) {
    const action = parseVoiceCommand(said);
    assert.equal(action.type === "read" && action.topic, "departures", said);
    assert.equal(voiceNeedsAi(action, said), false, `${said}: plain`);
  }
  const forHockey = parseVoiceCommand("when do we need to leave for hockey");
  assert.equal(forHockey.type === "read" && forHockey.topic, "departures");
  assert.equal(voiceNeedsAi(forHockey, "when do we need to leave for hockey"), true, "named an event: the AI, which sees leave-by times");
  assert.notEqual((parseVoiceCommand("remind me to leave at 5") as { topic?: string }).topic, "departures", "a reminder stays a reminder");
  assert.notEqual((parseVoiceCommand("when do we leave tomorrow") as { topic?: string }).topic, "departures", "tomorrow isn't today's countdown");

  const bus = [{ name: "School bus", time: "07:10" }];
  assert.match(departuresReply(bus, [], "06:58", true), /^School bus is in 12 minutes, at 7:10\b/);
  assert.match(departuresReply(bus, [], "07:10", true), /time to go now/);
  assert.match(departuresReply(bus, [], "07:12", true), /time to go now/, "a couple of minutes' grace");
  assert.match(departuresReply(bus, [], "07:30", true), /nothing to leave for/);
  assert.match(departuresReply([], [], "07:30", false), /No departure times are set up/);
  assert.match(departuresReply([], [{ title: "Hockey", leaveBy: "15:40" }], "15:20", true), /^Leave by 3:40.* for Hockey, in 20 minutes\.$/);
  assert.match(departuresReply(bus, [{ title: "Hockey", leaveBy: "15:40" }], "06:00", true), /School bus is at 7:10.*Leave by 3:40/);
}

console.log("departures tests passed");

// "Home today" (a kid staying home from school; owner, 2026-12-22): the date
// rules (the caller's clock, midnight, old rows ignored), what Homie says, and
// that nothing on the wall screen or in voice can set it.
// Run: pnpm --filter @workspace/api-server run test:kid-home-today
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  homeOn, homeTodayCounts, homeTodayDate, homeTodaySentence, namedTimeZone, parseHomeTodayChange, parseMemberId, pruneBefore, withHomeToday,
} from "../src/lib/kidHomeTodayRules";
import { VOICE_AI_TOOLS, describeHousehold, type VoiceAiContext } from "../src/lib/voiceAi";

// --- The caller's zone: named only (a missing one isn't UTC here) ------------------------------------
assert.equal(namedTimeZone("America/Chicago"), "America/Chicago");
assert.equal(namedTimeZone("Asia/Tokyo"), "Asia/Tokyo");
assert.equal(namedTimeZone("US/Central"), "America/Chicago", "an old alias: its place's canonical name");
// Only a place's zone: UTC at 7 PM in Chicago is already tomorrow (security review, 2026-12-22).
for (const notAPlace of ["UTC", "GMT", "Etc/UTC", "Etc/GMT-14", "etc/gmt+6", "+14:00", "-05:00", " +14:00", "Z"]) {
  assert.equal(namedTimeZone(notAPlace), null, notAPlace);
}
assert.equal(namedTimeZone(undefined), null, "no zone: refused, since UTC is already tomorrow on a US evening");
assert.equal(namedTimeZone(""), null);
assert.equal(namedTimeZone("Not/AZone"), null);
assert.equal(namedTimeZone(42), null);
assert.equal(namedTimeZone("x".repeat(101)), null);

// --- Today is the household's local day, and it ends at its midnight ------------------------------------
// 9:30 PM in Minneapolis on the 22nd is already the 23rd in UTC and Tokyo.
const evening = new Date("2026-12-23T03:30:00Z");
assert.equal(homeTodayDate("America/Chicago", evening), "2026-12-22");
assert.equal(homeTodayDate("Europe/London", evening), "2026-12-23");
assert.equal(homeTodayDate("Asia/Tokyo", evening), "2026-12-23");
// One minute either side of Minneapolis's midnight.
assert.equal(homeTodayDate("America/Chicago", new Date("2026-12-23T05:59:00Z")), "2026-12-22");
assert.equal(homeTodayDate("America/Chicago", new Date("2026-12-23T06:00:00Z")), "2026-12-23");

// Only today's rows count: yesterday's switch is off at midnight with no job, and a row a parent set
// from a clock that's already tomorrow doesn't switch today on.
const rows = [
  { memberId: 4, onDate: "2026-12-22" },
  { memberId: 3, onDate: "2026-12-21" },
  { memberId: 5, onDate: "2026-12-23" },
  { memberId: 3, onDate: "2026-12-22" },
  { memberId: 4, onDate: "2026-12-22" },
];
assert.deepEqual(homeOn(rows, "2026-12-22"), [3, 4], "today's, once each, in id order");
assert.deepEqual(homeOn(rows, "2026-12-24"), [], "a day with no rows: nobody");
assert.deepEqual(homeOn([], "2026-12-22"), []);
// The day after: nobody from the day before is still home.
assert.deepEqual(homeOn([{ memberId: 3, onDate: "2026-12-22" }], homeTodayDate("America/Chicago", new Date("2026-12-23T06:00:00Z"))), []);

// Old rows are deleted on the next change, with two days of slack (a parent a day behind the screen).
assert.equal(pruneBefore("2026-12-22"), "2026-12-20");
assert.equal(pruneBefore("2027-01-01"), "2026-12-30");
assert.equal(pruneBefore("2028-03-01"), "2028-02-28");

// --- Only on a school day (PM, 2026-12-22) -----------------------------------------------------------------
{
  const day = "2026-12-22";
  const bus = { id: 1, name: "School bus", time: "07:55", days: 62, enabled: true, exceptions: [] as Array<{ date: string; time: string | null; quick?: true }> };
  const hockey = { id: 2, name: "Hockey", time: "16:30", days: 62, enabled: true, exceptions: [] as Array<{ date: string; time: string | null; quick?: true }> };
  const counts = (calendarSchoolDay: boolean, departures = [bus, hockey], departureRules: Record<string, boolean> = {}) =>
    homeTodayCounts({ calendarSchoolDay, departures, departureRules, today: day });
  assert.equal(counts(true), true, "a school day");
  assert.equal(counts(true, []), true, "no departures at all: the school calendar decides");
  assert.equal(counts(false), false, "a weekend or a school day off: nobody is home from school");
  // Calendar's one-tap "No school today" writes a quick special date with no time on the school run.
  const tapped = { ...bus, exceptions: [{ date: day, time: null, quick: true as const }] };
  assert.equal(counts(true, [tapped, hockey]), false, "the one-tap No school today");
  assert.equal(counts(true, [{ ...bus, exceptions: [{ date: day, time: "09:55", quick: true as const }] }, hockey]), true, "a one-tap late start is still school");
  assert.equal(counts(true, [{ ...bus, exceptions: [{ date: day, time: null }] }, hockey]), true, "a date a parent typed isn't the one tap");
  assert.equal(counts(true, [{ ...tapped, exceptions: [{ date: "2026-12-21", time: null, quick: true as const }] }, hockey]), true, "yesterday's tap is over");
  assert.equal(counts(true, [tapped, hockey], { 1: false }), true, "a departure a parent said doesn't follow school isn't the school run");
  assert.equal(counts(true, [{ ...hockey, exceptions: [{ date: day, time: null, quick: true as const }] }], { 2: true }), false, "one a parent said follows school is");
}

// --- Input ------------------------------------------------------------------------------------------------
assert.deepEqual(parseHomeTodayChange({ home: true }), { home: true });
assert.deepEqual(parseHomeTodayChange({ home: false, timezone: "America/Chicago" }), { home: false });
assert.equal(parseHomeTodayChange({ home: "true" }), null);
assert.equal(parseHomeTodayChange({}), null);
assert.equal(parseHomeTodayChange(null), null);
assert.equal(parseMemberId("3"), 3);
assert.equal(parseMemberId("0"), null);
assert.equal(parseMemberId("-3"), null);
assert.equal(parseMemberId("3.5"), null);
assert.equal(parseMemberId("03"), null);
assert.equal(parseMemberId("99999999999"), null);
assert.equal(parseMemberId(undefined), null);

// --- What Homie says ----------------------------------------------------------------------------------
assert.equal(homeTodaySentence([]), null);
assert.equal(homeTodaySentence(["Holden"]), "Holden is home today.");
assert.equal(homeTodaySentence(["Holden Pettersen", "Daphne"]), "Holden and Daphne are home today.", "first names only");
assert.equal(homeTodaySentence(["Holden", "Brody", "Daphne"]), "Holden, Brody and Daphne are home today.");
assert.equal(withHomeToday("Yes, there's school today.", ["Holden"]), "Yes, there's school today. Holden is home today.");
assert.equal(withHomeToday("Yes, school today, but it's a late start (2 hours).", ["Holden"]), "Yes, school today, but it's a late start (2 hours). Holden is home today.");
assert.equal(withHomeToday("Yes, there's school today.", []), "Yes, there's school today.");
assert.equal(withHomeToday("No school today.", ["Holden"]), "No school today.", "no school for anyone: nothing to add");
assert.equal(withHomeToday("No school today, it's Saturday.", ["Holden"]), "No school today, it's Saturday.");

// The AI's household data says who's home, and that it can't be changed from the screen.
const context: VoiceAiContext = {
  dateLabel: "Tuesday, December 22, 2026", localTime: "07:10", family: ["AJ", "Holden", "Daphne"], events: null,
  meals: [], chores: [], reminders: [], weather: null,
  music: { status: "ok", nowPlaying: null, speakers: [], playlists: [] }, timers: [], generalQuestions: true,
};
assert.doesNotMatch(describeHousehold(context), /Home from school/);
assert.doesNotMatch(describeHousehold({ ...context, homeToday: [] }), /Home from school/);
assert.match(describeHousehold({ ...context, homeToday: ["Holden"] }), /^Home from school today \(a parent set it in the HomeHub app; it can't be changed from here\): Holden\.$/m);

// --- Only the signed-in app sets it -----------------------------------------------------------------------
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src");
// Voice has no tool for it.
for (const tool of VOICE_AI_TOOLS as Array<{ name?: string }>) assert.doesNotMatch(String(tool.name), /home|school|absent|sick/i);
// Nothing under the wall screen or voice imports the writer or the route.
const filesIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? filesIn(path.join(dir, entry.name)) : entry.name.endsWith(".ts") ? [path.join(dir, entry.name)] : []);
for (const file of filesIn(src)) {
  const name = path.relative(src, file);
  const text = readFileSync(file, "utf8");
  const wallOrVoice = /(^|\/)(kiosk|voice)[^/]*\.ts$/i.test(name);
  if (wallOrVoice) {
    assert.doesNotMatch(text, /\bsetHomeToday\b|from\s+["'][^"']*\/homeToday["']/, `${name} must only read Home today`);
  }
  if (/setHomeToday\(/.test(text) && !name.endsWith("lib/kidHomeToday.ts")) {
    assert.equal(name, path.join("routes", "homeToday.ts"), `${name} calls setHomeToday: only routes/homeToday.ts may`);
  }
}
// The route: parents only for the change, never under /api/kiosk, mounted behind the household check.
const route = readFileSync(path.join(src, "routes/homeToday.ts"), "utf8");
assert.doesNotMatch(route, /["'`]\/kiosk/);
assert.match(route, /router\.put\("\/home-today\/:memberId", async \(req, res\) => \{\s*try \{\s*const scope = requireApprovedLinkedAdult\(res\);/);
assert.doesNotMatch(route, /req\.log\.\w+\(\{[^}]*name:/, "never logs a name");
const index = readFileSync(path.join(src, "routes/index.ts"), "utf8");
assert.ok(index.indexOf("router.use(homeTodayRouter)") > index.indexOf("router.use(requireApprovedHousehold)"), "mounted behind requireApprovedHousehold");

console.log("kid home today: ok");

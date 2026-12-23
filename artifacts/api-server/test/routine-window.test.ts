// When a kid's routine is open (src/lib/routineWindowRules.ts, and the wall
// screen's identical copy in home-hub-web src/lib/routineWindow.ts): the
// owner's 2026-12-23 asks, "No morning routine notification on non school
// days, maybe ability to turn it on once awake?" and "First hatch triggers
// morning routine". Pure rule cases, the two copies being the same, the
// routes' gates and what the summary may carry. The database side (a tick
// refused outside the window, Start again only once it closed) is in kid-routines.integration.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  HATCH_MAX_LEAD_MIN, MORNING_UNTIL_MIN, canStartAt, isMorningRoutine, nextSpanAfter, openSpanAt, routineClock, routineMinutes,
  routineWindow, tickAllowedAt, type RoutineDay, type RoutineTimes,
} from "../src/lib/routineWindowRules";
import { allowRoutineStart, ROUTINE_STARTS_PER_DAY, ROUTINE_STARTS_PER_MINUTE } from "../src/lib/kidRoutines";
import { formatRoutines, routineWhen } from "../src/lib/voiceHouseholdReads";
// The wall screen's copy, run through the same cases.
import * as screenRule from "../../home-hub-web/src/lib/routineWindow";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(path.join(here, file), "utf8");

// ── One rule, two identical copies ─────────────────────────────────────────
assert.equal(read("../../home-hub-web/src/lib/routineWindow.ts"), read("../src/lib/routineWindowRules.ts"),
  "the wall screen's routineWindow.ts and the server's routineWindowRules.ts must be byte for byte the same");

const t = (hhmm: string) => routineMinutes(hhmm)!;
const morning: RoutineTimes = { startsAt: "06:45", endsAt: "07:45" };
const SCHOOL: RoutineDay = { schoolDay: true, hatchWake: null };
const OFF: RoutineDay = { schoolDay: false, hatchWake: null };

for (const rule of [{ routineWindow, openSpanAt, canStartAt, tickAllowedAt, nextSpanAfter }, screenRule]) {
  const spans = (times: RoutineTimes, day: RoutineDay) => rule.routineWindow(times, day).spans.map(span => [routineClock(span.start), routineClock(span.end), span.by]);
  const openAt = (times: RoutineTimes, day: RoutineDay, hhmm: string) => rule.openSpanAt(rule.routineWindow(times, day), t(hhmm)) !== null;

  // 1. A school day with an earlier Hatch: opens at the Hatch, closes at its set end.
  assert.deepEqual(spans(morning, { schoolDay: true, hatchWake: "06:20" }), [["06:20", "07:45", "hatch"]]);
  assert.equal(openAt(morning, { schoolDay: true, hatchWake: "06:20" }, "06:25"), true);
  // 2. A school day with a later Hatch: the set start, as always.
  assert.deepEqual(spans(morning, { schoolDay: true, hatchWake: "07:00" }), [["06:45", "07:45", "set"]]);
  assert.deepEqual(spans(morning, SCHOOL), [["06:45", "07:45", "set"]], "no Hatch: the set window");
  // A Hatch absurdly early (a 3 am feed) is ignored, as the School morning view's guard does.
  assert.deepEqual(spans(morning, { schoolDay: true, hatchWake: "03:00" }), [["06:45", "07:45", "set"]]);
  assert.deepEqual(spans(morning, { schoolDay: true, hatchWake: "03:45" }), [["03:45", "07:45", "hatch"]], "three hours before still counts");
  // 3. A day off with a Hatch: nothing at 6:45; open from the Hatch for as long as the set window.
  const hatchOff: RoutineDay = { schoolDay: false, hatchWake: "08:10" };
  assert.deepEqual(spans(morning, hatchOff), [["08:10", "09:10", "hatch"]]);
  assert.equal(openAt(morning, hatchOff, "06:45"), false, "the winter-break 6:45 pop-up");
  assert.equal(openAt(morning, hatchOff, "08:10"), true);
  assert.equal(openAt(morning, hatchOff, "09:10"), false, "an hour, like 6:45–7:45");
  assert.deepEqual(spans(morning, { schoolDay: false, hatchWake: "11:30" }), [["11:30", "12:00", "hatch"]], "never past noon");
  assert.deepEqual(spans(morning, { schoolDay: false, hatchWake: "12:30" }), [], "a Hatch after noon doesn't open the morning");
  assert.equal(rule.canStartAt(rule.routineWindow(morning, hatchOff), t("08:30")), false, "already open: no Start");
  assert.equal(rule.canStartAt(rule.routineWindow(morning, hatchOff), t("07:30")), true, "before the Hatch, a kid already up can Start");
  // 4. A day off with Start.
  assert.deepEqual(spans({ ...morning, startedAt: "09:05" }, OFF), [["09:05", "10:05", "start"]]);
  assert.equal(rule.canStartAt(rule.routineWindow({ ...morning, startedAt: "09:05" }, OFF), t("09:30")), false, "open: nothing to start");
  // Once that window has closed, any kid can Start it again (an early or accidental tap mustn't lock the others out).
  assert.equal(rule.canStartAt(rule.routineWindow({ ...morning, startedAt: "09:05" }, OFF), t("10:05")), true);
  assert.equal(rule.canStartAt(rule.routineWindow({ ...morning, startedAt: "05:30" }, OFF), t("07:00")), true, "a 5:30 tap closed at 6:30");
  // The screen's clock may be a little behind the server's: a kid who just tapped Start sees it open.
  assert.equal(openAt({ ...morning, startedAt: "09:05" }, OFF, "09:03"), true);
  assert.equal(openAt({ ...morning, startedAt: "09:05" }, OFF, "09:02"), false);
  assert.equal(rule.nextSpanAfter(rule.routineWindow({ ...morning, startedAt: "09:05" }, OFF), t("09:04")), null, "no 'Next: Morning 9:05' once started");
  assert.equal(openAt(morning, { schoolDay: false, hatchWake: "08:10" }, "08:09"), false, "a Hatch opens on its minute");
  assert.deepEqual(spans({ ...morning, startedAt: "11:40" }, OFF), [["11:40", "12:00", "start"]], "never past noon");
  // Started before the Hatch went off and still open then: that was the opening; the Hatch doesn't open it again.
  assert.deepEqual(spans({ ...morning, startedAt: "07:30" }, hatchOff), [["07:30", "08:30", "start"]]);
  // An early tap whose window closed before the Hatch: the Hatch still opens it (and pops up).
  assert.deepEqual(spans({ ...morning, startedAt: "05:30" }, { schoolDay: false, hatchWake: "07:00" }), [["05:30", "06:30", "start"], ["07:00", "08:00", "hatch"]]);
  assert.equal(openAt({ ...morning, startedAt: "05:30" }, { schoolDay: false, hatchWake: "07:00" }, "07:10"), true);
  assert.deepEqual(spans({ ...morning, startedAt: "06:00" }, { schoolDay: false, hatchWake: "07:00" }), [["06:00", "07:00", "start"], ["07:00", "08:00", "hatch"]], "closed on the Hatch's minute");
  // Slept through the Hatch's hour, then Start: open again from the Start.
  assert.deepEqual(spans({ ...morning, startedAt: "09:30" }, hatchOff), [["08:10", "09:10", "hatch"], ["09:30", "10:30", "start"]]);
  // 5. A day off with neither: closed all day; Start from three hours before the set start until noon.
  assert.deepEqual(spans(morning, OFF), []);
  assert.equal(openAt(morning, OFF, "06:45"), false);
  assert.equal(openAt(morning, OFF, "07:00"), false);
  assert.equal(rule.canStartAt(rule.routineWindow(morning, OFF), t("06:45")), true);
  assert.equal(rule.canStartAt(rule.routineWindow(morning, OFF), t("03:44")), false, "too early");
  assert.equal(rule.canStartAt(rule.routineWindow(morning, OFF), t("03:45")), true);
  assert.equal(rule.canStartAt(rule.routineWindow(morning, OFF), t("11:59")), true);
  assert.equal(rule.canStartAt(rule.routineWindow(morning, OFF), t("12:00")), false, "from noon, the morning's over");
  assert.equal(rule.canStartAt(rule.routineWindow(morning, SCHOOL), t("06:00")), false, "a school day opens by itself");
  assert.equal(rule.nextSpanAfter(rule.routineWindow(morning, OFF), t("06:00")), null, "no 'Next: Morning 6:45' on a day off");
  assert.deepEqual(rule.nextSpanAfter(rule.routineWindow(morning, hatchOff), t("06:00")), { start: t("08:10"), end: t("09:10"), by: "hatch" });
  // 6. Home today (#284) is per kid on a school day, applied on top of this rule (the screen drops a home kid's
  //    morning routine from the pop-up and Home): the window itself is the school day's, unchanged.
  assert.deepEqual(spans(morning, { schoolDay: true, hatchWake: "06:30" }), [["06:30", "07:45", "hatch"]]);
  // 7. A weekend the routine isn't scheduled on never reaches the rule (runsOn leaves it out); one that is
  //    (a Saturday routine) is a day off: Hatch or Start.
  assert.deepEqual(spans(morning, { schoolDay: false, hatchWake: "08:00" }), [["08:00", "09:00", "hatch"]]);

  // Not a morning routine: its set window, school or not, Hatch or not.
  const bedtime: RoutineTimes = { startsAt: "19:30", endsAt: "20:30" };
  assert.deepEqual(spans(bedtime, OFF), [["19:30", "20:30", "set"]]);
  assert.deepEqual(spans(bedtime, { schoolDay: true, hatchWake: "06:30" }), [["19:30", "20:30", "set"]]);
  assert.equal(rule.canStartAt(rule.routineWindow(bedtime, OFF), t("19:00")), false);
  assert.deepEqual(spans({ startsAt: "11:59", endsAt: "13:00" }, OFF), [], "starts before noon: a morning one");
  assert.deepEqual(spans({ startsAt: "12:00", endsAt: "13:00" }, OFF), [["12:00", "13:00", "set"]]);

  // What the server takes: while it's open, give or take; a school morning from three hours before until noon
  // (the School morning view can be up before the routine opens, and a late kid finishes there before the bus).
  const allowed = (times: RoutineTimes, day: RoutineDay, hhmm: string) => rule.tickAllowedAt(rule.routineWindow(times, day), t(hhmm));
  assert.equal(allowed(morning, OFF, "06:50"), false, "a day off nobody started: refused");
  assert.equal(allowed(morning, hatchOff, "08:09"), true, "two minutes early (clocks differ)");
  assert.equal(allowed(morning, hatchOff, "08:07"), false);
  assert.equal(allowed(morning, hatchOff, "09:14"), true, "a tap in flight as it closes");
  assert.equal(allowed(morning, hatchOff, "09:15"), false);
  assert.equal(allowed(morning, SCHOOL, "03:44"), false);
  assert.equal(allowed(morning, SCHOOL, "06:00"), true);
  assert.equal(allowed(morning, SCHOOL, "11:59"), true);
  assert.equal(allowed(morning, SCHOOL, "12:00"), false);
  // After school and bedtime: any time, as before this rule (finishing bedtime late still counts).
  assert.equal(allowed(bedtime, SCHOOL, "19:28"), true);
  assert.equal(allowed(bedtime, SCHOOL, "20:40"), true);
  assert.equal(allowed(bedtime, OFF, "08:00"), true);
  assert.equal(allowed({ startsAt: "15:30", endsAt: "16:30" }, OFF, "17:15"), true);
}

assert.equal(isMorningRoutine("06:45"), true);
assert.equal(isMorningRoutine("12:00"), false);
assert.equal(isMorningRoutine("bad"), false);
assert.equal(MORNING_UNTIL_MIN, 12 * 60);
assert.equal(HATCH_MAX_LEAD_MIN, 180, "the same guard as the School morning view's MORNING_MAX_LEAD_MIN");
assert.match(read("../../home-hub-web/src/components/kiosk/schoolMorningView.ts"), /MORNING_MAX_LEAD_MIN = 3 \* 60;/);
assert.equal(routineMinutes("24:00"), null);
assert.equal(routineMinutes("7:05"), null);
assert.equal(routineClock(t("07:05")), "07:05");

// The routes and lib/routineDay.ts load the logger: quiet, and without pino's dev transport (it can't run bundled).
process.env.NODE_ENV = "production";
process.env.LOG_LEVEL = "silent";
process.env.KIOSK_PAIRING_KEY = "a-pairing-key-for-tests-only";
const { minuteInZone } = await import("../src/lib/routineDay");

// The screen's clock in its own zone.
assert.equal(minuteInZone("America/Chicago", new Date("2026-12-23T13:50:00Z")), 7 * 60 + 50);
assert.equal(minuteInZone("UTC", new Date("2026-12-23T00:05:00Z")), 5);

// ── Start's limits ─────────────────────────────────────────────────────────
for (let i = 0; i < ROUTINE_STARTS_PER_MINUTE; i++) assert.ok(allowRoutineStart(77, 5_000_000 + i));
assert.equal(allowRoutineStart(77, 5_000_000 + 10), false, "a few a minute");
assert.ok(allowRoutineStart(76, 5_000_000), "per household");
let day = 0;
for (let at = 6_000_000; allowRoutineStart(75, at); at += 61_000) day++;
assert.equal(day, ROUTINE_STARTS_PER_DAY, "and a day's worth");

// ── Homie's read ───────────────────────────────────────────────────────────
assert.deepEqual(routineWhen({ ...morning, startedAt: null }, SCHOOL), {}, "a plain school day: the set window");
assert.match(routineWhen({ ...morning, startedAt: null }, { schoolDay: true, hatchWake: "06:20" }).when ?? "", /06:20–07:45, opened early by the Hatch/);
assert.match(routineWhen({ ...morning, startedAt: null }, OFF).when ?? "", /no school today: not open yet; it opens with the first Hatch wake-up, or when a kid taps Start/);
assert.match(routineWhen({ ...morning, startedAt: "09:05" }, OFF).when ?? "", /no school today: open 09:05–10:05/);
assert.deepEqual(routineWhen({ startsAt: "19:30", endsAt: "20:30", startedAt: null }, OFF), {}, "bedtime keeps its window");
assert.match(formatRoutines([{ name: "Morning", kidName: "Sam", startsAt: "06:45", endsAt: "07:45", finished: false, steps: [{ text: "Teeth", done: false }], when: "no school today: open 09:05–10:05" }]),
  /Sam's Morning \(no school today: open 09:05–10:05\): 0 of 1 done/);
assert.match(formatRoutines([{ name: "Morning", kidName: "Sam", startsAt: "07:00", endsAt: "08:00", finished: true, steps: [] }]), /\(07:00–08:00\)/, "no `when`: the set window, as before");

// ── The routes: behind the home screen's gate, and what they carry ─────────
const routes = read("../src/routes/kioskRoutines.ts");
assert.match(routes, /router\.post\("\/kiosk\/routines\/:id\/start", requireKioskPairing,/, "Start is a home-screen route");
assert.match(routes, /router\.post\("\/kiosk\/routines\/:id\/steps\/:stepId", requireKioskPairing,/);
assert.match(routes, /allowRoutineStart\(scope\.householdId\)/, "Start is rate-limited");
assert.match(routes, /markRoutineStep\(db, \{[^}]*\bat \}\)/, "every tick is checked against the window");
assert.doesNotMatch(routes, /req\.log\.\w+\(\{[^}]*(schoolDay|hatch|timezone|startedAt)/, "logs carry no times or day");
const summary = read("../src/routes/kiosk.ts");
assert.match(summary, /routineDay: \{ schoolDay: serverSchoolDay, hatchWake: await routineHatchWake \}/, "the summary carries a yes/no and a time only");

// Over HTTP: a browser that isn't a paired home screen can't Start or tick (the gate answers first).
const { default: router } = await import("../src/routes/kioskRoutines");
const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { log: unknown }).log = { info() {}, warn() {}, error() {} }; next(); });
app.use("/api", router);
const server = http.createServer(app);
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;
// A made-up screen id, kept apart from the cookie's "s." so the whole cookie never appears as one
// string: together they look like a HashiCorp Vault token to GitHub's secret scanning.
const madeUpScreenId = "AbCdEfGhIjKlMnOpQrStUvWx";
try {
  for (const [route, cookie] of [
    ["/api/kiosk/routines/1/start", undefined],
    ["/api/kiosk/routines/1/start", `homehub_kiosk=s.${madeUpScreenId}.9999999999999.forged`],
    ["/api/kiosk/routines/1/steps/1", undefined],
  ] as const) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({ timezone: "America/Chicago", schoolDay: false, done: true }),
    });
    assert.equal(response.status, 401, `${route} without a paired screen`);
  }
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

console.log("routine window tests passed");

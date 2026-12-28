// The wall screen's pop-ups and Home's small pills (src/lib/kioskPopups.ts):
// a thermostat alert, a routine starting, "leave by", rain on the way.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// "@/lib/x" → src/lib/x.ts, as Vite resolves it (the game hype's sounds import that way).
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

const {
  POPUP_FORGET_MS, POPUP_SHOW_MS, isQuietHour, leavePill, popupMemoryAfter, leavePopups, openRoutineGroups, rainArriving, rainPopups,
  doorbellPopups, popupOrder, routinePill, routinePopups, thermostatPill, thermostatPopups,
} = await import("../src/lib/kioskPopups.ts");

const today = "2026-12-14";
const at = (hhmm) => { const d = new Date(2026, 11, 14); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };

// Quiet hours: no chimes from 10 pm to 6 am.
assert.equal(isQuietHour(at("21:59")), false);
assert.equal(isQuietHour(at("22:00")), true);
assert.equal(isQuietHour(at("05:59")), true);
assert.equal(isQuietHour(at("06:00")), false);

// Thermostats: one pop-up per alert (cold first), the sign-in notice last; the pill shows the worst one.
const cold = { name: "Living room", place: "Cabin", kind: "low", temperature: 48, unit: "F" };
const offline = { name: "Upstairs", place: "Home", kind: "offline", temperature: null, unit: "F" };
assert.deepEqual(thermostatPopups(null), []);
assert.deepEqual(thermostatPopups({ alerts: [] }), []);
const thermo = thermostatPopups({ alerts: [offline, cold], needsParent: true });
assert.deepEqual(thermo.map(item => item.key), ["thermostat:Cabin:Living room:low", "thermostat:Home:Upstairs:offline", "thermostat:sign-in"]);
assert.equal(thermo[0].title, "Cabin · Living room is down to 48°");
assert.equal(thermo[0].speak, "Heads up: the cabin living room is down to 48 degrees.");
assert.equal(thermo[2].speak, undefined, "the sign-in notice only chimes");
const pill = thermostatPill({ alerts: [offline, cold], needsParent: true });
assert.equal(pill.text, "48° +2");
assert.equal(pill.popupKey, "thermostat:Cabin:Living room:low", "the pill waits while its pop-up is up");
assert.equal(thermostatPill({ alerts: [], needsParent: true }).text, "Sign in");
assert.equal(thermostatPill({ alerts: [] }), null);

// Routines: open now only, grouped by name; the pop-up only in the first 15 minutes of the window.
const routine = (kidName, name, startsAt, endsAt, finished = false) => ({ id: `${kidName}${name}`, name, kidName, startsAt, endsAt, finished, done: finished ? 4 : 1, total: 4 });
const routines = [
  routine("Ava", "Morning", "07:30", "08:30"), routine("Ben", "Morning", "07:30", "08:30", true),
  routine("Ava", "Bedtime", "19:30", "20:30"),
];
assert.deepEqual(openRoutineGroups(routines, at("07:29")), [], "not open yet");
assert.deepEqual(openRoutineGroups(routines, at("08:00")).map(group => group.name), ["Morning"], "tonight's bedtime isn't open at 8 am");
const [popup] = routinePopups(routines, at("07:31"), today);
assert.equal(popup.title, "Time for the morning routine");
assert.equal(popup.detail, "Ava · Ben · until 8:30");
assert.equal(popup.key, "routine:Morning:07:30:2026-12-14");
assert.deepEqual(routinePopups(routines, at("07:46"), today), [], "a screen opened mid-routine doesn't pop it up");
assert.equal(routinePill(routines, at("08:10"), today).text, "Morning · Ava", "names who's still going");
assert.equal(routinePill([...routines, routine("Cal Smith", "Morning", "07:30", "08:30")], at("08:10"), today).text, "Morning · Ava & Cal");
assert.equal(routinePill([...routines, routine("Cal", "Morning", "07:30", "08:30"), routine("Dee", "Morning", "07:30", "08:30")], at("08:10"), today).text, "Morning · Ava +2");
assert.equal(routinePill(routines.map(r => ({ ...r, finished: true })), at("08:10"), today), null, "everyone finished: no pill");
assert.equal(routinePill(routines, at("12:00"), today), null);

// Leave by: a pill from an hour before, a pop-up from 15 minutes before.
const hockey = { id: "h", title: "Hockey", start: at("16:15").toISOString(), allDay: false, travelMinutes: 35 };
assert.equal(leavePill([hockey], at("14:30")), null, "more than an hour before leaving");
assert.equal(leavePill([hockey], at("15:00")).text, "Leave 3:40 · Hockey");
assert.deepEqual(leavePopups([hockey], at("15:00")), [], "no pop-up 40 minutes ahead");
const [leave] = leavePopups([hockey], at("15:30"));
assert.equal(leave.title, "Leave by 3:40 for Hockey");
assert.equal(leave.detail, "in 10 min");
assert.equal(leavePill([hockey], at("15:30")).popupKey, leave.key);

// Rain: only while the server says rain is near, from the first wet hour ahead, never when it's already falling.
const hourly = (wetFrom) => Array.from({ length: 24 }, (_, h) => ({ time: `${today}T${String(h).padStart(2, "0")}:00`, code: h >= wetFrom ? 61 : 2 }));
assert.equal(rainArriving({ radar: false, hourly: hourly(15) }, at("14:30")), null, "no radar flag, no pop-up");
assert.equal(rainArriving({ radar: true, hourly: hourly(14) }, at("14:30")), null, "already raining");
assert.equal(rainArriving({ radar: true, hourly: hourly(15) }, at("14:30")).minutes, 30);
assert.equal(rainPopups({ radar: true, hourly: hourly(15) }, at("14:30"))[0].title, "Rain in about 30 min");
assert.equal(rainPopups({ radar: true, hourly: hourly(15) }, at("14:05"))[0].title, "Rain around 3 PM", "nearly an hour off: the hour");
assert.equal(rainPopups({ radar: true, hourly: hourly(17) }, at("14:30"))[0].title, "Rain around 5 PM");
assert.deepEqual(rainPopups({ radar: true, hourly: hourly(20) }, at("14:30")), [], "more than 3 hours off");
const snow = hourly(15).map(hour => ({ ...hour, code: hour.code === 61 ? 73 : hour.code }));
assert.equal(rainPopups({ radar: true, hourly: snow }, at("14:40"))[0].title, "Snow in about 20 min");
// Over means gone: rain that started, everyone finished, an alert that cleared.
assert.deepEqual(rainPopups({ radar: true, hourly: hourly(14) }, at("14:30")), [], "rain arrived: its pop-up goes");
assert.deepEqual(rainPopups({ radar: false, hourly: hourly(15) }, at("14:30")), [], "the server says rain is no longer near: it goes");
assert.deepEqual(routinePopups(routines.map(r => ({ ...r, finished: true })), at("07:31"), today), [], "everyone finished: the pop-up goes");
assert.equal(thermostatPill({ alerts: [] }), null, "alert cleared: no pill");

// The screen's memory: a cleared alert that comes back pops up (and chimes) again.
{
  const T = Date.parse("2026-12-14T12:00:00Z");
  const item = { key: "thermostat:Home:Garage:low" };
  let mem = popupMemoryAfter({}, [item], T);
  assert.deepEqual(mem[item.key], { seen: T, last: T, said: false, closed: false });
  mem = { ...mem, [item.key]: { ...mem[item.key], said: true } };
  assert.equal(popupMemoryAfter(mem, [item], T + 20_000), null, "nothing new to save every tick");
  // The screen looks every minute while it's up.
  for (let t = T + 60_000; t <= T + POPUP_SHOW_MS; t += 60_000) mem = popupMemoryAfter(mem, [item], t) ?? mem;
  assert.equal(mem[item.key].said, true, "still the same pop-up, said once");
  const closedByTime = popupMemoryAfter(mem, [item], T + POPUP_SHOW_MS + 1);
  assert.equal(closedByTime[item.key].closed, true, "still going after 5 minutes: the pop-up closes, the pill stays");
  // It clears: gone from the list. A brief gap (a refresh that missed) keeps it, so it isn't said twice.
  const gap = popupMemoryAfter(closedByTime, [], T + POPUP_SHOW_MS + 60_000) ?? closedByTime;
  assert.equal(popupMemoryAfter(gap, [item], T + POPUP_SHOW_MS + 90_000)[item.key].said, true, "back after a short gap: not repeated");
  // Gone for longer: forgotten, and raised again later it's new.
  const later = T + POPUP_SHOW_MS + POPUP_FORGET_MS + 120_000;
  assert.deepEqual(popupMemoryAfter(gap, [], later), {}, "forgotten");
  assert.deepEqual(popupMemoryAfter(gap, [item], later)[item.key], { seen: later, last: later, said: false, closed: false }, "raised again: pops up and chimes anew");
}

// Someone at the door: an allowed doorbell can be opened, any other just says someone's there.
assert.deepEqual(doorbellPopups(null), []);
const [door] = doorbellPopups({ id: "abc", at: "2026-12-14T18:00:00Z", cameraKey: "key12345", name: "Front Door" });
assert.equal(door.title, "Someone's at the front door");
assert.equal(door.cameraKey, "key12345");
assert.equal(door.key, "doorbell:abc");
assert.equal(door.detail, "Tap to see who it is");
const [plain] = doorbellPopups({ id: "def", at: "2026-12-14T18:00:00Z", cameraKey: null, name: null });
assert.equal(plain.title, "Someone's at the door");
assert.equal(plain.cameraKey, undefined, "a doorbell not on the wall screen opens nothing");
assert.equal(plain.detail, undefined);
assert.equal(doorbellPopups({ id: "g", at: "", cameraKey: "k", name: "Ring Video Doorbell" })[0].title, "Someone's at the door");
assert.equal(doorbellPopups({ id: "h", at: "", cameraKey: "k", name: "Lakeside" })[0].title, "Someone's at the lakeside door");

// The newer answer: a ring and motion at allowed cameras, ring first; motion is soft (a note, no line) and opens its camera.
const both = doorbellPopups({ events: [
  { id: "m1", kind: "motion", at: "2026-12-23T18:00:05Z", cameraKey: "driveKey", name: "Driveway Cam" },
  { id: "r1", kind: "ring", at: "2026-12-23T18:00:00Z", cameraKey: "frontKey", name: "front door" },
] });
assert.deepEqual(both.map(item => item.key), ["doorbell:r1", "motion:m1"]);
assert.equal(both[0].title, "Someone's at the front door");
assert.equal(both[0].speak, "Someone's at the front door.");
assert.equal(both[0].soft, undefined);
const motion = both[1];
assert.equal(motion.kind, "doorbell", "a tap opens the camera through the same path as a ring");
assert.equal(motion.title, "Motion at the driveway");
assert.equal(motion.cameraKey, "driveKey");
assert.equal(motion.soft, true);
assert.equal(motion.speak, undefined, "nothing said for motion");
assert.equal(motion.tone, "sky");
assert.equal(doorbellPopups({ events: [{ id: "m2", kind: "motion", at: "", cameraKey: "k", name: "Sport Court" }] })[0].title, "Motion at the sport court");
assert.equal(doorbellPopups({ events: [{ id: "m3", kind: "motion", at: "", cameraKey: "k", name: "Ring Camera" }] })[0].title, "Motion at a camera");
assert.deepEqual(doorbellPopups({ events: [{ id: "m4", kind: "motion", at: "", cameraKey: null, name: "Yard" }] }), [], "motion without an allowed camera never shows");
assert.deepEqual(doorbellPopups({ events: [{ id: "x", kind: "siren", at: "", cameraKey: "k", name: "Yard" }] }), [], "nothing but rings and motion");
assert.deepEqual(doorbellPopups({ events: [] }), []);
// When more are up than fit: someone at the door, then a thermostat alert, then leaving and a game (as given), then
// motion, then the rest as given.
{
  const game = { key: "game:x", kind: "game", tone: "primary", title: "Wolves · tip-off at 7:00", silent: true };
  const ordered = popupOrder([
    ...doorbellPopups({ events: [
      { id: "m9", kind: "motion", at: "", cameraKey: "driveKey", name: "Driveway" },
      { id: "r9", kind: "ring", at: "", cameraKey: "frontKey", name: "Front Door" },
    ] }),
    { key: "rain:x", kind: "rain", tone: "sky", title: "Rain" },
    thermo[0],
    { key: "leave:x", kind: "leave", tone: "primary", title: "Leave" },
    game,
    { key: "routine:x", kind: "routine", tone: "primary", title: "Morning" },
  ]);
  assert.deepEqual(ordered.map(item => item.key), ["doorbell:r9", thermo[0].key, "leave:x", "game:x", "motion:m9", "rain:x", "routine:x"]);
  assert.deepEqual(popupOrder([]), []);

  // Two show, and a hype stops when its game card isn't one of them (lib/kioskGameHype.ts hypeCardHidden).
  const { hypeCardHidden } = await import("../src/lib/kioskGameHype.ts");
  const ring = doorbellPopups({ events: [{ id: "r8", kind: "ring", at: "", cameraKey: "frontKey", name: "Front Door" }] });
  const twoMotions = doorbellPopups({ events: [
    { id: "m7", kind: "motion", at: "", cameraKey: "driveKey", name: "Driveway" },
    { id: "m8", kind: "motion", at: "", cameraKey: "yardKey", name: "Backyard" },
  ] });
  const shownKeys = items => popupOrder(items).slice(0, 2).map(item => item.key);
  assert.equal(hypeCardHidden(game.key, shownKeys([...twoMotions, game])), false, "a busy driveway doesn't stop the hype");
  assert.equal(hypeCardHidden(game.key, shownKeys([...ring, ...twoMotions, game])), false, "nor does someone at the door alone");
  assert.equal(hypeCardHidden(game.key, shownKeys([...ring, thermo[0], game])), true, "someone at the door with a thermostat alert does");
  // The cartoon stage covers pop-ups: a new ring, alert or "leave by" alone ends the show; motion, rain and what was up before don't.
  const { hypeInterrupted } = await import("../src/lib/kioskGameHype.ts");
  const { urgentPopupKeys } = await import("../src/lib/kioskPopups.ts");
  const none = new Set();
  assert.equal(hypeInterrupted(none, urgentPopupKeys([...ring, game])), true, "someone at the door alone");
  assert.equal(hypeInterrupted(none, urgentPopupKeys([thermo[0], game])), true, "a thermostat alert alone");
  assert.equal(hypeInterrupted(none, urgentPopupKeys([{ key: "leave:x", kind: "leave" }, game])), true, "time to leave");
  assert.equal(hypeInterrupted(none, urgentPopupKeys([...twoMotions, { key: "rain:x", kind: "rain" }, { key: "routine:x", kind: "routine" }, game])), false, "nothing urgent");
  assert.equal(hypeInterrupted(new Set([thermo[0].key]), urgentPopupKeys([thermo[0], game])), false, "it was up already when they tapped");
  assert.equal(hypeInterrupted(new Set([thermo[0].key]), urgentPopupKeys([...ring, thermo[0], game])), true, "but a ring after that isn't");
  assert.equal(hypeInterrupted(none, ["weather:w1"]), true, "a weather warning");
  assert.equal(hypeInterrupted(null, ["weather:w1"]), false, "nothing playing");
  assert.deepEqual(shownKeys([...twoMotions, thermo[0]]), [thermo[0].key, "motion:m7"], "two motions and an alert: the alert, then the first motion");
}

// The same ring keeps its key across the old and new answers, so a deploy doesn't chime it twice.
assert.equal(doorbellPopups({ events: [{ id: "abc", kind: "ring", at: "2026-12-14T18:00:00Z", cameraKey: "key12345", name: "Front Door" }] })[0].key, door.key);

// The screen's reading of the server's answer (components/kiosk/useKioskDoorbell.ts).
const { readDoorAnswer } = await import("../src/components/kiosk/useKioskDoorbell.ts");
assert.equal(readDoorAnswer(null), null);
const read = readDoorAnswer({ doorbell: null, events: [
  { id: "r1", kind: "ring", at: "2026-12-23T18:00:00Z", cameraKey: "frontKey", name: "front door", extra: "dropped" },
  { id: "bad", kind: "siren", at: "2026-12-23T18:00:00Z", cameraKey: "k", name: "x" },
  { id: "m1", kind: "motion", at: "2026-12-23T18:00:05Z", cameraKey: "driveKey", name: "Driveway" },
], v: "AbC_12-xyz", waitMs: 0 });
assert.deepEqual(read, {
  door: { events: [
    { id: "r1", kind: "ring", at: "2026-12-23T18:00:00Z", cameraKey: "frontKey", name: "front door" },
    { id: "m1", kind: "motion", at: "2026-12-23T18:00:05Z", cameraKey: "driveKey", name: "Driveway" },
  ] },
  tag: "AbC_12-xyz",
  waitMs: 0,
});
// An older server: one ring, no tag, the old 20-second poll.
assert.deepEqual(readDoorAnswer({ doorbell: { id: "abc", at: "2026-12-14T18:00:00Z", cameraKey: null, name: null } }), {
  door: { events: [{ id: "abc", kind: "ring", at: "2026-12-14T18:00:00Z", cameraKey: null, name: null }] }, tag: null, waitMs: 20_000,
});
assert.deepEqual(readDoorAnswer({ doorbell: null, events: [], v: "none", waitMs: 20_000 }).door, { events: [] });
assert.equal(readDoorAnswer({ events: [], v: "not a tag!", waitMs: -5 }).tag, null);
assert.equal(readDoorAnswer({ events: [], v: "none", waitMs: 999_999 }).waitMs, 20_000);
console.log("kiosk popup tests passed");

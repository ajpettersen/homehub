import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLEAR_GAP_F, DEFAULT_WARN_F, HOT_GAP_MS, MAX_RAISES_PER_DAY, REARM_MS, SUSTAIN_MS, SUSTAIN_SLACK_MS, clearBelowF, clearForNewWarning, evaluateTabletHeat,
  formatTabletHeat, heatBand, parseBatteryReport, parseWarnF, tabletHeatReply, takeReportSlot, type HeatState,
} from "../src/lib/tabletHeat";
import { isTabletHeatQuestion, normalizeTranscript, parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (file: string) => readFileSync(path.join(here, "../src", file), "utf8");
const MIN = 60_000;

// ── what the page may send ──────────────────────────────────────────────────
assert.deepEqual(parseBatteryReport({ temperatureF: 97.34, percent: 100, charging: "charging" }), { temperatureF: 97.3, percent: 100, charging: "charging" });
assert.deepEqual(parseBatteryReport({ temperatureF: 97 }), { temperatureF: 97, percent: null, charging: null });
// Extra fields are dropped, not stored.
assert.deepEqual(parseBatteryReport({ temperatureF: 97, percent: null, charging: null, note: "<script>", householdId: 9 }), { temperatureF: 97, percent: null, charging: null });
for (const bad of [
  null, [], "97", { temperatureF: "97" }, { temperatureF: Number.NaN }, { temperatureF: Infinity }, { temperatureF: 159 }, { temperatureF: -5 },
  { temperatureF: 97, percent: 101 }, { temperatureF: 97, percent: 50.5 }, { temperatureF: 97, percent: "50" },
  { temperatureF: 97, charging: "toString" }, { temperatureF: 97, charging: "CHARGING" }, { temperatureF: 97, charging: 1 },
]) assert.equal(parseBatteryReport(bad), null, JSON.stringify(bad));

assert.equal(parseWarnF(113), 113);
assert.equal(parseWarnF(104), 104);
assert.equal(parseWarnF(122), 122);
for (const bad of [103, 123, 113.5, "113", null, undefined]) assert.equal(parseWarnF(bad), null);
assert.equal(DEFAULT_WARN_F, 113);
assert.equal(clearBelowF(113), 111, "the same clear point as the tablet's banner (#158)");
assert.equal(CLEAR_GAP_F, 2);

// ── the alert rule ──────────────────────────────────────────────────────────
const cool: HeatState = { warnF: 113, reportedAt: null, hotSince: null, coolSince: null, alertStartedAt: null, alertPeakF: null, alertClearedAt: null };
const step = (state: HeatState, f: number, now: number): HeatState => {
  const result = evaluateTabletHeat(state, f, now);
  return { ...state, reportedAt: now, hotSince: result.hotSince, coolSince: result.coolSince, alertStartedAt: result.alertStartedAt, alertPeakF: result.alertPeakF, alertClearedAt: result.alertClearedAt };
};

// One hot reading isn't enough: it has to stay at the warning for two minutes.
let s = step(cool, 114, 0);
assert.equal(s.hotSince, 0);
assert.equal(s.alertStartedAt, null);
s = step(s, 114, MIN);
assert.equal(s.alertStartedAt, null);
let r = evaluateTabletHeat(s, 115, SUSTAIN_MS);
assert.equal(r.raised, true);
assert.equal(r.alertPeakF, 115);
s = step(s, 115, SUSTAIN_MS);

// Reports about a minute apart, a little early, still count as two minutes (the kiosk tester saw 119.9 s).
let early = step(cool, 114, 0);
early = step(early, 114, 59_950);
assert.notEqual(step(early, 114, 119_900).alertStartedAt, null);
assert.equal(step(step(cool, 114, 0), 114, SUSTAIN_MS - SUSTAIN_SLACK_MS - 1).alertStartedAt, null);

// Dipping below the warning restarts the wait.
let d = step(cool, 113, 0);
d = step(d, 112.9, MIN);
assert.equal(d.hotSince, null);
d = step(d, 113, 2 * MIN);
d = step(d, 113, 3 * MIN);
assert.equal(d.alertStartedAt, null, "only one minute hot since the dip");
d = step(d, 113, 4 * MIN);
assert.notEqual(d.alertStartedAt, null);

// Hot readings far apart (the page was closed) don't count as staying hot.
let g = step(cool, 116, 0);
g = step(g, 116, HOT_GAP_MS + 1);
assert.equal(g.alertStartedAt, null);
assert.equal(g.hotSince, HOT_GAP_MS + 1);

// Up: stays up between the clear point and the warning, peak follows, clears below 111.
s = step(s, 117, 3 * MIN);
assert.equal(s.alertPeakF, 117);
s = step(s, 111, 4 * MIN);
assert.notEqual(s.alertStartedAt, null, "111 is not below the clear point");
assert.equal(s.alertPeakF, 117);
// One cool reading (a glitch, or a forged report) isn't enough: it has to stay below for two minutes.
r = evaluateTabletHeat(s, 110.9, 4 * MIN + 30_000);
assert.equal(r.cleared, false);
s = step(s, 110.9, 4 * MIN + 30_000);
assert.notEqual(s.alertStartedAt, null);
// Back up at the clear point restarts that wait.
let up = step(s, 112, 5 * MIN);
assert.equal(up.coolSince, null);
assert.notEqual(step(up, 110, 6 * MIN).alertStartedAt, null);
s = step(s, 110.5, 5 * MIN);
assert.notEqual(s.alertStartedAt, null);
r = evaluateTabletHeat(s, 109, 6 * MIN + 30_000);
assert.equal(r.cleared, true);
assert.equal(r.raised, false);
s = step(s, 109, 6 * MIN + 30_000);
assert.equal(s.alertStartedAt, null);
assert.equal(s.coolSince, null);
assert.equal(s.alertClearedAt, 6 * MIN + 30_000);
s = { ...s, alertClearedAt: 5 * MIN };

// Anti-flapping: soon after a clear, back at 113 for minutes doesn't raise it again; 114 does.
let f = step(s, 113, 6 * MIN);
f = step(f, 113, 7 * MIN);
f = step(f, 113, 9 * MIN);
assert.equal(f.alertStartedAt, null);
f = step(f, 114, 10 * MIN);
assert.notEqual(f.alertStartedAt, null);
// After REARM_MS, the plain warning raises it again.
let late = step({ ...cool, alertClearedAt: 0 }, 113, REARM_MS);
late = step(late, 113, REARM_MS + SUSTAIN_MS);
assert.notEqual(late.alertStartedAt, null);

// A parent's own warning temperature moves both lines.
let p = step({ ...cool, warnF: 106 }, 107, 0);
p = step(p, 107, SUSTAIN_MS);
assert.notEqual(p.alertStartedAt, null);
assert.equal(step(step(p, 104.5, SUSTAIN_MS + MIN), 104.5, 2 * SUSTAIN_MS + MIN).alertStartedAt, p.alertStartedAt);
assert.equal(step(step(p, 103.9, SUSTAIN_MS + MIN), 103.9, 2 * SUSTAIN_MS + MIN).alertStartedAt, null);

// At most MAX_RAISES_PER_DAY a day, however it flaps.
let capped = step({ ...cool, raisesToday: MAX_RAISES_PER_DAY }, 120, 0);
capped = step(capped, 120, SUSTAIN_MS);
assert.equal(capped.alertStartedAt, null);
assert.notEqual(step(step({ ...cool, raisesToday: MAX_RAISES_PER_DAY - 1 }, 120, 0), 120, SUSTAIN_MS).alertStartedAt, null);
// Raising the warning clears an alert that's now below the clear point; never raises one.
assert.equal(clearForNewWarning({ ...p, warnF: 113, temperatureF: 107 }, 10 * MIN).cleared, true);
assert.equal(clearForNewWarning({ ...p, warnF: 108, temperatureF: 107 }, 10 * MIN).cleared, false);
assert.equal(clearForNewWarning({ ...cool, warnF: 104, temperatureF: 107 }, 10 * MIN).raised, false);
assert.equal(clearForNewWarning({ ...cool, warnF: 104, temperatureF: 107 }, 10 * MIN).alertStartedAt, null);

// ── fine, warm, too hot ─────────────────────────────────────────────────────
assert.equal(heatBand(97, 113), "fine");
assert.equal(heatBand(103.9, 113), "fine");
assert.equal(heatBand(104, 113), "warm");
assert.equal(heatBand(112.9, 113), "warm");
assert.equal(heatBand(113, 113), "hot");
const now = 1_000 * MIN;
const reading = (temperatureF: number, ago = 0) => ({ temperatureF, percent: 100, charging: "charging" as const, reportedAt: now - ago });
assert.equal(tabletHeatReply(reading(96.8), 113, now), "The tablet's battery is 97 degrees. That's fine.");
assert.equal(tabletHeatReply(reading(108), 113, now), "The tablet's battery is 108 degrees. That's warm, but fine.");
assert.equal(tabletHeatReply(reading(115), 113, now), "The tablet's battery is 115 degrees. That's too hot: check the airflow behind the frame.");
assert.equal(tabletHeatReply(reading(99, 45 * MIN), 113, now), "The last reading, 45 minutes ago, had the tablet's battery at 99 degrees. That's fine.");
assert.match(tabletHeatReply(null, 113, now), /don't have a temperature from the tablet/);
// While the parents' alert is still up, a cooling tablet isn't called "fine".
assert.equal(tabletHeatReply(reading(105), 113, now, true), "The tablet's battery is 105 degrees. It's cooling down; the heat alert clears once it stays below 111 degrees.");
assert.match(tabletHeatReply(reading(115), 113, now, true), /too hot/);
assert.match(formatTabletHeat(reading(105), 113, now, true), /heat alert is up until it stays below 111°F\.$/);
assert.equal(formatTabletHeat(reading(101), 113, now), "Wall tablet battery: 101°F (fine), warning at 113°F, read just now, 100% charged, charging.");
assert.match(formatTabletHeat({ ...reading(114), charging: "not_charging" }, 113, now), /114°F \(too hot\).*not charging\.$/);

// ── "Homie, how hot is the tablet?" ─────────────────────────────────────────
for (const said of [
  "how hot is the tablet", "how hot is the tablet?", "is the tablet too hot", "what's the tablet's temperature", "tablet temperature",
  "is the tablet overheating", "how warm is the screen", "is the screen overheating", "what's the battery temperature",
  "how hot is the wall screen", "is the battery hot",
]) {
  const action = parseVoiceCommand(said);
  assert.deepEqual(action, { type: "read", topic: "tablet_heat", mealType: null }, said);
  assert.equal(voiceNeedsAi(action, said), false, `${said} is answered for free`);
}
for (const said of [
  "how hot is it outside", "is it hot today", "what's the temperature", "show the temperature on the screen", "what's the weather",
  "is it warm in the cabin", "how hot will it be tomorrow", "what's the temperature in the kitchen", "what's for hot lunch",
  "set a timer for the screen", "is the screen on",
  // Thermostat questions have none of the tablet's words (voiceCommands.ts must not name thermostats: test:thermostat-alerts).
  "what's the thermostat temperature", "is the thermostat too hot", "how warm is the thermostat",
]) {
  assert.equal(isTabletHeatQuestion(normalizeTranscript(said)), false, said);
  const action = parseVoiceCommand(said);
  assert.ok(!(action.type === "read" && action.topic === "tablet_heat"), said);
}

// ── the kiosk route ─────────────────────────────────────────────────────────
assert.equal(takeReportSlot(7, "tablet", 0), true);
assert.equal(takeReportSlot(7, "tablet", 30_000), false);
assert.equal(takeReportSlot(8, "tablet", 30_000), true, "per household");
assert.equal(takeReportSlot(7, "tablet", 45_000), true);
// Another paired browser can't use up the tablet's turn…
assert.equal(takeReportSlot(9, "laptop", 0), true);
assert.equal(takeReportSlot(9, "tablet", 1_000), true);
// …but a household takes at most 4 a minute from all its screens.
assert.equal(takeReportSlot(9, "a", 2_000), true);
assert.equal(takeReportSlot(9, "b", 3_000), true);
assert.equal(takeReportSlot(9, "c", 4_000), false);
assert.equal(takeReportSlot(9, "c", 60_001), true);
const route = src("routes/kioskTablet.ts");
assert.match(route, /router\.post\("\/kiosk\/tablet-battery", requireKioskPairing,/);
assert.match(route, /req\.is\("application\/json"\) \? parseBatteryReport\(req\.body\)/);
assert.doesNotMatch(route, /router\.(get|put|patch|delete)\(/, "one write route, nothing else");
// The reading is never logged: only an error's name.
assert.doesNotMatch(route.replace(/\/\/.*$/gm, ""), /req\.log\.[a-z]+\(\{[^}]*(report|temperature|body)/);
assert.match(src("app.ts"), /app\.use\("\/api\/kiosk\/tablet-battery", express\.json\(\{ limit: "1kb" \}\)\);/);
// Mounted with the other kiosk routes, before the signed-in household check; the settings route after it.
const index = src("routes/index.ts");
assert.ok(index.indexOf("router.use(kioskTabletRouter)") < index.indexOf("router.use(requireApprovedHousehold)"));
assert.ok(index.indexOf("router.use(tabletHeatRouter)") > index.indexOf("router.use(requireApprovedHousehold)"));

console.log("tablet heat tests passed");

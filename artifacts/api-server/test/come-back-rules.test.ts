// What comes back to a parent while it's still happening (lib/comeBackRules.ts),
// and the pushes it makes (lib/parentAlertRules.ts). No database, no network.
// Run: pnpm --filter @workspace/api-server run test:come-backs
import assert from "node:assert/strict";
import {
  DAILY_KINDS, ITEM_KEY_PATTERN, TABLET_AGAIN_MS, THERMOSTAT_AGAIN_MS, comeBackZone, comesBackDaily, dailyComeBack,
  dailyMarkTime, dailyPushUntil, nextDailyComeBack, tabletItemKey, thermostatItemKey, timedComeBack, zonedTime,
} from "../src/lib/comeBackRules";
import {
  DEFAULT_PARENT_ALERT_PREFS, activityPushTag, connectionAgainAlert, connectionAlert, dedupeKey, homeCheckAgainAlert,
  homeCheckDueAlert, homeCheckPushTag, lastKidsPushKey, planParentAlerts, ringBatteryAgainAlert, ringBatteryAlert,
  againSentFrom, tabletAgainAlert, tabletHotAlert, tabletOkAlert, thermostatAgainAlert, thermostatClearedAlert, thermostatRaisedAlert,
  timedQuiet, withoutAccounts, type Device, type KidAsk, type ParentAlertPrefs, type PlanInput,
} from "../src/lib/parentAlertRules";
import { ACTIONABLE_KINDS } from "../src/lib/activityFeed";
import { THERMOSTAT_BOOT_HOLD_MS, thermostatRepeatsReady } from "../src/lib/comeBackRules";

const H = 60 * 60_000;
const CHI = "America/Chicago";
const at = (iso: string) => Date.parse(iso);
const prefs: ParentAlertPrefs = { ...DEFAULT_PARENT_ALERT_PREFS, timezone: CHI };

// ── the daily mark: 9 AM on the parent's clock, or when quiet hours end ──────
assert.equal(dailyMarkTime(prefs), "09:00");
assert.equal(dailyMarkTime({ ...prefs, quietStart: "21:00", quietEnd: "09:30" }), "09:30", "9 AM inside quiet hours: when they end");
assert.equal(dailyMarkTime({ ...prefs, quietHours: false, quietStart: "21:00", quietEnd: "09:30" }), "09:00", "quiet hours off");

// Wall-clock times in a zone, across daylight saving.
assert.equal(zonedTime("2026-12-16", "09:00", CHI), at("2026-12-16T15:00:00Z"), "CST");
assert.equal(zonedTime("2026-07-16", "09:00", CHI), at("2026-07-16T14:00:00Z"), "CDT");
assert.equal(zonedTime("2026-03-08", "09:00", CHI), at("2026-03-08T14:00:00Z"), "the morning clocks go forward");
assert.equal(zonedTime("2026-11-01", "09:00", CHI), at("2026-11-01T15:00:00Z"), "the morning clocks go back");
assert.equal(zonedTime("2026-12-16", "09:00", "Not/AZone"), at("2026-12-16T09:00:00Z"), "an unusable zone: UTC");

// dailyComeBack(since, now): never the day it started; the latest 9 AM since.
assert.equal(dailyComeBack("2026-12-16", at("2026-12-16T22:00:00Z"), prefs, CHI), null, "4 PM the day it started: not yet");
assert.equal(dailyComeBack("2026-12-16", at("2026-12-17T14:59:00Z"), prefs, CHI), null, "8:59 the next morning: not yet");
assert.deepEqual(dailyComeBack("2026-12-16", at("2026-12-17T15:00:00Z"), prefs, CHI), { day: "2026-12-17", at: at("2026-12-17T15:00:00Z") }, "9 AM the next day");
assert.deepEqual(dailyComeBack("2026-12-16", at("2026-12-18T04:00:00Z"), prefs, CHI), { day: "2026-12-17", at: at("2026-12-17T15:00:00Z") }, "that evening: still today's");
assert.deepEqual(dailyComeBack("2026-12-16", at("2026-12-18T14:00:00Z"), prefs, CHI), { day: "2026-12-17", at: at("2026-12-17T15:00:00Z") }, "before 9 the day after: yesterday's");
assert.deepEqual(dailyComeBack("2026-12-16", at("2026-12-18T15:30:00Z"), prefs, CHI)?.day, "2026-12-18", "and again each morning");
const lateQuiet = { ...prefs, quietStart: "21:00", quietEnd: "09:30" };
assert.equal(dailyComeBack("2026-12-16", at("2026-12-17T15:15:00Z"), lateQuiet, CHI), null, "9:15 is still quiet for this parent");
assert.equal(dailyComeBack("2026-12-16", at("2026-12-17T15:30:00Z"), lateQuiet, CHI)?.day, "2026-12-17", "9:30, quiet over");

// A read of one of Home's own rows lasts until the next 9 AM.
assert.equal(nextDailyComeBack(at("2026-12-17T14:00:00Z"), prefs, CHI), at("2026-12-17T15:00:00Z"), "read at 8: back at 9");
assert.equal(nextDailyComeBack(at("2026-12-17T15:00:00Z"), prefs, CHI), at("2026-12-18T15:00:00Z"), "read at 9: back tomorrow");
assert.equal(nextDailyComeBack(at("2026-12-18T05:00:00Z"), prefs, CHI), at("2026-12-18T15:00:00Z"), "read at 11 PM: back in the morning");
assert.equal(nextDailyComeBack(at("2026-03-07T20:00:00Z"), prefs, CHI), at("2026-03-08T14:00:00Z"), "over the spring change");

// Whose clock: theirs, else the household's (never its unset "UTC"), else Home's browser.
assert.equal(comeBackZone(prefs, "America/New_York"), CHI);
assert.equal(comeBackZone({ timezone: null }, "America/New_York"), "America/New_York");
assert.equal(comeBackZone({ timezone: null }, "UTC"), null, "an unset household zone: unknown, no push");
assert.equal(comeBackZone({ timezone: null }, undefined, "America/Denver"), "America/Denver", "Home's own browser zone");

// ── timed: thermostats every 4 hours, the tablet every hour ──────────────────
const now = at("2026-12-16T18:00:00Z");
const thermo = (over: Partial<Parameters<typeof timedComeBack>[0]>) =>
  timedComeBack({ kind: "low", lastAt: now - 3 * H, lastF: 50, nowF: 50, now, quiet: false, ...over });
assert.equal(thermo({}), null, "3 hours after the last notice: not yet");
assert.equal(thermo({ lastAt: now - THERMOSTAT_AGAIN_MS + 60_000 }), null, "a minute short of 4 hours");
assert.equal(thermo({ lastAt: now - THERMOSTAT_AGAIN_MS }), "again", "4 hours, still past the limit");
assert.equal(thermo({ lastAt: now - 9 * H, quiet: true }), null, "quiet hours hold a repeat");
assert.equal(thermo({ lastAt: now - 10 * 60_000, nowF: 45 }), "worse", "5°F colder: at once");
assert.equal(thermo({ lastAt: now - 10 * 60_000, nowF: 45, quiet: true }), "worse", "5°F colder: even in quiet hours");
assert.equal(thermo({ lastAt: now - 10 * 60_000, nowF: 45.1 }), null, "4.9°F colder: waits for its 4 hours");
assert.equal(thermo({ lastAt: now - 10 * 60_000, nowF: 56 }), null, "warmer isn't worse");
assert.equal(thermo({ kind: "high", lastF: 84, nowF: 89, lastAt: now - 60_000 }), "worse", "hot: 5°F hotter");
assert.equal(thermo({ kind: "high", lastF: 84, nowF: 79, lastAt: now - 60_000 }), null, "hot: cooler isn't worse");
assert.equal(thermo({ lastAt: now - 60_000, nowF: null }), null, "no reading now: no worse");
assert.equal(thermo({ kind: "offline", lastF: null, nowF: null, lastAt: now - THERMOSTAT_AGAIN_MS }), "again", "still not reporting");
const tablet = (over: Partial<Parameters<typeof timedComeBack>[0]>) =>
  timedComeBack({ kind: "tablet", lastAt: now - TABLET_AGAIN_MS, lastF: null, nowF: null, now, quiet: false, ...over });
assert.equal(tablet({}), "again", "the tablet still hot after an hour");
assert.equal(tablet({ lastAt: now - TABLET_AGAIN_MS + 60_000 }), null);
assert.equal(tablet({ quiet: true }), null, "held by quiet hours");

// ── what comes back daily, and never ─────────────────────────────────────────
for (const kind of ["request.grocery", "request.reward", "money.ask", "connection.broken", "ring.battery-low", "maintenance.kid_job"]) {
  assert.equal(comesBackDaily(kind), true, kind);
}
for (const kind of ["doorbell.ring", "calendar.idea", "chore.done", "grocery.added", "thermostat.low", "tablet.hot", "thermostat.ok"]) {
  assert.equal(comesBackDaily(kind), false, `${kind}: never daily`);
}
for (const kind of DAILY_KINDS) assert.ok((ACTIONABLE_KINDS as readonly string[]).includes(kind), `${kind} is a Needs a look kind`);

// Keys stored in home_item_returns fit migration 0153's check.
for (const key of [thermostatItemKey(12), tabletItemKey(at("2026-12-16T18:00:00Z"))]) {
  assert.ok(ITEM_KEY_PATTERN.test(key), key);
  assert.ok(/^[a-z][a-z0-9:-]{1,59}$/.test(key), `${key} passes the table's check`);
}

// ── push tags, so reading in the app closes the push ─────────────────────────
assert.equal(activityPushTag({ id: 5, kind: "thermostat.low" }, 12), "thermo-12");
assert.equal(activityPushTag({ id: 5, kind: "thermostat.low" }, null), null, "a cleared alert: nothing to close");
assert.equal(activityPushTag({ id: 5, kind: "tablet.hot" }), "tablet-heat");
assert.equal(activityPushTag({ id: 5, kind: "connection.broken" }), "conn-5 conn-still", "its own push, and the morning's grouped one");
assert.equal(activityPushTag({ id: 5, kind: "ring.battery-low" }), "ring-battery-5 ring-battery-still");
assert.equal(activityPushTag({ id: 5, kind: "request.grocery" }), "kids-grocery");
assert.equal(activityPushTag({ id: 5, kind: "money.ask" }), "kids-money");
assert.equal(activityPushTag({ id: 5, kind: "chore.done" }), null);
const coldRow = { id: 12, householdId: 1, kind: "low" as const, name: "Main floor", place: "Cabin", temperatureF: 51.6, limitF: 55 };
const firstCold = thermostatRaisedAlert(coldRow);
assert.equal(firstCold.tag, activityPushTag({ id: 1, kind: "thermostat.low" }, 12), "the activity row's tag is the push's");
assert.equal(tabletHotAlert(1, now, 116).tag, "tablet-heat");
assert.ok(activityPushTag({ id: 40, kind: "connection.broken" })!.split(" ").includes(connectionAlert({ id: 40, householdId: 1, label: "Spotify", problem: "reconnect", link: null })!.tag));
assert.ok(activityPushTag({ id: 8, kind: "ring.battery-low" })!.split(" ").includes(ringBatteryAlert({ id: 8, householdId: 1, name: "Front Door", detail: null }).tag));
assert.equal(homeCheckDueAlert({ householdId: 1, propertyId: 3, name: "Cabin", dueDay: "2026-12-16" }).tag, homeCheckPushTag(3));
for (const tag of ["thermo-12", "tablet-heat", "conn-5", "ring-battery-5", "kids-grocery", "home-check-3"]) {
  assert.ok(/^[a-z][a-z0-9-]{0,39}$/.test(tag), `${tag} fits the service worker's pattern`);
}

// ── the pushes ───────────────────────────────────────────────────────────────
const device = (subscriptionId: number, clerkId: string, over: Partial<ParentAlertPrefs> = {}, extra: Partial<Device> = {}): Device => ({
  subscriptionId, householdId: 1, memberId: subscriptionId, clerkId, prefs: { ...prefs, ...over }, quiet: false, ...extra,
});
const base = (over: Partial<PlanInput>): PlanInput => ({
  alerts: [], kidAsks: { grocery: [], reward: [] }, devices: [], sent: new Set(), lastKidsPush: new Map(), now, ...over,
});

// A thermostat that came back to AJ: his phones get "still cold", Emily's don't (she hasn't been told again).
const backAt = now - 30_000;
const again = thermostatAgainAlert(coldRow, { clerkId: "aj", at: backAt, readingF: 47 });
assert.equal(again.title, "Cabin is still cold");
assert.match(again.body, /47°F/, "says the reading now");
assert.equal(again.tag, firstCold.tag, "the same tag: it replaces the first push on the phone");
let plans = planParentAlerts(base({ alerts: [firstCold, again], devices: [device(1, "aj"), device(2, "emily")], sent: new Set([dedupeKey(firstCold.key, 1)]) }));
assert.deepEqual(plans.map(p => [p.device.subscriptionId, p.alert.title]), [[1, "Cabin is still cold"], [2, "Cabin is cold"]], "AJ: the come-back; Emily: her first push");
plans = planParentAlerts(base({ alerts: [firstCold, again], devices: [device(1, "aj")] }));
assert.deepEqual(plans.map(p => p.alert.title), ["Cabin is still cold"], "once it came back, the first push isn't also sent");
plans = planParentAlerts(base({ alerts: [firstCold, again], devices: [device(1, "aj", {}, { quiet: true })], sent: new Set([dedupeKey(firstCold.key, 1)]) }));
assert.equal(plans.length, 0, "a plain 4-hour come-back waits out quiet hours (a phone added late, a retried send)");
const worseAgain = thermostatAgainAlert(coldRow, { clerkId: "aj", at: backAt, readingF: 45, worse: true });
plans = planParentAlerts(base({ alerts: [firstCold, worseAgain], devices: [device(1, "aj", {}, { quiet: true })], sent: new Set([dedupeKey(firstCold.key, 1)]) }));
assert.equal(plans.length, 1, "5° worse gets through quiet hours");
plans = planParentAlerts(base({ alerts: [firstCold, again], devices: [device(1, "aj", { thermostats: false })] }));
assert.equal(plans.length, 0, "the thermostat switch off: no repeat either");
plans = planParentAlerts(base({ alerts: [firstCold, again], devices: [device(1, "aj", {}, { householdId: 2 })] }));
assert.equal(plans.length, 0, "another household");
plans = planParentAlerts(base({
  alerts: [firstCold, again], devices: [device(1, "aj")], sent: new Set([dedupeKey(firstCold.key, 1), dedupeKey(again.key, 1)]),
}));
assert.equal(plans.length, 0, "each come-back is sent once");
const later = thermostatAgainAlert(coldRow, { clerkId: "aj", at: backAt + 4 * H, readingF: 47 });
assert.notEqual(later.key, again.key, "the next come-back is a new push");
// When it ends, the planner just isn't given it any more; "back to normal" still goes to phones that were told.
const cleared = thermostatClearedAlert(coldRow, 58);
plans = planParentAlerts(base({ alerts: [cleared], devices: [device(1, "aj")], sent: new Set([dedupeKey(firstCold.key, 1)]) }));
assert.equal(plans[0]?.alert.tag, firstCold.tag, "back to normal replaces it");

// The tablet: still hot after an hour.
const hot = tabletHotAlert(1, now - 2 * H, 116);
const hotAgain = tabletAgainAlert(1, now - 2 * H, 117, { clerkId: "aj", at: backAt });
plans = planParentAlerts(base({ alerts: [hot, hotAgain], devices: [device(1, "aj"), device(2, "emily")], sent: new Set([dedupeKey(hot.key, 1), dedupeKey(hot.key, 2)]) }));
assert.deepEqual(plans.map(p => [p.device.subscriptionId, p.alert.title]), [[1, "Wall tablet is still hot"]]);
plans = planParentAlerts(base({ alerts: [hot, hotAgain], devices: [device(1, "aj", { tabletHeat: false })] }));
assert.equal(plans.length, 0, "tablet switch off");

// Waiting things come back each morning at 9 on the parent's clock, held by quiet hours, never after 8 PM.
const brokeAt = at("2026-12-15T20:00:00Z"); // 2 PM Chicago, the day before
const spotify = { id: 40, householdId: 1, label: "Spotify", problem: "reconnect", link: "/settings?section=spotify", since: brokeAt };
const connFirst = connectionAlert(spotify)!;
const connAgain = connectionAgainAlert(spotify)!;
const morning = (iso: string, over: Partial<PlanInput> = {}, d: Device = device(1, "aj")) =>
  planParentAlerts(base({ alerts: [connFirst, connAgain], devices: [d], sent: new Set([dedupeKey(connFirst.key, 1)]), now: at(iso), ...over }));
assert.equal(morning("2026-12-15T23:00:00Z").length, 0, "the day it broke: only the first push");
assert.equal(morning("2026-12-16T14:30:00Z").length, 0, "8:30 the next morning: not yet");
plans = morning("2026-12-16T15:05:00Z");
assert.deepEqual(plans.map(p => p.alert.title), ["HomeHub still needs you"], "9:05: it comes back");
assert.equal(plans[0]!.dedupeKey, dedupeKey("conn-again:1:2026-12-16", 1), "once that day, for every connection together");
assert.equal(plans[0]!.alert.tag, connFirst.tag, "the same tag");
assert.equal(morning("2026-12-16T15:05:00Z", { sent: new Set([dedupeKey(connFirst.key, 1), dedupeKey("conn-again:1:2026-12-16", 1)]) }).length, 0, "already sent today");
assert.equal(morning("2026-12-17T15:05:00Z", { sent: new Set([dedupeKey(connFirst.key, 1), dedupeKey("conn-again:1:2026-12-16", 1)]) }).length, 1, "and the next morning");
assert.equal(morning("2026-12-17T02:30:00Z").length, 0, "8:30 PM: not today any more");
assert.equal(morning("2026-12-16T15:05:00Z", {}, device(1, "aj", {}, { quiet: true })).length, 0, "quiet hours hold it");
assert.equal(morning("2026-12-16T15:05:00Z", {}, device(1, "aj", { connections: false })).length, 0, "switch off: no repeat");
assert.equal(morning("2026-12-16T15:05:00Z", { zones: new Map([[1, "UTC"]]) }, device(1, "aj", { timezone: null })).length, 0, "no known clock: no push");
assert.equal(morning("2026-12-16T15:05:00Z", { zones: new Map([[1, CHI]]) }, device(1, "aj", { timezone: null })).length, 1, "the household's clock");
// A connection that broke at 10 PM and was never sent (quiet hours) gets one push in the morning, not two.
plans = planParentAlerts(base({ alerts: [connFirst, connAgain], devices: [device(1, "aj")], now: at("2026-12-16T15:05:00Z") }));
assert.equal(plans.length, 1, "the morning push replaces the unsent first one");

// A Ring battery and a home due for its check, the same way.
const battery = { id: 8, householdId: 1, name: "Front Door", detail: "10%", since: brokeAt };
plans = planParentAlerts(base({
  alerts: [ringBatteryAlert(battery), ringBatteryAgainAlert(battery)], devices: [device(1, "aj")],
  sent: new Set([dedupeKey(ringBatteryAlert(battery).key, 1)]), now: at("2026-12-16T15:05:00Z"),
}));
assert.equal(plans.length, 1, "low battery: again in the morning");
const due = { householdId: 1, propertyId: 3, name: "Cabin", dueDay: "2026-12-15" };
plans = planParentAlerts(base({
  alerts: [homeCheckDueAlert(due), homeCheckAgainAlert(due)], devices: [device(1, "aj")],
  sent: new Set([dedupeKey(homeCheckDueAlert(due).key, 1)]), now: at("2026-12-16T15:05:00Z"),
}));
assert.equal(plans.length, 0, "a home check: not every morning");
plans = planParentAlerts(base({
  alerts: [homeCheckDueAlert(due), homeCheckAgainAlert(due)], devices: [device(1, "aj")],
  sent: new Set([dedupeKey(homeCheckDueAlert(due).key, 1)]), now: at("2026-12-22T15:05:00Z"),
}));
assert.deepEqual(plans.map(p => p.alert.tag), ["home-check-3"], "a home check: again a week later");
plans = planParentAlerts(base({
  alerts: [homeCheckDueAlert(due), homeCheckAgainAlert(due)], devices: [device(1, "aj", { homeChecks: false })],
  sent: new Set([dedupeKey(homeCheckDueAlert(due).key, 1)]), now: at("2026-12-22T15:05:00Z"),
}));
assert.equal(plans.length, 0, "home checks switched off");

// Kids' asks still waiting from an earlier day: one push per kind each morning.
const ask = (id: number, name: string, iso: string): KidAsk => ({ id, householdId: 1, name, createdAt: at(iso) });
const yesterday = [ask(5, "Holden", "2026-12-15T20:00:00Z"), ask(6, "Daphne", "2026-12-15T21:00:00Z")];
const kidsDevice = device(1, "aj", { kidsAsks: true });
plans = planParentAlerts(base({ waitingAsks: { grocery: yesterday, reward: [] }, devices: [kidsDevice], now: at("2026-12-16T15:05:00Z") }));
assert.deepEqual(plans.map(p => [p.alert.title, p.alert.tag]), [["2 grocery asks still waiting", "kids-grocery"]]);
assert.equal(plans[0]!.dedupeKey, dedupeKey("kids-grocery-again:1:2026-12-16", 1));
assert.equal(planParentAlerts(base({ waitingAsks: { grocery: yesterday, reward: [] }, devices: [kidsDevice], now: at("2026-12-16T14:30:00Z") })).length, 0, "before 9");
assert.equal(planParentAlerts(base({ waitingAsks: { grocery: yesterday, reward: [] }, devices: [device(1, "aj")], now: at("2026-12-16T15:05:00Z") })).length, 0, "kids' asks switched off");
assert.equal(planParentAlerts(base({ waitingAsks: { grocery: [ask(7, "Brody", "2026-12-16T14:00:00Z")], reward: [] }, devices: [kidsDevice], now: at("2026-12-16T15:05:00Z") })).length, 0, "asked today: not a come-back");
plans = planParentAlerts(base({
  waitingAsks: { grocery: yesterday, reward: [] }, devices: [kidsDevice], now: at("2026-12-16T15:05:00Z"),
  lastKidsPush: new Map([[lastKidsPushKey(1, "parent.kids-grocery"), { at: at("2026-12-16T14:00:00Z"), entityId: 20 }]]),
}));
assert.equal(plans[0]?.alert.entityId, 20, "never below the last push's newest ask, so newer asks aren't pushed twice");

// ── review fixes ─────────────────────────────────────────────────────────────

// The first push never follows a come-back: a parent with a come-back row doesn't get it.
plans = planParentAlerts(base({ alerts: [withoutAccounts(firstCold, ["aj"])], devices: [device(1, "aj"), device(2, "emily")] }));
assert.deepEqual(plans.map(p => p.device.subscriptionId), [2], "AJ already had it come back: no first push for him");
// The tablet's repeat waits out quiet hours like anything else.
plans = planParentAlerts(base({ alerts: [hot, hotAgain], devices: [device(1, "aj", {}, { quiet: true })], sent: new Set([dedupeKey(hot.key, 1)]) }));
assert.equal(plans.length, 0, "tablet repeat: never in quiet hours");

// "Back to normal" and "cooled down" also go to a phone that only got a repeat.
assert.deepEqual([...againSentFrom([dedupeKey(again.key, 1), "parent:conn:1:4:web:1"])], [dedupeKey(firstCold.key, 1)]);
plans = planParentAlerts(base({ alerts: [cleared], devices: [device(1, "aj")], againSent: againSentFrom([dedupeKey(again.key, 1)]) }));
assert.equal(plans.length, 1, "back to normal after only a repeat");
const cooled = tabletOkAlert(1, now - 2 * H, now, 100);
plans = planParentAlerts(base({ alerts: [cooled], devices: [device(1, "aj")], againSent: againSentFrom([dedupeKey(hotAgain.key, 1)]) }));
assert.equal(plans.length, 1, "cooled down after only a repeat");

// Timed repeats on an unknown clock wait, as the daily ones do (the 5° rule doesn't).
assert.equal(timedQuiet({ ...prefs, timezone: null }, new Date(now), "UTC"), true, "no zone at all: held");
assert.equal(timedQuiet({ ...prefs, timezone: null }, new Date(now), CHI), false, "the household's clock: noon there");
assert.equal(timedQuiet({ ...prefs, timezone: null, quietHours: false }, new Date(now), "UTC"), true, "held even with quiet hours off");
assert.equal(timedComeBack({ kind: "low", lastAt: now - 60_000, lastF: 50, nowF: 44, now, quiet: true }), "worse");

// Quiet hours over 9 AM to 8 PM: the daily push comes after they end, not never.
const dayQuiet = { ...prefs, quietStart: "08:00", quietEnd: "20:30" };
assert.equal(dailyPushUntil(prefs), "20:00");
assert.equal(dailyPushUntil(dayQuiet), "24:00", "until the day ends");
assert.equal(dailyPushUntil({ ...prefs, quietStart: "22:00", quietEnd: "20:30" }), "22:00", "until quiet hours start again");
plans = morning("2026-12-17T02:45:00Z", {}, device(1, "aj", { quietStart: "08:00", quietEnd: "20:30" }));
assert.equal(plans.length, 1, "8:45 PM, just after their quiet hours: it goes");

// A new-ask push and "still waiting" don't go a minute apart.
plans = planParentAlerts(base({
  waitingAsks: { grocery: yesterday, reward: [] }, devices: [kidsDevice], now: at("2026-12-16T15:05:00Z"),
  lastKidsPush: new Map([[lastKidsPushKey(1, "parent.kids-grocery"), { at: at("2026-12-16T15:04:00Z"), entityId: 99 }]]),
}));
assert.equal(plans.length, 0, "a push a minute ago covers it");
plans = planParentAlerts(base({
  waitingAsks: { grocery: yesterday, reward: [] }, devices: [kidsDevice], now: at("2026-12-16T16:00:00Z"),
  lastKidsPush: new Map([[lastKidsPushKey(1, "parent.kids-grocery"), { at: at("2026-12-16T15:04:00Z"), entityId: 99 }]]),
}));
assert.equal(plans.length, 0, "a push after this morning's 9 AM already told them today");

// Several broken connections or low batteries in the morning: one push for each kind.
const sonos = { id: 41, householdId: 1, label: "Sonos", problem: "reconnect", link: null, since: brokeAt };
plans = planParentAlerts(base({
  alerts: [connFirst, connAgain, connectionAlert(sonos)!, connectionAgainAlert(sonos)!],
  devices: [device(1, "aj")], sent: new Set([dedupeKey(connFirst.key, 1), dedupeKey(connectionAlert(sonos)!.key, 1)]), now: at("2026-12-16T15:05:00Z"),
}));
assert.deepEqual(plans.map(p => [p.alert.title, p.alert.tag]), [["2 connections still need you", "conn-still"]], "one push, two connections");
const battery2 = { id: 9, householdId: 1, name: "Back Yard", detail: "8%", since: brokeAt };
plans = planParentAlerts(base({
  alerts: [ringBatteryAlert(battery), ringBatteryAgainAlert(battery), ringBatteryAlert(battery2), ringBatteryAgainAlert(battery2)],
  devices: [device(1, "aj")], sent: new Set([dedupeKey(ringBatteryAlert(battery).key, 1), dedupeKey(ringBatteryAlert(battery2).key, 1)]), now: at("2026-12-16T15:05:00Z"),
}));
assert.deepEqual(plans.map(p => [p.alert.title, p.alert.tag]), [["2 camera batteries still low", "ring-battery-still"]]);

// --- Re-check fixes ---
// A restart: thermostat repeats wait for the first thermostat check (a fresh reading), a few minutes at most.
assert.equal(thermostatRepeatsReady({ bootAt: now, checkedAt: null, now: now + 60_000 }), false, "just started, no reading yet");
assert.equal(thermostatRepeatsReady({ bootAt: now, checkedAt: now + 90_000, now: now + 2 * 60_000 }), true, "after the first check");
assert.equal(thermostatRepeatsReady({ bootAt: now, checkedAt: null, now: now + THERMOSTAT_BOOT_HOLD_MS + 1 }), true, "provider down: not held for ever");
assert.ok(THERMOSTAT_BOOT_HOLD_MS >= 2 * 60_000 && THERMOSTAT_BOOT_HOLD_MS <= 10 * 60_000, "a few minutes");

// A home check reminder set late: its first push isn't replaced unless it was sent.
plans = planParentAlerts(base({ alerts: [homeCheckDueAlert(due), homeCheckAgainAlert(due)], devices: [device(1, "aj")], now: at("2026-12-17T15:05:00Z") }));
assert.deepEqual(plans.map(p => p.alert.title), ["Time for a home check"], "never pushed: the first push goes now, not in a week");
plans = planParentAlerts(base({ alerts: [homeCheckDueAlert(due), homeCheckAgainAlert(due)], devices: [device(1, "aj")], now: at("2026-12-22T15:05:00Z") }));
assert.equal(plans.length, 1, "on the weekly day too, only one push");

// A new ask after 9 AM carries the older waiting ones too, since it holds off "still waiting".
plans = planParentAlerts(base({
  kidAsks: { grocery: [ask(9, "Brody", "2026-12-16T15:00:00Z")], reward: [] },
  waitingAsks: { grocery: yesterday, reward: [] }, devices: [kidsDevice], now: at("2026-12-16T15:05:00Z"),
}));
assert.equal(plans.length, 1, "one push");
assert.match(plans[0]!.alert.body + plans[0]!.alert.title, /Holden/, "the older ask is in it");
assert.match(plans[0]!.alert.body + plans[0]!.alert.title, /Brody/, "and the new one");

console.log("come-back rules tests passed");

// Parents' phone alerts: the rules (lib/parentAlertRules.ts) and the doorbell
// watch's caps (lib/parentAlertsRing.ts). No database, no network.
// Run: pnpm --filter @workspace/api-server run test:parent-alerts
import assert from "node:assert/strict";
import {
  DEFAULT_PARENT_ALERT_PREFS,
  KIDS_ASK_COOLDOWN_MS,
  MAX_PER_DEVICE_PER_RUN,
  connectionAlert,
  dedupeKey,
  doorbellAlert,
  inQuietWindow,
  isParentAudience,
  isQuietNow,
  kidsAskMessage,
  lastKidsPushKey,
  planParentAlerts,
  prefsOrDefaults,
  pushPayload,
  safeLink,
  tabletHotAlert,
  tabletOkAlert,
  thermostatClearedAlert,
  thermostatRaisedAlert,
  calendarIdeasMessage,
  ideaPushableNow,
  type CalendarIdeaRow,
  type Device,
  type KidAsk,
  type ParentAlertPrefs,
  type PlanInput,
} from "../src/lib/parentAlertRules";
import { RingError } from "../src/lib/ringClient";
import { READS_PER_HOUR, RING_WATCH_EVERY_MS, deviceKey, recentRings, resetRingWatch, RingWatchError } from "../src/lib/parentAlertsRing";

const NOW = Date.parse("2026-12-15T18:00:00Z"); // noon in Chicago

// ── defaults ─────────────────────────────────────────────────────────────────
const defaults = prefsOrDefaults(null);
assert.deepEqual(
  { connections: defaults.connections, tabletHeat: defaults.tabletHeat, thermostats: defaults.thermostats, doorbell: defaults.doorbell, kidsAsks: defaults.kidsAsks },
  { connections: true, tabletHeat: true, thermostats: true, doorbell: false, kidsAsks: false },
  "on: connections, tablet heat, thermostats; off: doorbell, kids' asks",
);
assert.equal(defaults.calendarIdeas, true, "get-ready ideas: on by default (owner's ask)");
assert.equal(prefsOrDefaults({ calendarIdeas: false }).calendarIdeas, false);
assert.equal(prefsOrDefaults({ kidsAsks: true }).calendarIdeas, true, "a row from before 0130 (no column): on");
assert.equal(defaults.quietHours, true);
assert.equal(defaults.quietStart, "22:00");
assert.equal(defaults.quietEnd, "06:30");
assert.equal(prefsOrDefaults({ quietStart: "25:00", timezone: "Not/AZone" }).quietStart, "22:00", "bad stored values fall back");
assert.equal(prefsOrDefaults({ timezone: "Not/AZone" }).timezone, null);

// ── quiet hours ──────────────────────────────────────────────────────────────
assert.equal(inQuietWindow("23:00", "22:00", "06:30"), true, "past midnight: late evening");
assert.equal(inQuietWindow("03:00", "22:00", "06:30"), true, "past midnight: small hours");
assert.equal(inQuietWindow("06:30", "22:00", "06:30"), false, "end is not quiet");
assert.equal(inQuietWindow("21:59", "22:00", "06:30"), false);
assert.equal(inQuietWindow("13:00", "12:00", "14:00"), true, "same-day window");
assert.equal(inQuietWindow("15:00", "12:00", "14:00"), false);
assert.equal(inQuietWindow("03:00", "22:00", "22:00"), false, "start = end: never quiet");

const chicago: ParentAlertPrefs = { ...DEFAULT_PARENT_ALERT_PREFS, timezone: "America/Chicago" };
assert.equal(isQuietNow(chicago, new Date(NOW), "UTC"), false, "noon in Chicago");
assert.equal(isQuietNow(chicago, new Date("2026-12-16T05:00:00Z"), "UTC"), true, "11 PM in Chicago");
assert.equal(isQuietNow({ ...DEFAULT_PARENT_ALERT_PREFS }, new Date("2026-12-16T05:00:00Z"), "America/Chicago"), true, "no zone of their own: the household's");
assert.equal(isQuietNow({ ...chicago, quietHours: false }, new Date("2026-12-16T05:00:00Z"), "UTC"), false, "switched off");

// ── audience ─────────────────────────────────────────────────────────────────
assert.equal(isParentAudience({ role: "family", householdId: 1, memberRole: "parent", memberHouseholdId: 1 }), true);
assert.equal(isParentAudience({ role: "cleaner", householdId: 1, memberRole: "parent", memberHouseholdId: 1 }), false, "never cleaners");
assert.equal(isParentAudience({ role: "family", householdId: 1, memberRole: "child", memberHouseholdId: 1 }), false, "never kids");
assert.equal(isParentAudience({ role: "family", householdId: 1, memberRole: null, memberHouseholdId: null }), false, "never unlinked accounts");
assert.equal(isParentAudience({ role: "family", householdId: 1, memberRole: "parent", memberHouseholdId: 2 }), false, "never another household's parent");
assert.equal(isParentAudience({ role: "pending", householdId: 1, memberRole: "parent", memberHouseholdId: 1 }), false, "never pending accounts");

// ── planning ─────────────────────────────────────────────────────────────────
const device = (subscriptionId: number, prefs: Partial<ParentAlertPrefs> = {}, extra: Partial<Device> = {}): Device => ({
  subscriptionId, householdId: 1, memberId: subscriptionId, prefs: { ...DEFAULT_PARENT_ALERT_PREFS, ...prefs }, quiet: false, ...extra,
});
const base = (over: Partial<PlanInput>): PlanInput => ({
  alerts: [], kidAsks: { grocery: [], reward: [] }, devices: [], sent: new Set(), lastKidsPush: new Map(), now: NOW, ...over,
});

const cold = thermostatRaisedAlert({ id: 7, householdId: 1, kind: "low", name: "Main floor", place: "Cabin", temperatureF: 51.6, limitF: 55 });
const hot = tabletHotAlert(1, NOW - 5 * 60_000, 116.2);
const spotify = connectionAlert({ id: 40, householdId: 1, label: "Spotify", problem: "reconnect", link: "/settings?section=spotify" })!;
const ring = doorbellAlert(1, { deviceKey: "abc", name: "Front Door", at: NOW - 30_000 });

// Kinds follow each parent's switches.
let plans = planParentAlerts(base({ alerts: [cold, hot, spotify, ring], devices: [device(1), device(2, { thermostats: false, doorbell: true })] }));
assert.deepEqual(plans.filter(p => p.device.subscriptionId === 1).map(p => p.alert.kind).sort(), ["connections", "tabletHeat", "thermostats"], "defaults: no doorbell");
assert.deepEqual(plans.filter(p => p.device.subscriptionId === 2).map(p => p.alert.kind).sort(), ["connections", "doorbell", "tabletHeat"], "thermostats off, doorbell on");
assert.equal(plans[0].alert.kind, "thermostats", "most important first");

// Quiet hours hold back everything but a thermostat alert being raised.
plans = planParentAlerts(base({ alerts: [cold, hot, spotify, ring], devices: [device(1, { doorbell: true }, { quiet: true })] }));
assert.deepEqual(plans.map(p => p.alert.kind), ["thermostats"], "a freezing cabin still gets through at night");
const coldOk = thermostatClearedAlert({ id: 7, householdId: 1, kind: "low", name: "Main floor", place: "Cabin", temperatureF: 51.6, limitF: 55 }, 58);
plans = planParentAlerts(base({ alerts: [coldOk], devices: [device(1, {}, { quiet: true })], sent: new Set([dedupeKey(cold.key, 1)]) }));
assert.equal(plans.length, 0, "back to normal waits for morning");

// Once per device: what was sent isn't sent again.
plans = planParentAlerts(base({ alerts: [cold], devices: [device(1), device(2)], sent: new Set([dedupeKey(cold.key, 1)]) }));
assert.deepEqual(plans.map(p => p.device.subscriptionId), [2], "device 1 already has it");
assert.notEqual(dedupeKey(cold.key, 1), dedupeKey(cold.key, 2));

// "Back to normal" only to devices told about the problem.
plans = planParentAlerts(base({ alerts: [coldOk], devices: [device(1), device(2)], sent: new Set([dedupeKey(cold.key, 2)]) }));
assert.deepEqual(plans.map(p => p.device.subscriptionId), [2]);
assert.equal(plans[0].alert.tag, cold.tag, "replaces the alert on the phone");
const tabletOk = tabletOkAlert(1, NOW - 5 * 60_000, NOW, 104);
plans = planParentAlerts(base({ alerts: [tabletOk], devices: [device(1)], sent: new Set([dedupeKey(hot.key, 1)]) }));
assert.equal(plans.length, 1, "cooled down follows hot");
plans = planParentAlerts(base({ alerts: [tabletOkAlert(1, NOW - 99 * 60_000, NOW, 104)], devices: [device(1)], sent: new Set([dedupeKey(hot.key, 1)]) }));
assert.equal(plans.length, 0, "not for an earlier heat spell nobody was told about");

// Only the household's own devices.
plans = planParentAlerts(base({ alerts: [cold], devices: [device(1, {}, { householdId: 2 })] }));
assert.equal(plans.length, 0, "another household's alert never reaches this phone");

// A first run can't flood a phone.
const many = Array.from({ length: 9 }, (_, i) => connectionAlert({ id: 100 + i, householdId: 1, label: `Service ${i}`, problem: "failing", link: null })!);
plans = planParentAlerts(base({ alerts: many, devices: [device(1)] }));
assert.equal(plans.length, MAX_PER_DEVICE_PER_RUN);

// ── kids' asks: off by default, grouped, 30 minutes apart ────────────────────
const ask = (id: number, name: string | null, minutesAgo: number): KidAsk => ({ id, householdId: 1, name, createdAt: NOW - minutesAgo * 60_000 });
const asks = { grocery: [ask(5, "Holden Pettersen", 3), ask(6, "Daphne", 1)], reward: [ask(9, "Brody", 2)] };
assert.equal(planParentAlerts(base({ kidAsks: asks, devices: [device(1)] })).length, 0, "off by default");
plans = planParentAlerts(base({ kidAsks: asks, devices: [device(1, { kidsAsks: true })] }));
const grocery = plans.find(p => p.alert.deliveryKind === "parent.kids-grocery")!;
assert.equal(grocery.alert.title, "2 grocery asks", "one push for both");
assert.equal(grocery.alert.body, "Holden and Daphne asked for things on the grocery list. Add or decline them in Kitchen.");
assert.equal(grocery.alert.entityId, 6, "remembers the newest ask it covered");
assert.equal(grocery.alert.url, "/meals?view=shopping");
assert.equal(plans.find(p => p.alert.deliveryKind === "parent.kids-reward")!.alert.url, "/kids?view=points");
// Within 30 minutes of the last push of that kind: nothing, even for a new ask.
const recently = new Map([[lastKidsPushKey(1, "parent.kids-grocery"), { at: NOW - 10 * 60_000, entityId: 5 }]]);
plans = planParentAlerts(base({ kidAsks: asks, devices: [device(1, { kidsAsks: true })], lastKidsPush: recently }));
assert.deepEqual(plans.map(p => p.alert.deliveryKind), ["parent.kids-reward"], "grocery waits; rewards are their own kind");
// After 30 minutes: only what came in since.
const later = new Map([[lastKidsPushKey(1, "parent.kids-grocery"), { at: NOW - KIDS_ASK_COOLDOWN_MS - 1, entityId: 5 }]]);
plans = planParentAlerts(base({ kidAsks: { grocery: asks.grocery, reward: [] }, devices: [device(1, { kidsAsks: true })], lastKidsPush: later }));
assert.equal(plans[0].alert.title, "Grocery ask");
assert.equal(plans[0].alert.body, "Daphne asked for something on the grocery list. Add it or decline it in Kitchen.");
// Nothing new since the last push: nothing.
const covered = new Map([[lastKidsPushKey(1, "parent.kids-grocery"), { at: NOW - KIDS_ASK_COOLDOWN_MS - 1, entityId: 6 }]]);
assert.equal(planParentAlerts(base({ kidAsks: { grocery: asks.grocery, reward: [] }, devices: [device(1, { kidsAsks: true })], lastKidsPush: covered })).length, 0);
// Quiet hours: wait.
assert.equal(planParentAlerts(base({ kidAsks: asks, devices: [device(1, { kidsAsks: true }, { quiet: true })] })).length, 0);
// Old asks never start a push.
assert.equal(planParentAlerts(base({ kidAsks: { grocery: [ask(1, "Holden", 13 * 60)], reward: [] }, devices: [device(1, { kidsAsks: true })] })).length, 0);
// A nameless ask said at the wall screen (migration 0116).
assert.match(kidsAskMessage("grocery", [ask(1, null, 1)]).body, /^The wall screen asked/);
// An ask to move Invest money to Spend (lib/walletBuckets.ts): its own grouped push, never the amount.
const money = planParentAlerts(base({ kidAsks: { grocery: [], reward: [], money: [ask(9, "Holden", 1)] }, devices: [device(1, { kidsAsks: true })] }));
assert.equal(money.length, 1);
assert.equal(money[0].alert.deliveryKind, "parent.kids-money");
assert.equal(money[0].alert.url, "/kids?view=wallet");
assert.equal(money[0].alert.body, "Holden asked to move Invest money to Spend. Approve or decline it in Kids.");

// ── the words ────────────────────────────────────────────────────────────────
assert.equal(connectionAlert({ id: 1, householdId: 1, label: "Spotify", problem: "update", link: null }), null, "a fresh sign-in for a newer feature isn't broken");
assert.equal(spotify.body, "Spotify needs you to sign in again. Tap to fix it in Settings.");
assert.equal(spotify.url, "/settings?section=spotify");
assert.equal(safeLink("//evil.example"), null);
assert.equal(safeLink("https://evil.example"), null);
assert.equal(safeLink("/settings?section=ring"), "/settings?section=ring");
assert.equal(cold.title, "Cabin is cold");
assert.equal(cold.body, "Cabin · Main floor is 52°F, below your 55°F limit.");
assert.equal(cold.ignoresQuiet, true);
assert.equal(ring.body, "Front Door rang.");
for (const alert of [cold, coldOk, hot, tabletOk, spotify, ring, grocery.alert]) {
  const payload = JSON.stringify(pushPayload(alert));
  assert.ok(Buffer.byteLength(payload) < 512, `small payload: ${alert.deliveryKind}`);
  assert.ok(alert.url.startsWith("/") && !alert.url.startsWith("//"), "always a HomeHub page");
}

// ── the doorbell watch: caps and back-off ────────────────────────────────────
{
  resetRingWatch();
  let deviceReads = 0;
  let historyReads = 0;
  let dings: string[] = [];
  let fail: unknown = null;
  const deps = {
    store: {} as never,
    listDoorbells: async () => {
      deviceReads += 1;
      if (fail) throw fail;
      return [
        { id: "111", name: "Front Door", kind: "doorbell" as const },
        { id: "222", name: "Back Door", kind: "doorbell" as const },
        { id: "333", name: "Garage", kind: "doorbell" as const },
        { id: "444", name: "Yard", kind: "camera" as const },
      ];
    },
    readDings: async (_household: number, _store: unknown, id: string) => {
      historyReads += 1;
      if (fail) throw fail;
      return id === "111" ? dings : [];
    },
  };
  let t = NOW;
  dings = [new Date(t - 20_000).toISOString(), new Date(t - 60 * 60_000).toISOString()];
  let rings = await recentRings(1, deps, t);
  assert.equal(deviceReads, 1);
  assert.equal(historyReads, 2, "at most two doorbells, never cameras");
  assert.deepEqual(rings.map(r => [r.name, r.at]), [["Front Door", t - 20_000]], "only fresh rings");
  assert.equal(rings[0].deviceKey, deviceKey("111"));
  assert.ok(!JSON.stringify(rings).includes("111"), "Ring's id never leaves");
  // Again within the minute: no Ring call.
  rings = await recentRings(1, deps, t + 10_000);
  assert.equal(historyReads, 2, "once a minute at most");
  assert.equal(rings.length, 1, "the recent ring is still there to retry");
  t += RING_WATCH_EVERY_MS;
  await recentRings(1, deps, t);
  assert.equal(deviceReads, 1, "device list at most every 15 minutes");
  assert.equal(historyReads, 4);
  // Failing: back off.
  fail = new RingError("unavailable", "down");
  t += RING_WATCH_EVERY_MS;
  await assert.rejects(recentRings(1, deps, t), RingWatchError);
  const before = historyReads;
  await recentRings(1, deps, t + RING_WATCH_EVERY_MS).catch(() => undefined);
  assert.equal(historyReads, before, "waits 2 minutes after a failure");
  // Needs reconnecting: 15 minutes, and the device list is read again after.
  fail = new RingError("reconnect", "no");
  t += 5 * 60_000;
  await assert.rejects(recentRings(1, deps, t), RingWatchError);
  const reads = historyReads + deviceReads;
  await recentRings(1, deps, t + 10 * 60_000).catch(() => undefined);
  assert.equal(historyReads + deviceReads, reads, "no Ring call while it needs reconnecting");
  // The server-wide hourly cap.
  resetRingWatch();
  fail = null;
  let calls = 0;
  const counting = { ...deps, listDoorbells: async () => { calls += 1; return [{ id: "1", name: "D", kind: "doorbell" as const }]; }, readDings: async () => { calls += 1; return []; } };
  for (let household = 1; household <= 400; household += 1) await recentRings(household, counting, NOW);
  assert.ok(calls <= READS_PER_HOUR, `server-wide cap: ${calls}`);
}

// ── get-ready ideas from the calendar ────────────────────────────────────────
// Chicago, 2026-12-17. Ideas for Friday the 18th are due Thursday the 17th.
const chi = (local: string) => Date.parse(`${local}-06:00`);
const idea = (id: number, over: Partial<CalendarIdeaRow> = {}): CalendarIdeaRow => ({
  id, householdId: 1, dueDate: "2026-12-17", eventDate: "2026-12-18", eventAt: null, ...over,
});
assert.equal(ideaPushableNow(idea(1), chi("2026-12-17T15:59"), "America/Chicago"), false, "not before 4 PM the evening before");
assert.equal(ideaPushableNow(idea(1), chi("2026-12-17T16:00"), "America/Chicago"), true);
assert.equal(ideaPushableNow(idea(1), chi("2026-12-17T21:30"), "America/Chicago"), true, "until quiet hours (the planner's job)");
assert.equal(ideaPushableNow(idea(1), chi("2026-12-16T18:00"), "America/Chicago"), false, "not two evenings before");
assert.equal(ideaPushableNow(idea(1), chi("2026-12-18T07:00"), "America/Chicago"), true, "missed: the morning of, for an all-day event");
assert.equal(ideaPushableNow(idea(1), chi("2026-12-18T10:00"), "America/Chicago"), false, "not after 10 AM on the day");
assert.equal(ideaPushableNow(idea(1, { eventAt: chi("2026-12-18T08:30") }), chi("2026-12-18T07:00"), "America/Chicago"), true, "a timed event 90 minutes off");
assert.equal(ideaPushableNow(idea(1, { eventAt: chi("2026-12-18T07:30") }), chi("2026-12-18T07:00"), "America/Chicago"), false, "too close to start");
assert.equal(ideaPushableNow(idea(1), chi("2026-12-19T07:00"), "America/Chicago"), false, "the event has passed");
assert.equal(ideaPushableNow(idea(1, { dueDate: "2026-12-16", eventDate: "2026-12-17" }), chi("2026-12-17T17:00"), "America/Chicago"), false, "the event's own evening: too late");

const evening = chi("2026-12-17T17:00");
const chiDevice = (id: number, prefs: Partial<ParentAlertPrefs> = {}, extra: Partial<Device> = {}) => device(id, { timezone: "America/Chicago", ...prefs }, extra);
plans = planParentAlerts(base({ now: evening, calendarIdeas: [idea(10), idea(11), idea(12, { householdId: 2 })], devices: [chiDevice(1), chiDevice(2, { calendarIdeas: false }), chiDevice(3, {}, { quiet: true })] }));
assert.equal(plans.length, 1, "one push, only to the device with the switch on and not in quiet hours");
assert.equal(plans[0].device.subscriptionId, 1);
assert.equal(plans[0].alert.title, "Get ready for tomorrow");
assert.equal(plans[0].alert.body, "2 ideas from your calendar. Tap to add them or skip them on Home.", "grouped, another household's idea left out");
assert.equal(plans[0].alert.url, "/", "opens Home, where the For you rows are");
assert.equal(plans[0].alert.entityId, 11, "covers up to the newest idea");
assert.ok(!/cabin|pack/i.test(plans[0].alert.title + plans[0].alert.body), "never the event or idea words");

// The same ideas never push twice; new ones after the cool-down do, alone.
plans = planParentAlerts(base({ now: evening, calendarIdeas: [idea(10), idea(11)], devices: [chiDevice(1)], sent: new Set([dedupeKey("ideas:1:11", 1)]) }));
assert.equal(plans.length, 0, "already sent");
const lastIdeas = new Map([[lastKidsPushKey(1, "parent.calendar-ideas"), { at: evening - 10 * 60_000, entityId: 11 }]]);
plans = planParentAlerts(base({ now: evening, calendarIdeas: [idea(10), idea(11), idea(14)], devices: [chiDevice(1)], lastKidsPush: lastIdeas }));
assert.equal(plans.length, 0, "a new idea waits out the 30-minute cool-down");
plans = planParentAlerts(base({ now: evening + 25 * 60_000, calendarIdeas: [idea(10), idea(11), idea(14)], devices: [chiDevice(1)], lastKidsPush: lastIdeas }));
assert.equal(plans.length, 1);
assert.equal(plans[0].alert.body, "1 idea from your calendar. Tap to add it or skip it on Home.", "only the new one");
plans = planParentAlerts(base({ now: chi("2026-12-18T07:00"), calendarIdeas: [idea(10)], devices: [chiDevice(1)] }));
assert.equal(plans[0]?.alert.title, "Get ready for today", "the morning catch-up");
assert.deepEqual(calendarIdeasMessage(3, true), { title: "Get ready for tomorrow", body: "3 ideas from your calendar. Tap to add them or skip them on Home." });

console.log("parent-alerts tests passed");

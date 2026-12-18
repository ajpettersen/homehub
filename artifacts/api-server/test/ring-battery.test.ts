// Ring camera batteries: the low-spell rules (lib/ringBatteryRules.ts), the
// push (lib/parentAlertRules.ts ringBatteryAlert), the shared device-list
// memory and background cap (lib/ringDeviceList.ts) and how often the battery
// watch reads Ring (lib/ringBatteryWatch.ts). No database, no network.
// Run: pnpm --filter @workspace/api-server run test:ring-battery
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  LOW_AT, OK_AT, batteryAlertWords, batteryDetail, batteryGroupKey, batteryRowText, cameraName, cameraNoun, keyFromGroupKey,
  nextLowBatteries, parseBatteryDetail, type BatteryDevice,
} from "../src/lib/ringBatteryRules";
import { DEFAULT_PARENT_ALERT_PREFS, dedupeKey, planParentAlerts, prefsOrDefaults, pushPayload, ringBatteryAlert, type Device, type ParentAlertPrefs } from "../src/lib/parentAlertRules";
import {
  BACKGROUND_READS_PER_HOUR, forgetRingDeviceList, lastRingDeviceList, noteRingDeviceList, resetRingDeviceLists, takeBackgroundRingRead, type RingDeviceSeen,
} from "../src/lib/ringDeviceList";
import { READS_PER_HOUR, RING_DEVICES_EVERY_MS, recentRings, resetRingWatch } from "../src/lib/parentAlertsRing";
import { BATTERY_READ_EVERY_MS, batteryKey, resetRingBatteryWatch, watchRingBatteries } from "../src/lib/ringBatteryWatch";
import { activityText } from "../src/lib/householdActivity";
import { RingError, rememberRingSession, ringSignIn, type RingTokenStore } from "../src/lib/ringClient";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-ring.mjs
import { FAKE_RING_CODE, FAKE_RING_LOGIN, startFakeRing } from "./fakeRing.mjs";

const NOW = Date.parse("2026-12-18T18:00:00Z");

// ── the spell ────────────────────────────────────────────────────────────────
const cam = (key: string, battery: number | null, online: boolean | null = true, over: Partial<BatteryDevice> = {}): BatteryDevice => ({
  key, name: key === "fd" ? "Front Door" : key, kind: "camera", battery, online, ...over,
});
const none = new Map<string, { percent: number | null; dead: boolean }>();
const spell = (percent: number | null, dead = false) => ({ percent, dead });
const keys = (lows: ReturnType<typeof nextLowBatteries>) => lows.map(low => low.key);

assert.equal(LOW_AT, 20);
assert.equal(OK_AT, 40);
assert.deepEqual(keys(nextLowBatteries(none, [cam("a", 21), cam("b", 20), cam("c", 3)])), ["b", "c"], "starts at 20% or less");
assert.deepEqual(keys(nextLowBatteries(none, [cam("wired", null), cam("always", 100), cam("chime", 5, true, { kind: "chime" })])), [], "never wired, full or a chime");
assert.deepEqual(nextLowBatteries(none, [cam("fd", 15)]), [{ key: "fd", name: "Front Door", percent: 15, dead: false }]);
// While low, nothing changes until it reads 40% or more.
const fdLow = new Map([["fd", spell(15)]]);
assert.deepEqual(nextLowBatteries(fdLow, [cam("fd", 25)]), [{ key: "fd", name: "Front Door", percent: 25, dead: false }], "21–39%: still the same spell (cold-weather wobble)");
assert.deepEqual(keys(nextLowBatteries(fdLow, [cam("fd", 39)])), ["fd"]);
assert.deepEqual(keys(nextLowBatteries(fdLow, [cam("fd", 40)])), [], "40% ends it");
assert.deepEqual(keys(nextLowBatteries(fdLow, [cam("fd", 100)])), [], "charged or a fresh battery ends it");
// Offline while low: the same spell, "may be dead".
assert.deepEqual(nextLowBatteries(fdLow, [cam("fd", 12, false)]), [{ key: "fd", name: "Front Door", percent: 12, dead: true }]);
assert.deepEqual(nextLowBatteries(fdLow, [cam("fd", null, false)]), [{ key: "fd", name: "Front Door", percent: 15, dead: true }], "no reading while offline: keeps the last one");
assert.deepEqual(nextLowBatteries(new Map([["fd", spell(15, true)]]), [cam("fd", 30, true)]), [{ key: "fd", name: "Front Door", percent: 30, dead: false }], "back online but not charged: still low");
assert.deepEqual(keys(nextLowBatteries(fdLow, [cam("fd", null, true)])), [], "online with no battery reading: it's on a wire now");
assert.deepEqual(keys(nextLowBatteries(fdLow, [cam("other", 90)])), [], "Ring no longer lists it: over");
assert.deepEqual(keys(nextLowBatteries(none, [cam("fd", null, false)])), [], "offline with no reading and no spell: nothing to say");
assert.deepEqual(nextLowBatteries(none, [cam("fd", 8, false)]), [{ key: "fd", name: "Front Door", percent: 8, dead: true }], "first seen offline and low");
assert.equal(nextLowBatteries(none, [cam("fd", 10), cam("fd", 10)]).length, 1, "one per camera");

// ── how a spell is stored ────────────────────────────────────────────────────
assert.equal(batteryDetail(spell(15)), "15");
assert.equal(batteryDetail(spell(15, true)), "dead:15");
assert.equal(batteryDetail(spell(null, true)), "dead");
assert.equal(batteryDetail(spell(14.6)), "15");
for (const detail of ["15", "0", "100", "dead:15", "dead"]) assert.equal(batteryDetail(parseBatteryDetail(detail)!), detail, `round trip: ${detail}`);
for (const junk of [null, "", "abc", "dead:", "1000", "-5", "15%"]) assert.equal(parseBatteryDetail(junk), null, `refused: ${junk}`);
assert.equal(keyFromGroupKey(batteryGroupKey("AbC_d-12345678")), "AbC_d-12345678");
assert.equal(keyFromGroupKey("ring-battery:short"), null);
assert.equal(keyFromGroupKey("connection:ring"), null);
// Ring's id never goes into the row: a keyed hash of it does.
assert.notEqual(batteryKey("1001"), "1001");
assert.ok(!batteryKey("1001").includes("1001"));
assert.equal(batteryKey("1001"), batteryKey("1001"));
assert.notEqual(batteryKey("1001"), batteryKey("1002"));
assert.match(batteryKey("1001"), /^[A-Za-z0-9_-]{16}$/);

// ── the words ────────────────────────────────────────────────────────────────
assert.equal(cameraName("  front   door "), "Front door");
assert.equal(cameraName(""), "A Ring camera");
assert.equal(cameraNoun("Front Door"), "camera");
assert.equal(cameraNoun("Driveway Cam"), null, "the name already says it's a camera");
assert.equal(cameraNoun("Doorbell"), null);
const row = (name: string, detail: string) => `${name} ${activityText({ kind: "ring.battery-low", count: 1, target: cameraNoun(name), detail, subjectName: null })}`;
assert.equal(row("Front Door", "15"), "Front Door camera battery 15%", "Home's Needs a look row");
assert.equal(row("Driveway Cam", "8"), "Driveway Cam battery 8%");
assert.equal(row("Front Door", "dead:15"), "Front Door camera's battery may be dead");
assert.equal(row("Doorbell", "dead"), "Doorbell battery may be dead");
assert.equal(batteryRowText(null, null), "battery may be dead");
assert.deepEqual(batteryAlertWords("Front Door", "15"), { title: "Camera battery low", body: "Front Door battery is low (15%). Charge it or swap the battery." });
assert.deepEqual(batteryAlertWords("Front Door", "dead:15"), { title: "Camera battery may be dead", body: "Front Door camera's battery may be dead. Charge it or swap the battery." });
assert.deepEqual(batteryAlertWords("Driveway Cam", "dead"), { title: "Camera battery may be dead", body: "Driveway Cam's battery may be dead. Charge it or swap the battery." });

// ── the push: one per spell, waits out quiet hours, follows its switch ───────
const low = ringBatteryAlert({ id: 31, householdId: 1, name: "Front Door", detail: "15" });
assert.equal(low.kind, "ringBattery");
assert.equal(low.deliveryKind, "parent.ring-battery");
assert.equal(low.key, "ring-battery:1:31", "one per Home row, so one per low spell");
assert.equal(low.ignoresQuiet, undefined, "not urgent");
assert.equal(low.url, "/");
assert.ok(Buffer.byteLength(JSON.stringify(pushPayload(low))) < 512);
const dead = ringBatteryAlert({ id: 31, householdId: 1, name: "Front Door", detail: "dead:15" });
assert.equal(dead.key, low.key, "going offline is the same spell: no second push");
assert.equal(prefsOrDefaults(null).ringBattery, true, "on by default");
assert.equal(prefsOrDefaults({ kidsAsks: true }).ringBattery, true, "a row from before 0138 (no column): on");
assert.equal(prefsOrDefaults({ ringBattery: false }).ringBattery, false);
const device = (subscriptionId: number, prefs: Partial<ParentAlertPrefs> = {}, extra: Partial<Device> = {}): Device => ({
  subscriptionId, householdId: 1, memberId: subscriptionId, prefs: { ...DEFAULT_PARENT_ALERT_PREFS, ...prefs }, quiet: false, ...extra,
});
const plan = (devices: Device[], sent = new Set<string>()) => planParentAlerts({ alerts: [low], kidAsks: { grocery: [], reward: [] }, devices, sent, lastKidsPush: new Map(), now: NOW });
assert.deepEqual(plan([device(1), device(2, { ringBattery: false }), device(3, {}, { quiet: true }), device(4, {}, { householdId: 2 })]).map(p => p.device.subscriptionId), [1],
  "on, not quiet, this household");
assert.equal(plan([device(1)], new Set([dedupeKey(low.key, 1)])).length, 0, "never twice");
assert.equal(plan([device(1)], new Set([dedupeKey(low.key, 1)])).length, 0);
assert.equal(plan([device(1)], new Set([dedupeKey("ring-battery:1:32", 1)])).length, 1, "a new spell is a new row: a new push");

// ── the shared device list and the background cap ────────────────────────────
resetRingDeviceLists();
const seen = (battery: number | null, online: boolean | null = true): RingDeviceSeen[] => [
  { id: "1001", name: "Front Door", kind: "doorbell", battery, online },
  { id: "2001", name: "Driveway", kind: "camera", battery: 80, online: true },
];
assert.equal(lastRingDeviceList(1, 60_000, NOW), null);
noteRingDeviceList(1, [{ ...seen(15)[0], secret: "x" } as RingDeviceSeen], NOW);
assert.deepEqual(Object.keys(lastRingDeviceList(1, 60_000, NOW)!.devices[0]).sort(), ["battery", "id", "kind", "name", "online"], "only what the watches need is kept");
noteRingDeviceList(1, seen(15), NOW - 10_000);
assert.equal(lastRingDeviceList(1, 60_000, NOW)!.at, NOW, "an older read finishing late doesn't replace a newer one");
assert.equal(lastRingDeviceList(1, 60_000, NOW + 60_000), null, "too old");
lastRingDeviceList(1, 60_000, NOW)!.devices[0].battery = 99;
assert.equal(lastRingDeviceList(1, 60_000, NOW)!.devices[0].battery, 15, "callers get a copy");
forgetRingDeviceList(1);
assert.equal(lastRingDeviceList(1, 60_000, NOW), null, "disconnected: forgotten");
assert.equal(READS_PER_HOUR, BACKGROUND_READS_PER_HOUR, "the doorbell watch and the battery watch share one cap");
let taken = 0;
while (takeBackgroundRingRead(NOW)) taken += 1;
assert.equal(taken, BACKGROUND_READS_PER_HOUR);
assert.equal(takeBackgroundRingRead(NOW + 60 * 60_000), true, "the next hour");

// The doorbell watch uses a list someone else read in the last 15 minutes rather than asking Ring.
resetRingWatch();
{
  let deviceReads = 0;
  const deps = {
    store: {} as never,
    listDoorbells: async () => { deviceReads += 1; return [{ id: "1001", name: "Front Door", kind: "doorbell" as const }]; },
    readDings: async () => [],
  };
  noteRingDeviceList(5, seen(80), NOW - 5 * 60_000);
  await recentRings(5, deps, NOW);
  assert.equal(deviceReads, 0, "Home's read from 5 minutes ago will do");
  await recentRings(6, deps, NOW);
  assert.equal(deviceReads, 1, "nobody else read it: the watch does");
  noteRingDeviceList(7, seen(80), NOW - RING_DEVICES_EVERY_MS);
  await recentRings(7, deps, NOW);
  assert.equal(deviceReads, 2, "a list 15 minutes old is read again");
}

// ── the battery watch: how often Ring is asked ───────────────────────────────
resetRingWatch();
resetRingBatteryWatch();
{
  let reads: number[] = [];
  let synced: number[] = [];
  let cleared = 0;
  let fail: unknown = null;
  let connection: { needsReconnect: boolean } | null = { needsReconnect: false };
  let at = NOW;
  // A pretend executor: the watch's database work is the integration test's (parent-alerts.integration.ts).
  const ex = {
    transaction: async () => { synced.push(1); },
    delete: () => ({ where: async () => { cleared += 1; } }),
  } as never;
  const deps = {
    store: {} as never,
    ex,
    connection: async () => connection,
    // Like fetchRingCameraRefs: every list Ring answers is noted.
    readDevices: async (householdId: number) => {
      reads.push(householdId);
      if (fail) throw fail;
      noteRingDeviceList(householdId, seen(15), at);
    },
  };
  const watch = async (t: number, households = [1]) => { at = t; return watchRingBatteries(households, deps, t); };

  await watch(NOW);
  assert.deepEqual(reads, [1], "nobody has read Ring: the watch does");
  assert.equal(synced.length, 1, "then the rows are brought in line");
  await watch(NOW + 60_000);
  await watch(NOW + 59 * 60_000);
  assert.deepEqual(reads, [1], "at most once an hour");
  await watch(NOW + 60 * 60_000);
  assert.deepEqual(reads, [1, 1], "an hour later");
  // Home read Ring meanwhile: the watch doesn't.
  noteRingDeviceList(1, seen(15), NOW + 90 * 60_000);
  await watch(NOW + 125 * 60_000);
  assert.deepEqual(reads, [1, 1], "a list Home read 35 minutes ago will do");

  // Failing: back off from 15 minutes, doubling to an hour, a short reason only.
  resetRingDeviceLists();
  resetRingBatteryWatch();
  reads = [];
  fail = new RingError("unavailable", "Ring said something long, maybe with a name in it");
  let t = NOW;
  const result = await watch(t);
  assert.deepEqual(result, { reads: 1, problems: ["unavailable"] });
  await watch(t + 14 * 60_000);
  assert.equal(reads.length, 1, "waits 15 minutes");
  t += 15 * 60_000;
  await watch(t);
  assert.equal(reads.length, 2);
  await watch(t + 29 * 60_000);
  assert.equal(reads.length, 2, "then 30");
  t += 30 * 60_000;
  await watch(t);
  t += 60 * 60_000;
  await watch(t);
  await watch(t + 59 * 60_000);
  assert.equal(reads.length, 4, "never more than hourly");

  // Not connected: Ring isn't asked, and nothing is low any more.
  resetRingBatteryWatch();
  reads = [];
  fail = null;
  connection = null;
  cleared = 0;
  await watch(NOW, [2]);
  assert.deepEqual(reads, []);
  assert.equal(cleared, 1, "the rows go");
  await watch(NOW + 30 * 60_000, [2]);
  assert.equal(cleared, 1, "looked at again hourly, not every minute");
  // Needs reconnecting: Ring isn't asked, and the rows stay as Ring last said.
  resetRingBatteryWatch();
  connection = { needsReconnect: true };
  cleared = 0;
  await watch(NOW, [3]);
  assert.deepEqual(reads, []);
  assert.equal(cleared, 0);

  // The shared hourly cap stops the battery watch too.
  resetRingDeviceLists();
  resetRingBatteryWatch();
  connection = { needsReconnect: false };
  while (takeBackgroundRingRead(NOW));
  await watch(NOW, [4]);
  assert.deepEqual(reads, [], "over the server's hourly budget: no read");
}

// ── against a pretend Ring: the watch's own read is the device list's GET, nothing else ──
resetRingDeviceLists();
resetRingBatteryWatch();
{
  let mode = "battery_low";
  const ring = await startFakeRing({ mode: () => mode });
  process.env.NODE_ENV = "test";
  process.env.RING_OAUTH_URL = ring.url;
  process.env.RING_API_URL = ring.url;
  try {
    const HOUSEHOLD = 41;
    const hardwareId = "11111111-2222-4333-8444-555555555555";
    const signedIn = await ringSignIn({ ...FAKE_RING_LOGIN, code: FAKE_RING_CODE, hardwareId });
    assert.ok(signedIn.kind === "tokens");
    let refreshToken = signedIn.tokens.refreshToken;
    const store: RingTokenStore = {
      async load() { return { refreshToken, hardwareId, needsReconnect: false, version: 1 }; },
      async saveRefreshToken(_householdId, next) { refreshToken = next; },
      async markNeedsReconnect() { /* not in this test */ },
    };
    rememberRingSession(HOUSEHOLD, signedIn.tokens, hardwareId);
    const before = ring.state.calls.length;
    let transactions = 0;
    const deps = { store, connection: async () => ({ needsReconnect: false }), ex: { transaction: async () => { transactions += 1; } } as never };
    const t = Date.now();
    assert.deepEqual(await watchRingBatteries([HOUSEHOLD], deps, t), { reads: 1, problems: [] });
    const calls = ring.state.calls.slice(before) as Array<{ method: string; path: string }>;
    // ringClient's own once-per-session hello (already one of its allowed POSTs), then the list.
    assert.deepEqual(calls.map(call => `${call.method} ${call.path}`), ["POST /clients_api/session", "GET /clients_api/ring_devices"], "one GET of the device list, nothing else");
    const list = lastRingDeviceList(HOUSEHOLD, 60_000)!;
    assert.deepEqual(list.devices.map(d => [d.name, d.kind, d.battery, d.online]), [
      ["Front Door", "doorbell", 15, true],
      ["Driveway", "camera", 75, true],
      ["Backyard Floodlight", "camera", null, false],
      ["Hallway Chime", "chime", null, true],
    ]);
    assert.equal(transactions, 1, "then the rows are brought in line");
    await watchRingBatteries([HOUSEHOLD], deps, t + 30 * 60_000);
    assert.equal(ring.state.calls.length, before + 2, "not again within the hour");
    // Ring down: a short reason, and the watch waits.
    mode = "down";
    assert.deepEqual(await watchRingBatteries([HOUSEHOLD], deps, t + 61 * 60_000), { reads: 1, problems: ["unavailable"] });
    const afterDown = ring.state.calls.length;
    await watchRingBatteries([HOUSEHOLD], deps, t + 70 * 60_000);
    assert.equal(ring.state.calls.length, afterDown, "backs off after a failure");
    mode = "battery_dead";
    await watchRingBatteries([HOUSEHOLD], deps, t + 77 * 60_000);
    assert.deepEqual(lastRingDeviceList(HOUSEHOLD, 60_000)!.devices[0], { id: "1001", name: "Front Door", kind: "doorbell", battery: 15, online: false });
  } finally {
    await ring.close();
  }
}

// Never the wall screen or voice: nothing there reaches the battery watch or its rules.
const src = path.resolve("src");
for (const file of ["routes/kiosk.ts", "routes/kioskRing.ts", "routes/kioskVoice.ts", "lib/voiceAi.ts", "lib/voiceHouseholdReads.ts", "lib/kioskDoorbell.ts", "routes/ai.ts"]) {
  const text = readFileSync(path.join(src, file), "utf8");
  assert.ok(!/ringBattery|ringDeviceList|ring\.battery-low/.test(text), `${file} never touches Ring batteries`);
}
// The battery watch's only Ring call is the camera list's GET.
const watchSource = readFileSync(path.join(src, "lib/ringBatteryWatch.ts"), "utf8");
const ringCalls = [...watchSource.matchAll(/\bfetchRing\w*/g)].map(m => m[0]);
assert.ok(ringCalls.length > 0 && ringCalls.every(name => name === "fetchRingCameraRefs"), `only the device list: ${ringCalls.join(", ")}`);
assert.ok(!/ringGet|fetchRingDings|fetchRingLiveTicket|fetchRingStill|method:\s*"(POST|PUT|PATCH|DELETE)"/.test(watchSource), "no other Ring call, nothing that writes");
// Logs: never a camera's name.
assert.ok(!/log\.\w+\([^)]*name/.test(watchSource));

console.log("ring-battery tests passed");

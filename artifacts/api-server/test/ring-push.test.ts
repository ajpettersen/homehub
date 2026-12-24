import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { RingError, RingPushRefused, rememberRingSession, ringHardwareId, ringSignIn, tellRingPushToken, type RingTokenStore } from "../src/lib/ringClient";
import { McsConnection, PushError, checkinRequest, decryptPushMessage, makePushKeys, pushHosts, registerForPush, type PushCredentials } from "../src/lib/ringPushClient";
import { PUSH_MAX_AGE_MS, parseRingPush } from "../src/lib/ringPushEvents";
import { KEEP_MS, MAX_PER_HOUSEHOLD, MOTION_BURST_MS, doorEvents, doorVersion, forgetDoorEvents, noteDoorEvent, resetDoorEvents, waitForDoorChange, type DoorEvent } from "../src/lib/ringDoorEvents";
import {
  REGISTER_PER_HOUR, noteRingPushMissed, registerCapWait, ringPushCoversDings, ringPushEnabled, ringPushHeard, ringPushHouseholds, ringPushLive,
  ringPushTickForTests, startRingPush, stopRingPush, stopRingPushForTests, type PushDeps, type PushHousehold, type PushLock,
} from "../src/lib/ringPushListener";
import { deviceKey } from "../src/lib/ringDeviceKey";
import { DOORBELL_POPUP_MS, MAX_SCREEN_MOTION, MOTION_POPUP_MS, doorEventsForScreen, doorTag, type WallCamera } from "../src/lib/kioskDoorbell";
import { DOOR_POLL_MS, answerDoor, doorWaitersNow, type DoorAllowed } from "../src/lib/kioskDoorWait";
import { withLiveEvents } from "../src/lib/ringStatus";
import { PUSH_CHECK_EVERY_MS, peekRecentRings, recentRings, resetRingWatch } from "../src/lib/parentAlertsRing";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-ring.mjs
import { FAKE_RING_CODE, FAKE_RING_LOGIN, startFakeRing } from "./fakeRing.mjs";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-ring.mjs
import { ringPushPayload, startFakeRingPush } from "./fakeRingPush.mjs";

const src = path.resolve("src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8");
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(5);
  }
}

// ── the code is the limit ────────────────────────────────────────────────────
{
  const client = read("lib/ringPushClient.ts");
  // Google's push service only: the four registration calls and the push connection. Nothing of Ring's.
  const hosts = new Set([...client.matchAll(/https:\/\/([\w.-]+)/g)].map(match => match[1]));
  assert.deepEqual([...hosts].sort(), ["android.clients.google.com", "fcm.googleapis.com", "fcmregistrations.googleapis.com", "firebaseinstallations.googleapis.com"]);
  assert.ok(/endpoint: `https:\/\/fcm\.googleapis\.com\/fcm\/send\/\$\{gcmToken\}`/.test(client), "fcm.googleapis.com is only named, never called");
  assert.ok(client.includes('{ host: "mtalk.google.com", port: 5228, tls: true }'));
  assert.equal((client.match(/\bfetch\(/g) ?? []).length, 1, "one fetch, in post()");
  assert.ok(!/ring\.com|ringapp/i.test(client), "the push client never calls Ring");
  // No password, sign-in, robot check or way around one (in the code; its comments say so).
  const code = client.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
  assert.ok(!/password|captcha|recaptcha|challenge/i.test(code));
  // Fake addresses only outside production.
  const fakes = { NODE_ENV: "production", RING_PUSH_GOOGLE_URL: "http://127.0.0.1:1", RING_PUSH_MCS_URL: "tcp://127.0.0.1:5081" };
  assert.deepEqual(pushHosts(fakes).mcs, { host: "mtalk.google.com", port: 5228, tls: true });
  assert.equal(pushHosts(fakes).checkin, "https://android.clients.google.com/checkin");
  assert.equal(pushHosts({ ...fakes, NODE_ENV: "test" }).checkin, "http://127.0.0.1:1/checkin");
  assert.deepEqual(pushHosts({ ...fakes, NODE_ENV: "test" }).mcs, { host: "127.0.0.1", port: 5081, tls: false });
  // The check-in names no real time zone.
  assert.ok(checkinRequest().includes(Buffer.from("UTC")));

  // Nothing about a message, a token or a key is ever logged.
  for (const file of ["lib/ringPushClient.ts", "lib/ringPushEvents.ts", "lib/ringDoorEvents.ts", "lib/ringDeviceKey.ts", "lib/kioskDoorWait.ts"]) {
    assert.ok(!/\blog\.\w+\(|console\.|logger\b/.test(read(file)), `${file} logs nothing`);
  }
  const listener = read("lib/ringPushListener.ts") + read("lib/ringPushStart.ts");
  const allowedKeys = new Set(["event", "step", "reason", "waitMin", "ms", "refused", "upMin", "waitSec", "rings", "motion", "other", "dropped"]);
  const logged = [...listener.matchAll(/(?:log|logger)\.(?:info|warn|error)\(\{([\s\S]*?)\}, "Ring push"\)/g)];
  assert.ok(logged.length >= 8, "every log line is a \"Ring push\" line");
  assert.equal((listener.match(/(?:log|logger)\.(?:info|warn|error)\(/g) ?? []).length, logged.length, "no other log lines");
  for (const [, body] of logged) {
    for (const key of body.split(",").map(part => part.trim().split(":")[0].trim()).filter(Boolean)) assert.ok(allowedKeys.has(key), `log key ${key}`);
    assert.ok(!/message|token|credential|keys|name|androidId|security/i.test(body), body);
  }

  // The listener, its starter and the door memory call nothing outside: only the push client talks to Google,
  // and only ringClient talks to Ring.
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
  for (const file of ["lib/ringPushListener.ts", "lib/ringPushStart.ts", "lib/ringDoorEvents.ts", "lib/kioskDoorWait.ts", "lib/kioskDoorCameras.ts", "lib/kioskDoorbell.ts", "lib/ringDeviceKey.ts"]) {
    assert.ok(!/\bfetch\(|https?:|node:(net|tls|https?|dgram)|WebSocket|ringGet|ringPost|ringPatch/.test(strip(read(file))), `${file} calls nothing outside`);
  }
  // Push runs only for households with a working Ring login and at least one camera allowed on the wall
  // screen; a token that no longer opens (a changed SESSION_SECRET) counts as no login.
  const start = read("lib/ringPushStart.ts");
  const chooser = start.slice(start.indexOf("export async function pushHouseholds"), start.indexOf("export function defaultPushDeps"));
  assert.ok(/where\(eq\(ringConnectionsTable\.needsReconnect, false\)\)/.test(chooser));
  assert.ok(/where\(eq\(ringCamerasTable\.onWallScreen, true\)\)/.test(chooser));
  assert.ok(/withCamera\.has\(row\.householdId\) && !!decryptSecret\(row\.sealed, secret, RING_TOKEN_PURPOSE\)/.test(chooser));
  // The lock has a connection of its own, never one of the pool's, and every query on it has a time limit.
  assert.ok(!/\bpool\b/.test(strip(start)) && /newDatabaseClient\(LOCK_CLIENT\)/.test(start) && /query_timeout: 10_000/.test(start));
  // Settings: a camera allowed or taken off starts or stops push at once, and the door pop-ups read it at once.
  const settings = read("routes/ring.ts");
  const cameraRoute = settings.slice(settings.indexOf('router.put("/ring/cameras/:key"'), settings.indexOf('router.put("/ring/wall-settings"'));
  assert.ok(/\} finally \{[\s\S]*?forgetDoorCameras\(scope\.householdId\);\s*if \(change\.onWallScreen !== undefined\) ringPushCamerasChanged\(scope\.householdId\);/.test(cameraRoute), "even when a later step fails");
  const disconnect = settings.slice(settings.indexOf('router.delete("/ring/connection"'), settings.indexOf('router.get("/ring/devices"'));
  assert.ok(disconnect.indexOf("stopRingPush(") < disconnect.indexOf("deleteRingConnection(") && disconnect.indexOf("deleteRingCameras(") < disconnect.indexOf("ringPushCamerasChanged("), "a look after the delete, so no listener outlives a disconnect");
  assert.ok(/if \(change\.onWallScreen === false\) await clearMotionPopups\(scope\.householdId, \[key\]\);/.test(cameraRoute), "motion goes before the camera");
  assert.equal((settings.match(/forgetDoorCameras\(scope\.householdId\)/g) ?? []).length, 3, "camera change, connect, disconnect");
  // A motion switch only lands on a camera still allowed on the wall screen, in the same statement.
  assert.ok(/INSERT INTO ring_motion_popups \(household_id, camera_key\)\s*SELECT household_id, camera_key FROM ring_cameras\s*WHERE household_id = \$\{householdId\} AND camera_key = \$\{key\} AND on_wall_screen/.test(read("lib/ringCameras.ts")));
  // The door wait reads the allowed cameras on every ask, events or not (so its timing says nothing).
  const wait = read("lib/kioskDoorWait.ts");
  const shown = wait.slice(wait.indexOf("async function shown"), wait.indexOf("export async function answerDoor"));
  assert.ok(shown.indexOf("await allowed(") < shown.indexOf("doorEvents(") && !/return \{ doorbell: null/.test(shown));

  // Ring hears exactly one new thing: the push token, by one PATCH.
  const ringClient = read("lib/ringClient.ts");
  const patch = ringClient.slice(ringClient.indexOf("export async function tellRingPushToken"), ringClient.indexOf("const RING_STILL_MAX_BYTES"));
  assert.ok(/fetch\(`\$\{apiBase\(\)\}\/clients_api\/device`, \{\s*method: "PATCH"/.test(patch));
  assert.ok(/device: \{\s*metadata: \{ api_version: RING_API_VERSION, device_model: RING_DEVICE_NAME, pn_dict_version: "2\.0\.0", pn_service: "fcm" \},\s*os: "android",\s*push_notification_token: token,\s*\},\s*\}\)/.test(patch), "the body is the device, its push token and nothing else");
  // No per-camera subscribe, no settings, nothing else.
  assert.ok(!/subscribe|motion_settings|notification_settings/i.test(ringClient));

  // The wall screen reads the memory, never Ring or the push listener; voice and the AI never see door events.
  for (const dir of ["routes", "lib"]) {
    for (const file of readdirSync(path.join(src, dir))) {
      const text = read(`${dir}/${file}`);
      if (/^voice/i.test(file) || file === "ai.ts" || file === "aiLiveContext.ts") {
        assert.ok(!/ringDoorEvents|ringPush|kioskDoorWait|kioskDoorbell/.test(text), `${dir}/${file} knows nothing of door events`);
      }
      if (/^kiosk/i.test(file)) assert.ok(!/ringPush(Client|Listener|Start|Events)/.test(text), `${dir}/${file} never reaches the push listener`);
    }
  }
  assert.ok(!/door|motion/i.test(read("lib/voiceAi.ts").match(/VOICE_AI_TOOLS[\s\S]*?\n\];/)?.[0] ?? "x door"), "the AI step has no door tool");
  const route = read("routes/kioskRing.ts");
  const doorRoute = route.slice(route.indexOf('"/kiosk/ring/doorbell"'), route.indexOf('router.post("/kiosk/ring/view"'));
  assert.ok(doorRoute.includes("answerDoor(") && !/fetchRing|ringTokenStore|recentRings\(/.test(doorRoute), "the door route reads memory only");
  // A pushed ring reaches parents' phones at once.
  assert.ok(/onDoorEvent\(\(_householdId, event\) => \{\s*if \(event\.kind === "ring" && event\.source === "push"\) kickParentAlerts\(\);/.test(read("lib/parentAlerts.ts")));
}

// ── push on or off ───────────────────────────────────────────────────────────
assert.equal(ringPushEnabled({ NODE_ENV: "production" }), true, "on in production");
assert.equal(ringPushEnabled({ NODE_ENV: "production", RING_PUSH: "off" }), false, "unless switched off");
assert.equal(ringPushEnabled({ NODE_ENV: "development" }), false, "off on a dev server, so it never registers against a real account");
assert.equal(ringPushEnabled({ NODE_ENV: "development", RING_PUSH: "on" }), true);
for (const off of ["off", "OFF", "false", "0", "no", " no "]) assert.equal(ringPushEnabled({ NODE_ENV: "production", RING_PUSH: off }), false, `RING_PUSH=${off} turns it off`);
for (const on of ["on", "true", "1", "yes"]) assert.equal(ringPushEnabled({ NODE_ENV: "development", RING_PUSH: on }), true, `RING_PUSH=${on} turns it on outside production`);
assert.equal(ringPushEnabled({ NODE_ENV: "development", RING_PUSH: "off" }), false);
assert.equal(ringPushEnabled({ NODE_ENV: "production", RING_PUSH: "whatever" }), true, "only a clear off turns it off");

// ── Ring's messages ──────────────────────────────────────────────────────────
{
  const now = Date.UTC(2026, 11, 23, 18);
  const at = now - 4_000;
  const ding = parseRingPush(ringPushPayload({ deviceId: "1001", kind: "ding", at, name: "Front Door" }), now)!;
  assert.deepEqual(ding, { ringDeviceId: "1001", kind: "ring", at, name: "Front Door" });
  assert.deepEqual(parseRingPush(ringPushPayload({ deviceId: "2001", kind: "motion", at, name: "Driveway" }), now), { ringDeviceId: "2001", kind: "motion", at, name: "Driveway" });
  assert.deepEqual(parseRingPush(ringPushPayload({ deviceId: "1001", kind: "ding", at, name: "Front Door", layout: "legacy" }), now), { ringDeviceId: "1001", kind: "ring", at, name: "Front Door" });
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "2001", kind: "motion", at, layout: "legacy" }), now)!.kind, "motion");
  // Everything else Ring pushes is nothing to HomeHub.
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "4001", kind: "intercom", at }), now), null);
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "5001", kind: "alarm", at }), now), null);
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "1001", kind: "other", at, layout: "legacy" }), now), null);
  assert.equal(parseRingPush({ notification: { title: "x" } }, now), null);
  assert.equal(parseRingPush("not json", now), null);
  // A 64-bit device id is kept exactly, never rounded.
  const long = { data: { android_config: '{"category":"com.ring.pn.live-event.ding"}', data: `{"device":{"id":12345678901234567,"name":"Gate"},"event":{"ding":{"id":7412345678901234567,"created_at":"${new Date(at).toISOString()}"}}}` } };
  assert.equal(parseRingPush(long, now)!.ringDeviceId, "12345678901234567");
  // Late, future and missing times.
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "1001", at: now - PUSH_MAX_AGE_MS - 1 }), now), null, "held too long: not news");
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "1001", at: now + 30_000 }), now)!.at, now);
  assert.equal(parseRingPush({ data: { android_config: '{"category":"com.ring.pn.live-event.motion"}', data: '{"device":{"id":2001}}' } }, now)!.at, now);
  // Names are plain words only; the rest of Ring's message (location, snapshot, ids) is dropped.
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "1001", at, name: "<b>Front</b> https://x.example" }), now)!.name, null);
  assert.equal(parseRingPush(ringPushPayload({ deviceId: "1001", at, name: "Front\u0000Door" }), now)!.name, "Front Door");
  assert.deepEqual(Object.keys(ding).sort(), ["at", "kind", "name", "ringDeviceId"]);
}

// ── the memory of recent rings and motion ────────────────────────────────────
{
  resetDoorEvents();
  const now = Date.UTC(2026, 11, 23, 18);
  const event = (over: Partial<DoorEvent>): DoorEvent => ({ deviceKey: "front", name: "Front Door", deviceKind: "doorbell", kind: "ring", at: now, source: "push", ...over });
  const v0 = doorVersion(1);
  assert.equal(noteDoorEvent(1, event({}), now), true);
  assert.equal(noteDoorEvent(1, event({ at: now + 10_000, source: "watch" }), now + 10_000), false, "push and the watch saw the same ring");
  assert.notEqual(doorVersion(1), v0);
  assert.equal(noteDoorEvent(1, event({ at: now - KEEP_MS - 1 }), now), false, "too old");
  assert.equal(noteDoorEvent(1, event({ at: now + 2 * 60_000 }), now), false, "from the future");
  // Motion bursts: the first, then the first at least MOTION_BURST_MS after it; decided once.
  for (const seconds of [0, 30, 60, 125, 150, 300]) noteDoorEvent(1, event({ deviceKey: "drive", deviceKind: "camera", kind: "motion", at: now + seconds * 1000 }), now + seconds * 1000);
  const drive = doorEvents(1, KEEP_MS, now + 300_000).filter(found => found.deviceKey === "drive");
  assert.deepEqual(drive.map(found => [Math.round((found.at - now) / 1000), found.burst]), [[0, true], [30, false], [60, false], [125, true], [150, false], [300, true]]);
  assert.equal(MOTION_BURST_MS, 2 * 60_000);
  // A copy each time; other households see nothing.
  doorEvents(1, KEEP_MS, now)[0].name = "changed";
  assert.equal(doorEvents(1, KEEP_MS, now)[0].name, "Front Door");
  assert.deepEqual(doorEvents(2, KEEP_MS, now), []);
  // At most MAX_PER_HOUSEHOLD, newest kept.
  for (let i = 0; i < MAX_PER_HOUSEHOLD + 20; i++) noteDoorEvent(3, event({ deviceKey: `cam${i}`, at: now + i }), now + i);
  assert.equal(doorEvents(3, KEEP_MS, now + 400).length, MAX_PER_HOUSEHOLD);
  // Waiting: resolves on the next event, or on forget, or after its time.
  const version = doorVersion(4);
  let woke = false;
  const waiting = waitForDoorChange(4, version, 5_000).then(() => { woke = true; });
  await sleep(5);
  assert.equal(woke, false);
  noteDoorEvent(4, event({ at: Date.now() }));
  await waiting;
  const v4 = doorVersion(4);
  const forgot = waitForDoorChange(4, v4, 5_000);
  forgetDoorEvents(4);
  await forgot;
  assert.deepEqual(doorEvents(4), []);
  const started = Date.now();
  await waitForDoorChange(4, doorVersion(4), 30);
  assert.ok(Date.now() - started >= 25);
  const aborted = new AbortController();
  const gone = waitForDoorChange(4, doorVersion(4), 5_000, aborted.signal);
  aborted.abort();
  await gone;
  resetDoorEvents();
}

// ── what the wall screen may pop up ──────────────────────────────────────────
const front: WallCamera = { key: "frontKey123", name: "Front Door", spokenName: "front door", kind: "doorbell", ringDeviceId: "1001" };
const drive: WallCamera = { key: "driveKey456", name: "Driveway", spokenName: null, kind: "camera", ringDeviceId: "2001" };
{
  const now = Date.UTC(2026, 11, 23, 18);
  const at = (id: string, kind: "ring" | "motion", ago: number, burst = true): DoorEvent => ({
    deviceKey: deviceKey(id), name: `Ring's ${id}`, deviceKind: kind === "ring" ? "doorbell" : "camera", kind, at: now - ago, source: "push", ...(kind === "motion" ? { burst } : {}),
  });
  const motionOn = new Set([drive.key]);
  // A ring at an allowed doorbell; motion at an allowed camera with motion pop-ups on.
  let shown = doorEventsForScreen([at("1001", "ring", 5_000), at("2001", "motion", 3_000)], [front, drive], motionOn, now);
  assert.deepEqual(shown.events.map(event => [event.kind, event.cameraKey, event.name]), [["ring", "frontKey123", "front door"], ["motion", "driveKey456", "Driveway"]]);
  assert.equal(shown.doorbell!.id, shown.events[0].id, "the ring keeps the older answer's id (no second chime after an update)");
  for (const event of shown.events) {
    assert.match(event.id, /^[A-Za-z0-9_-]{16}$/);
    assert.deepEqual(Object.keys(event).sort(), ["at", "cameraKey", "id", "kind", "name"], "an id, the kind, the time, the key and the family's name: nothing else");
    assert.ok(!JSON.stringify(event).includes("1001") && !JSON.stringify(event).includes("2001") && !JSON.stringify(event).includes(deviceKey("2001")));
  }
  assert.equal(shown.nextChangeAt, now - 3_000 + MOTION_POPUP_MS, "wakes when the motion pop-up ends");
  // Motion only with the camera's switch on, only from a camera on the wall screen, only a burst's first, only for a minute.
  assert.deepEqual(doorEventsForScreen([at("2001", "motion", 3_000)], [front, drive], new Set(), now).events, []);
  assert.deepEqual(doorEventsForScreen([at("2001", "motion", 3_000)], [front], motionOn, now).events, [], "not on the wall screen (the cabin's): nothing at all");
  assert.deepEqual(doorEventsForScreen([at("2001", "motion", 3_000, false)], [front, drive], motionOn, now).events, [], "within 2 minutes of the last pop-up");
  assert.deepEqual(doorEventsForScreen([at("2001", "motion", MOTION_POPUP_MS + 1)], [front, drive], motionOn, now).events, []);
  // A camera's motion while its doorbell's ring is up: the ring says it all.
  const doorMotion = { ...at("1001", "motion", 2_000), deviceKind: "doorbell" as const };
  shown = doorEventsForScreen([at("1001", "ring", 10_000), doorMotion], [front, drive], new Set([front.key, drive.key]), now);
  assert.deepEqual(shown.events.map(event => event.kind), ["ring"]);
  // A ring only from a doorbell, and only for 2 minutes.
  assert.deepEqual(doorEventsForScreen([at("1001", "ring", DOORBELL_POPUP_MS + 1)], [front], motionOn, now).events, []);
  assert.deepEqual(doorEventsForScreen([at("2001", "ring", 1_000)], [drive], motionOn, now).events, [], "a camera that isn't a doorbell never shows a ring");
  // At most MAX_SCREEN_MOTION motion pop-ups, newest first.
  const many: WallCamera[] = [1, 2, 3, 4].map(n => ({ key: `cam${n}Key0000`, name: `Cam ${n}`, spokenName: null, kind: "camera", ringDeviceId: `300${n}` }));
  shown = doorEventsForScreen(many.map((camera, i) => at(camera.ringDeviceId, "motion", (i + 1) * 1_000)), many, new Set(many.map(camera => camera.key)), now);
  assert.deepEqual(shown.events.map(event => event.name), ["Cam 1", "Cam 2"].slice(0, MAX_SCREEN_MOTION));
  // The tag changes exactly when what's shown changes.
  assert.equal(doorTag([]), "none");
  assert.equal(doorTag(shown.events), doorTag([...shown.events]));
  assert.notEqual(doorTag(shown.events), doorTag(shown.events.slice(0, 1)));
}

// ── Home's card: Ring's history plus what push brought ───────────────────────
{
  const at = Date.UTC(2026, 11, 23, 18);
  const history = [{ at: new Date(at - 60_000).toISOString(), device: "Front Door", deviceKind: "doorbell" as const, kind: "ding" as const, answered: false }];
  const live: DoorEvent[] = [
    { deviceKey: "a", name: "Front Door", deviceKind: "doorbell", kind: "ring", at: at - 50_000, source: "push" }, // the same ring as history's
    { deviceKey: "b", name: "Driveway", deviceKind: "camera", kind: "motion", at, source: "push", burst: true },
  ];
  const merged = withLiveEvents(history, live);
  assert.deepEqual(merged.map(event => [event.device, event.kind, event.answered]), [["Driveway", "motion", null], ["Front Door", "ding", false]]);
  assert.equal(withLiveEvents(history, []), history);
}

// ── registering with (pretend) Google ────────────────────────────────────────
let pushMode = "ok";
const push = await startFakeRingPush({ mode: () => pushMode });
const env = { NODE_ENV: "test", RING_PUSH_GOOGLE_URL: push.googleUrl, RING_PUSH_MCS_URL: push.mcsUrl };
const noWait = async () => undefined;
let ringMode = "ok";
const ring = await startFakeRing({ mode: () => ringMode });
process.env.NODE_ENV = "test";
process.env.RING_OAUTH_URL = ring.url;
process.env.RING_API_URL = ring.url;

try {
  const credentials = await registerForPush({ env, wait: noWait });
  assert.match(credentials.token, /^fakefcm\d+:APA91b/);
  assert.deepEqual(push.state.calls.map((call: { path: string }) => call.path), ["/checkin", "/c2dm/register3", "/v1/projects/ring-17770/installations", "/v1/projects/ring-17770/registrations"]);
  // Google's "not ready yet" is asked again; anything else is a reason code.
  pushMode = "register_busy";
  await registerForPush({ env, wait: noWait });
  const failsWith = (step: string, reason: string) => (error: unknown) => error instanceof PushError && error.step === step && error.reason === reason;
  pushMode = "register_refused";
  await assert.rejects(registerForPush({ env, wait: noWait }), failsWith("register", "DEPRECATED_ENDPOINT"));
  pushMode = "checkin_down";
  await assert.rejects(registerForPush({ env, wait: noWait }), failsWith("checkin", "http_500"));
  pushMode = "fcm_forbidden";
  await assert.rejects(registerForPush({ env, wait: noWait }), failsWith("fcm", "http_403"));
  pushMode = "ok";
  await assert.rejects(registerForPush({ env: { NODE_ENV: "test", RING_PUSH_GOOGLE_URL: "http://127.0.0.1:9" }, wait: noWait }), failsWith("checkin", "network"));

  // ── the push connection ────────────────────────────────────────────────────
  type Heard = { ready: number; messages: unknown[]; dropped: string[]; closed: Array<[string, boolean]> };
  const connect = (credentialsFor: PushCredentials, memory = { unacknowledged: [] as string[], seen: [] as string[] }) => {
    const heard: Heard = { ready: 0, messages: [], dropped: [], closed: [] };
    const connection = new McsConnection(credentialsFor, {
      onReady: () => { heard.ready += 1; },
      onMessage: message => { heard.messages.push(message); },
      onDropped: reason => { heard.dropped.push(reason); },
      onClose: (reason, refused) => { heard.closed.push([reason, refused]); },
    }, memory, pushHosts(env).mcs);
    connection.start();
    return { connection, heard, memory };
  };
  const first = connect(credentials);
  await until(() => first.heard.ready === 1);
  const payload = ringPushPayload({ deviceId: "1001", kind: "ding" });
  assert.equal(push.send(credentials.token, payload, "0:1%abc"), true);
  await until(() => first.heard.messages.length === 1);
  assert.deepEqual(first.heard.messages[0], payload, "decrypted with this registration's own keys");
  await until(() => push.state.acks.includes("0:1%abc"));
  // The same message again (Google resends after a reconnect): skipped.
  push.send(credentials.token, payload, "0:1%abc");
  push.send(credentials.token, { data: { x: "1" } }, "0:2%def");
  await until(() => first.heard.messages.length === 2);
  assert.deepEqual(first.heard.messages[1], { data: { x: "1" } });
  // Google drops the connection: the listener hears why, and the next login says what arrived.
  push.dropConnections();
  await until(() => first.heard.closed.length === 1);
  assert.equal(first.heard.closed[0][1], false, "not refused: same registration, connect again");
  const again = connect(credentials, first.memory);
  await until(() => again.heard.ready === 1);
  assert.deepEqual(push.state.logins.at(-1).received, ["0:1%abc", "0:2%def"], "what arrived goes with the next login, so Google doesn't send it again");
  again.connection.stop();
  // A message encrypted to other keys is dropped, never passed on.
  const other = { ...credentials, keys: makePushKeys() };
  const wrongKeys = connect(other);
  await until(() => wrongKeys.heard.ready === 1);
  push.send(credentials.token, payload);
  await until(() => wrongKeys.heard.dropped.length === 1);
  assert.deepEqual(wrongKeys.heard.dropped, ["unreadable"]);
  assert.equal(wrongKeys.heard.messages.length, 0);
  wrongKeys.connection.stop();
  assert.throws(() => decryptPushMessage(Buffer.alloc(40), "dh=" + Buffer.alloc(65, 4).toString("base64url"), "salt=" + Buffer.alloc(16).toString("base64url"), credentials.keys));
  // Google turns the login down: a new registration is needed.
  pushMode = "login_refused";
  const refused = connect(credentials);
  await until(() => refused.heard.closed.length === 1);
  assert.deepEqual(refused.heard.closed[0], ["login_refused", true]);
  pushMode = "ok";

  // ── telling Ring the token ─────────────────────────────────────────────────
  const HOUSEHOLD = 7;
  const hardwareId = ringHardwareId(HOUSEHOLD, "test-secret");
  await ringSignIn({ ...FAKE_RING_LOGIN, hardwareId });
  const signedIn = await ringSignIn({ ...FAKE_RING_LOGIN, code: FAKE_RING_CODE, hardwareId });
  assert.ok(signedIn.kind === "tokens");
  type Row = { refreshToken: string; hardwareId: string; needsReconnect: boolean; version: number };
  const rows = new Map<number, Row>([[HOUSEHOLD, { refreshToken: signedIn.tokens.refreshToken, hardwareId, needsReconnect: false, version: 1 }]]);
  const store: RingTokenStore = {
    async load(householdId) { const row = rows.get(householdId); return row ? { ...row } : null; },
    async saveRefreshToken(householdId, refreshToken, version) {
      const row = rows.get(householdId);
      if (row && row.version === version) rows.set(householdId, { ...row, refreshToken, version: row.version + 1 });
    },
    async markNeedsReconnect(householdId, version) {
      const row = rows.get(householdId);
      if (row && row.version === version) rows.set(householdId, { ...row, needsReconnect: true, version: row.version + 1 });
    },
  };
  rememberRingSession(HOUSEHOLD, signedIn.tokens, hardwareId);
  await until(() => ring.state.sessions.length > 0);
  await tellRingPushToken(HOUSEHOLD, store, credentials.token);
  assert.equal(ring.state.pushTokens.at(-1), credentials.token);
  assert.equal(ring.state.pushHardwareIds.at(-1), hardwareId, "as the same HomeHub client Ring already lists");
  await assert.rejects(tellRingPushToken(HOUSEHOLD, store, "not a token"), (error: unknown) => error instanceof RingError);
  ringMode = "push_refused";
  await assert.rejects(tellRingPushToken(HOUSEHOLD, store, credentials.token), (error: unknown) => error instanceof RingPushRefused && error.status === 422 && error.problem === "unavailable");
  // Refused even on a fresh access token: one refresh, then a refusal the listener waits hours on (not a refresh every few minutes).
  ringMode = "push_unauthorized";
  const refreshesBefore = ring.state.calls.filter((call: { grant?: string }) => call.grant === "refresh_token").length;
  await assert.rejects(tellRingPushToken(HOUSEHOLD, store, credentials.token), (error: unknown) => error instanceof RingPushRefused && error.status === 401);
  assert.equal(ring.state.calls.filter((call: { grant?: string }) => call.grant === "refresh_token").length, refreshesBefore + 1, "one refresh, no more");
  ringMode = "ok";
  await assert.rejects(tellRingPushToken(99, store, credentials.token), (error: unknown) => error instanceof RingError && error.problem === "not_connected");
  const ringCallsBefore = ring.state.calls.length;

  // ── the listener, end to end ───────────────────────────────────────────────
  const lock = { held: false, healthyNow: true, lostHandler: () => undefined as void };
  const memoryLock: PushLock = {
    async acquire() { lock.held = true; return true; },
    async healthy() { return lock.healthyNow; },
    release() { lock.held = false; },
    onLost(handler) { lock.lostHandler = handler; },
  };
  const lines: Array<[object, string]> = [];
  const logs = { info: (data: object, message: string) => { lines.push([data, message]); }, warn: (data: object, message: string) => { lines.push([data, message]); } };
  const listed = (...ids: number[]): PushHousehold[] => ids.map(householdId => ({ householdId, stamp: "1" }));
  let households = listed(HOUSEHOLD);
  const deps: PushDeps = {
    households: async () => households,
    register: () => registerForPush({ env, wait: noWait }),
    connect: (credentialsFor, handlers, memory) => new McsConnection(credentialsFor, handlers, memory, pushHosts(env).mcs),
    tellRing: (householdId, token) => tellRingPushToken(householdId, store, token),
    lock: memoryLock,
    now: Date.now,
  };
  const tokensBefore = ring.state.pushTokens.length;
  const startedAt = performance.now();
  startRingPush(logs, deps);
  await until(() => ringPushLive(HOUSEHOLD));
  const readyMs = performance.now() - startedAt;
  assert.equal(ring.state.pushTokens.length, tokensBefore + 1, "Ring told once");
  const token = ring.state.pushTokens.at(-1);
  assert.equal(ringPushHeard(HOUSEHOLD), false, "nothing delivered yet");
  const newRingCalls = ring.state.calls.slice(ringCallsBefore).map((call: { method: string; path: string }) => `${call.method} ${call.path}`);
  assert.deepEqual([...new Set(newRingCalls)], ["PATCH /clients_api/device"], "the only Ring call push makes");

  // A screen waiting with nothing shown hears a ring the moment it's pushed.
  const allowed = async (): Promise<DoorAllowed> => ({ cameras: [front, drive], motionKeys: new Set([drive.key]) });
  const timings: Record<string, number> = { registerAndTellMs: Math.round(readyMs) };
  const timed = async (name: string, deviceId: string, kind: string, seen = "none") => {
    const waiting = answerDoor(HOUSEHOLD, seen, allowed);
    await sleep(20);
    const sent = performance.now();
    assert.equal(push.send(token, ringPushPayload({ deviceId, kind, name: kind === "ding" ? "Front Door" : "Driveway" })), true);
    const answer = (await waiting)!;
    timings[name] = Math.round((performance.now() - sent) * 10) / 10;
    return answer;
  };
  const rang = await timed("ringToScreenMs", "1001", "ding");
  assert.deepEqual(rang.events.map(event => [event.kind, event.cameraKey]), [["ring", "frontKey123"]]);
  assert.equal(rang.waitMs, 0, "ask again at once");
  assert.equal(ringPushHeard(HOUSEHOLD), true);
  assert.equal(ringPushCoversDings(HOUSEHOLD, deviceKey("1001")), true, "this doorbell's rings come by push now");
  assert.equal(ringPushCoversDings(HOUSEHOLD, deviceKey("1002")), false, "another doorbell's don't, until one arrives");
  const moved = await timed("motionToScreenMs", "2001", "motion", rang.v);
  assert.deepEqual(moved.events.map(event => event.kind), ["ring", "motion"]);
  // Motion at a camera that isn't on the wall screen (the cabin's) is noted but never ends a wait early.
  const quiet = answerDoor(HOUSEHOLD, moved.v, allowed, undefined, 300);
  const quietFrom = performance.now();
  push.send(token, ringPushPayload({ deviceId: "2002", kind: "motion", name: "Backyard Floodlight" }));
  const unchanged = (await quiet)!;
  assert.ok(performance.now() - quietFrom >= 280, "answered only when its time was up");
  assert.equal(unchanged.v, moved.v);
  assert.ok(doorEvents(HOUSEHOLD).some(event => event.deviceKey === deviceKey("2002")), "noted for Home's card");
  // Old pages (no tag) are answered at once with the old 20-second poll.
  assert.equal((await answerDoor(HOUSEHOLD, null, allowed))!.waitMs, DOOR_POLL_MS);
  // The screen going away ends its wait without an answer.
  const leaving = new AbortController();
  const left = answerDoor(HOUSEHOLD, moved.v, allowed, leaving.signal);
  await sleep(10);
  assert.equal(doorWaitersNow(), 1);
  leaving.abort();
  assert.equal(await left, null);
  assert.equal(doorWaitersNow(), 0);
  console.log("Ring push timings (fake Google and Ring on this machine):", JSON.stringify(timings));

  // Push missed a ring: that doorbell goes back to the minute's history reads for a while.
  noteRingPushMissed(HOUSEHOLD, deviceKey("1001"));
  assert.equal(ringPushCoversDings(HOUSEHOLD, deviceKey("1001")), false);

  // Ring connection gone: that household stops at once; another server holding the lock: this one stops.
  stopRingPush(HOUSEHOLD);
  assert.equal(ringPushLive(HOUSEHOLD), false);
  await until(() => push.state.connections.size === 0);
  households = listed(HOUSEHOLD);
  await ringPushTickForTests();
  await until(() => ringPushLive(HOUSEHOLD));
  // The last camera taken off the wall screen: the household leaves the list, and push stops and drops its credentials.
  households = [];
  await ringPushTickForTests();
  assert.equal(ringPushLive(HOUSEHOLD), false);
  assert.deepEqual(ringPushHouseholds(), []);
  assert.equal(lock.held, false, "with nobody using it, the lock's connection goes back too");
  await until(() => push.state.connections.size === 0);
  const tokensWhileOff = ring.state.pushTokens.length;
  await ringPushTickForTests();
  assert.equal(ring.state.pushTokens.length, tokensWhileOff, "nothing told while no camera is allowed");
  households = listed(HOUSEHOLD);
  await ringPushTickForTests();
  await until(() => ringPushLive(HOUSEHOLD));
  lock.healthyNow = false;
  await ringPushTickForTests();
  assert.equal(ringPushLive(HOUSEHOLD), false, "the lock's connection dropped: stop before another server takes over");
  assert.equal(lock.held, false);
  await until(() => push.state.connections.size === 0);
  // Every log line was a reason code or a number.
  for (const [data, message] of lines) {
    assert.equal(message, "Ring push");
    for (const value of Object.values(data)) assert.ok(typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && /^[a-z0-9_]{1,40}$/i.test(value)), JSON.stringify(data));
  }
  assert.ok(lines.some(([data]) => (data as { event?: string }).event === "lock_lost"));
  stopRingPushForTests();

  // ── whatever goes wrong, it stays bounded (fake time, fake Google and Ring) ──
  {
    const T0 = Date.UTC(2026, 11, 23, 12);
    let fakeNow = T0;
    let registers = 0;
    let tells = 0;
    let connects = 0;
    let stops = 0;
    let registerFails = true;
    let tellFails: unknown = null;
    let list: PushHousehold[] = [{ householdId: 8, stamp: "a" }];
    const fakeCredentials = { androidId: "1", securityToken: "2", token: `fakefcm1:APA91b${"x".repeat(30)}`, keys: makePushKeys() } as PushCredentials;
    const steadyLock: PushLock = { async acquire() { return true; }, async healthy() { return true; }, release() { /* nothing held */ }, onLost() { /* never lost */ } };
    const seen: Array<Record<string, unknown>> = [];
    const keep = (data: object) => { seen.push(data as Record<string, unknown>); };
    const bounded: PushDeps = {
      households: async () => list,
      register: async () => {
        registers += 1;
        if (registerFails) throw new PushError("checkin", "http_500");
        return fakeCredentials;
      },
      connect: (_credentials, handlers) => ({ start() { connects += 1; setImmediate(() => handlers.onReady()); }, stop() { stops += 1; } }),
      tellRing: async () => {
        tells += 1;
        if (tellFails) throw tellFails;
      },
      lock: steadyLock,
      now: () => fakeNow,
    };
    const settle = () => sleep(10);
    const minute = async (ms: number) => {
      fakeNow += ms;
      await ringPushTickForTests();
      await settle();
    };
    startRingPush({ info: keep, warn: keep }, bounded);
    await until(() => registers === 1);
    await settle();
    // Google refusing: 2, 4, 8 minutes apart, then the hour's cap holds the fifth however the back-off falls.
    for (const waitMin of [2, 4, 8]) await minute(waitMin * 60_000 + 1_000);
    assert.equal(registers, REGISTER_PER_HOUR);
    await minute(16 * 60_000 + 1_000);
    assert.equal(registers, REGISTER_PER_HOUR, "capped: no fifth registration inside the hour");
    assert.ok(seen.some(data => data.event === "register_capped"));
    assert.ok(registerCapWait(8, fakeNow) > 25 * 60_000);
    await minute(30 * 60_000);
    assert.equal(registers, REGISTER_PER_HOUR + 1, "the next one once the hour has passed");

    // Ring refuses the login (a stored token that won't open, or one Ring turned down): left alone.
    registerFails = false;
    tellFails = new RingError("reconnect", "needs reconnecting");
    await minute(REGISTER_PER_HOUR * 60 * 60_000);
    await until(() => tells === 1);
    await settle();
    assert.equal(ringPushLive(8), false);
    const registersParked = registers;
    for (let i = 0; i < 5; i++) await minute(60_000);
    assert.equal(registers, registersParked, "no new Google registration every minute");
    assert.equal(tells, 1, "and nothing more sent to Ring");
    assert.ok(stops >= 1, "its connection closed");
    // A parent reconnects (the login row changes, from any server): it starts again.
    tellFails = null;
    list = [{ householdId: 8, stamp: "b" }];
    await minute(60_000);
    await until(() => ringPushLive(8));
    assert.equal(registers, registersParked + 1);

    // Ring turns the token itself down: told again only hours later.
    tellFails = new RingPushRefused(422);
    stopRingPush(8);
    list = [{ householdId: 8, stamp: "c" }];
    const tellsBefore = tells;
    await minute(60_000);
    await until(() => tells === tellsBefore + 1);
    await settle();
    for (let i = 0; i < 5; i++) await minute(60 * 60_000);
    assert.equal(tells, tellsBefore + 1, "not asked again for six hours");
    await minute(60 * 60_000 + 1_000);
    await until(() => tells === tellsBefore + 2);
    assert.ok(seen.some(data => data.event === "tell_refused" && data.reason === "http_422"));
    assert.ok(connects >= 2);
    for (const data of seen) {
      for (const value of Object.values(data)) assert.ok(typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && /^[a-z0-9_]{1,40}$/i.test(value)), JSON.stringify(data));
    }
    stopRingPushForTests();
  }

  // ── the parents' doorbell watch with push ──────────────────────────────────
  resetRingWatch();
  const now = Date.now();
  let historyReads = 0;
  let missed = 0;
  let covered = true;
  let dings: string[] = [];
  const watchDeps = {
    store,
    listDoorbells: async () => [{ id: "1001", name: "Front Door", kind: "doorbell" as const }],
    readDings: async () => { historyReads += 1; return dings; },
    pushCovers: () => covered,
    pushMissed: () => { missed += 1; },
  };
  // Pushed rings are what the watch reports, without reading history every minute.
  noteDoorEvent(HOUSEHOLD, { deviceKey: deviceKey("1001"), name: "Front Door", deviceKind: "doorbell", kind: "ring", at: now - 10_000, source: "push" }, now);
  let rings = await recentRings(HOUSEHOLD, watchDeps, now);
  assert.equal(rings.length, 1);
  assert.equal(historyReads, 1, "one check that push didn't miss anything");
  rings = await recentRings(HOUSEHOLD, watchDeps, now + 60_000);
  assert.equal(historyReads, 1, "covered by push: no read for PUSH_CHECK_EVERY_MS");
  assert.deepEqual(peekRecentRings(HOUSEHOLD, now + 60_000).map(found => found.at), [now - 10_000]);
  // History shows a ring push never delivered: noted, and push is marked as missing that doorbell.
  dings = [new Date(now + PUSH_CHECK_EVERY_MS - 2 * 60_000).toISOString()];
  await recentRings(HOUSEHOLD, watchDeps, now + PUSH_CHECK_EVERY_MS + 1_000);
  assert.equal(historyReads, 2);
  assert.equal(missed, 1);
  // Not covered: the minute's reads, as before.
  covered = false;
  await recentRings(HOUSEHOLD, watchDeps, now + PUSH_CHECK_EVERY_MS + 61_000);
  assert.equal(historyReads, 3);
  resetRingWatch();
} finally {
  stopRingPushForTests();
  await push.close();
  await ring.close();
}

// ── one server at a time (a real Postgres advisory lock; only when a database is set) ──
if (process.env.DATABASE_URL) {
  const { postgresPushLock } = await import("../src/lib/ringPushStart");
  const { pool } = await import("@workspace/db");
  const first = postgresPushLock();
  const second = postgresPushLock();
  assert.equal(await first.acquire(), true);
  assert.equal(await second.acquire(), false, "a second server waits");
  assert.equal(await first.healthy(), true);
  first.release();
  assert.equal(await first.healthy(), false, "let go: no longer held");
  await sleep(50);
  assert.equal(await second.acquire(), true, "and takes over once the first lets go");
  second.release();
  await pool.end();
} else {
  console.log("ring-push: no DATABASE_URL, skipped the advisory lock check");
}

console.log("ring-push tests passed");

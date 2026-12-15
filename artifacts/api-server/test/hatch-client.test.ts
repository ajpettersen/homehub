import assert from "node:assert/strict";
import { HATCH_EDIT_LIMITS, allowHatchEdit, resetHatchEditLimits } from "../src/lib/hatchEditLimits";
import { HatchAlarmShapeError, HatchEditError, alarmDaysPayload, alarmEnabledPayload, alarmWakeTimePayload, editHatchAlarm, hatchDeviceKey, localNowIn } from "../src/lib/hatchClient";
import { HatchAuthError, HatchRateError, IOT_PRODUCTS, hatchFailuresOnly, alarmSourceOf, restoreAlarmsAsRoutines, buildDevice, shapeOf, daysOfWeekLabel, forgetHatchAccount, getHatchSnapshot, hatchReadProblem, verifyHatchLogin, wakeTimeOf, type HatchAccount } from "../src/lib/hatchClient";

// ── pure helpers ──────────────────────────────────────────────────────────────
assert.equal(daysOfWeekLabel(127), "Every day");
assert.equal(daysOfWeekLabel(2 | 4 | 8 | 16 | 32), "Weekdays");
assert.equal(daysOfWeekLabel(1 | 64), "Weekends");
assert.equal(daysOfWeekLabel(2 | 8), "Mon, Wed");
assert.equal(daysOfWeekLabel(0), "Once");
assert.equal(daysOfWeekLabel(null), "Once");
assert.equal(daysOfWeekLabel(undefined), "Once");

// Wake time is the end of the sunrise window; fall back to the start.
assert.equal(wakeTimeOf({ startTime: "2026-05-08T07:30:00", endTime: "2026-05-08T08:00:00" }), "08:00");
assert.equal(wakeTimeOf({ startTime: "2026-05-08T07:30:00", endTime: null }), "07:30");
assert.equal(wakeTimeOf({}), null);

const restore = buildDevice(
  { macAddress: "AA:BB:CC:DD:EE:01", name: "  Maya's room ", product: "restoreV5" },
  [
    { id: 2, name: "Later", type: "alarm", enabled: false, endTime: "2026-05-08T08:00:00", daysOfWeek: 1 | 64, displayOrder: 2 },
    { id: 1, name: "School", type: "alarm", enabled: true, endTime: "2026-05-08T06:45:00", daysOfWeek: 2 | 4 | 8 | 16 | 32, displayOrder: 1 },
    { id: 9, name: "Not an alarm", type: "routine", enabled: true },
  ],
);
assert.ok(restore);
assert.equal(restore.name, "Maya's room");
assert.equal(restore.alarmsSupported, true);
assert.deepEqual(restore.alarms.map(alarm => alarm.name), ["School", "Later"], "alarms only, in display order");
assert.equal(restore.alarms[0].wakeTime, "06:45");
assert.equal(restore.alarms[0].days, "Weekdays");
assert.equal(restore.alarms[1].enabled, false);
assert.ok(!restore.id.includes("AA:BB"), "the device's MAC address is not exposed as its id");

const oldRest = buildDevice({ macAddress: "AA:BB:CC:DD:EE:02", name: "Leo's old Rest", product: "restBaby" }, null);
assert.ok(oldRest);
assert.equal(oldRest.alarmsSupported, false, "a device whose schedules couldn't be read is flagged as unreadable");
assert.deepEqual(oldRest.alarms, []);
assert.equal(buildDevice({ name: "No mac", product: "restoreV5" }, []), null, "devices without a MAC are ignored");

// ── client against a pretend Hatch ────────────────────────────────────────────
assert.equal(await getHatchSnapshot(null), null, "no login means no network calls and no data");

const account: HatchAccount = { key: "household:1", email: "parent@example.com", password: "not-a-real-password" };

type Call = { method: string; path: string; search: string; auth: string | null; body: unknown };
const calls: Call[] = [];
let rejectNextAuthedCall = false;
let loginStatus = 200;
let loginMode: "ok" | "error-payload" | "real-failure" = "ok";
let expiredStyle: "http" | "payload" = "http";
// Switches for the failure cases further down.
let memberProducts: string[] = ["riot", "restoreFuture"];
/** Products the device list refuses: a request naming any of them is turned down whole, as real Hatch is suspected to do. */
let refusedProducts = new Set<string>();
let refusalStyle: "payload" | "http" = "payload";
/** Status the device list answers with instead of devices (500 = outage, 429 = slow down). */
let devicesStatus = 200;
let devicesErrorPayload = false;
let failingRoutineMac: string | null = null;
let oddDeviceInList = false;
/** Adds an original Restore (alarm/v1) and a Restore 3 whose alarms only come back typed. */
let restoresInList = false;
/** Where the original Restore's alarms are served: data.hatchbaby.com, or only prod-sleep (as Hatch's app). */
let restoreAlarmHost: "data" | "prod-sleep" | "none" = "data";
/** Adds a Restore 3 and an unknown Restore model with no schedule anywhere routine/v3 looks. */
let emptyRestoresInList = false;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  calls.push({
    method: init?.method ?? "GET",
    path: url.pathname,
    search: url.search,
    auth: headers.get("X-HatchBaby-Auth"),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  assert.ok(url.origin === "https://data.hatchbaby.com" || url.origin === "https://prod-sleep.hatchbaby.com", "only ever talks to Hatch");
  if (url.origin === "https://prod-sleep.hatchbaby.com") assert.ok(url.pathname.startsWith("/service/app/alarm/v1/fetch/"), "the second host is only asked for Restore alarms");
  if (url.pathname.startsWith("/service/app/alarm/v1/fetch/")) {
    const servedHere = (restoreAlarmHost === "data" && url.origin === "https://data.hatchbaby.com") || (restoreAlarmHost === "prod-sleep" && url.origin === "https://prod-sleep.hatchbaby.com");
    if (!servedHere) return json({}, 404);
    const alarmMac = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    if (alarmMac === "AA:BB:CC:DD:EE:06") {
      return json({ status: "success", payload: [
        { id: 61, active: true, enabled: true, daysOfWeek: 62, time: "2026-01-05 06:50:00" },
        { id: 62, active: false, enabled: true, daysOfWeek: 62, time: "2026-01-05 06:40:00" },
      ] });
    }
    if (alarmMac === "AA:BB:CC:DD:EE:07") return json({ status: "failure", errorCode: "404", message: "No alarms for AA:BB:CC:DD:EE:07" });
    assert.equal(alarmMac, "AA:BB:CC:DD:EE:04");
    // Shaped like dahlb/hatch_rest_api's docs/restore.md: a deleted alarm, a spent one-off, a weekend alarm switched off.
    return json({ status: "success", payload: [
      { id: 1002, active: true, enabled: true, daysOfWeek: 62, time: "2026-01-05 07:00:00", absoluteTime: 1767614400000, macAddress: "AA:BB:CC:DD:EE:04", isExpiredOneOff: false },
      { id: 1001, active: false, enabled: true, daysOfWeek: 62, time: "2026-01-05 06:00:00", macAddress: "AA:BB:CC:DD:EE:04" },
      { id: 1003, active: true, enabled: true, daysOfWeek: 0, time: "2026-01-04 09:00:00", isExpiredOneOff: true },
      { id: 1004, active: true, enabled: false, daysOfWeek: 65, time: "2026-01-03 08:15:00" },
    ] });
  }
  if (url.pathname === "/public/v1/login") {
    if (loginMode === "real-failure") return json({ errorCode: "1001", message: "Login failed for [parent@example.com]", payload: null, status: "failure", sync: null });
    if (loginMode === "error-payload") return json({ status: "error", errorCode: "2002", message: "Invalid credentials" });
    if (loginStatus !== 200) return json({}, loginStatus);
    return json({ status: "success", token: `token-${calls.filter(c => c.path === "/public/v1/login").length}` });
  }
  if (rejectNextAuthedCall) {
    rejectNextAuthedCall = false;
    return expiredStyle === "payload" ? json({ status: "error", errorCode: "1001", message: "session invalid" }) : json({}, 401);
  }
  if (url.pathname === "/service/app/v2/member") {
    return json({ status: "success", payload: { id: 1, email: "probe@example.com", firstName: "Probe", products: memberProducts, locations: [{ id: 3, locationName: "Cabin" }] } });
  }
  if (url.pathname === "/service/app/iotDevice/v2/fetch") {
    // Like Hatch, only devices of the requested products come back.
    const requested = new Set(url.searchParams.getAll("iotProducts"));
    if (devicesStatus !== 200) return json({}, devicesStatus);
    if (devicesErrorPayload) return json({ status: "failure", errorCode: "5000", message: "Something went wrong for AA:BB:CC:DD:EE:01", payload: null });
    if ([...requested].some(product => refusedProducts.has(product))) {
      return refusalStyle === "http"
        ? json({ status: "failure", errorCode: "400", message: "Invalid iotProducts" }, 400)
        : json({ status: "failure", errorCode: "2001", message: "Unknown product", payload: null });
    }
    const all: Array<Record<string, unknown>> = [
      { macAddress: "AA:BB:CC:DD:EE:01", name: "Maya's room", product: "restoreV5", productDevice: { marketingName: "Restore 3" } },
      { macAddress: "AA:BB:CC:DD:EE:02", name: "Leo's Rest", product: "riot", productDevice: { marketingName: "Rest 2nd Gen" } },
      { macAddress: "AA:BB:CC:DD:EE:03", name: "Noor's night", product: "restoreFuture", productDevice: { marketingName: "Restore Next" } },
    ];
    if (restoresInList) {
      all.push(
        { macAddress: "AA:BB:CC:DD:EE:04", name: "My Restore", product: "restore", productDevice: { marketingName: "Restore 3" } },
        { macAddress: "AA:BB:CC:DD:EE:05", name: "Mom's Restore", product: "restoreV5", productDevice: { marketingName: "Restore 3" } },
      );
    }
    if (emptyRestoresInList) {
      all.push(
        { macAddress: "AA:BB:CC:DD:EE:06", name: "Daphne's Restore", product: "restoreV5", productDevice: { marketingName: "Restore 3" } },
        { macAddress: "AA:BB:CC:DD:EE:07", name: "Newer Restore", product: "restoreV6", productDevice: { marketingName: "Restore 3" } },
      );
    }
    const listed = all.filter(device => requested.has(device.product as string));
    if (oddDeviceInList && requested.has("restoreV5")) listed.push({ macAddress: 42, product: { odd: true } }, { name: "No details" });
    return json({ status: "success", payload: oddDeviceInList ? [...listed, "not a device", null] : listed });
  }
  if (url.pathname === "/service/app/routine/v2/fetch") {
    assert.equal(url.searchParams.get("types"), "routine");
    if (url.searchParams.get("macAddress") === "AA:BB:CC:DD:EE:06") {
      return json({ status: "success", payload: [{ id: 71, type: "routine", name: "Wind down" }, { id: 72, type: "routine", name: "Wake up Daphne" }] });
    }
    return json({ status: "success", payload: [] });
  }
  if (url.pathname === "/service/app/routine/v3/fetch") {
    const mac = url.searchParams.get("macAddress");
    if (mac && mac === failingRoutineMac) return json({}, 500);
    if (mac === "AA:BB:CC:DD:EE:04") return json({ status: "success", payload: [] }); // the original Restore keeps none here
    if (mac === "AA:BB:CC:DD:EE:06" || mac === "AA:BB:CC:DD:EE:07") return json({ status: "success", payload: [], sync: null });
    if (mac === "AA:BB:CC:DD:EE:05") {
      return url.searchParams.get("types") === "alarm"
        ? json({ status: "success", payload: [{ id: 51, type: "alarm", name: "Work", enabled: true, startTime: "2026-05-08T06:00:00", endTime: "2026-05-08T06:30:00", daysOfWeek: 62 }] })
        : json({ status: "success", payload: [{ id: 52, type: "flex", name: "Reading", enabled: true, startTime: null, endTime: null, daysOfWeek: null }] });
    }
    if (mac === "AA:BB:CC:DD:EE:02") {
      // Captured from a real Rest 2nd gen: a wake routine, the same bedtime listed twice, an unscheduled sleep, and favourites.
      return json({ status: "success", payload: [
        { id: 21, type: "wake", name: "Green", enabled: true, startTime: "2026-01-07 06:45:00", endTime: null, daysOfWeek: 60 },
        { id: 22, type: "sleep", name: "Sleep", enabled: true, startTime: "2022-12-12 19:00:00", endTime: null, daysOfWeek: 127 },
        { id: 23, type: "sleep", name: "Sleep", enabled: true, startTime: "2022-12-12 19:00:00", endTime: null, daysOfWeek: 127 },
        { id: 24, type: "sleep", name: "Sleep", enabled: true, startTime: null, endTime: null, daysOfWeek: 0 },
        { id: 25, type: "flex", name: "Ocean", enabled: true, startTime: null, endTime: null, daysOfWeek: null },
        { id: 26, type: "flex", name: "Rain", enabled: true, startTime: null, endTime: null, daysOfWeek: null },
      ] });
    }
    if (mac === "AA:BB:CC:DD:EE:03") {
      return json({ status: "success", payload: [
        { id: 31, type: "flex", name: "Stars", enabled: true, startTime: null, endTime: null, daysOfWeek: null },
        { id: 32, type: "flex", name: "Waves", enabled: true, startTime: null, endTime: null, daysOfWeek: null },
      ] });
    }
    return json({ status: "success", payload: [{ id: 1, name: "School", type: "alarm", enabled: true, endTime: "2026-05-08T06:45:00", daysOfWeek: 62 }] });
  }
  return json({}, 404);
}) as typeof fetch;

const first = await getHatchSnapshot(account);
assert.ok(first);
assert.equal(first.stale, false);
assert.equal(first.devices.length, 3, "every device the account owns is returned, including a model this code doesn't know by name");
assert.equal(first.devices[0].alarms[0].wakeTime, "06:45");
assert.equal(first.devices[0].modelName, null, "a product code we know names the model (the page has its name), not Hatch's marketingName");

const rest = first.devices[1];
assert.equal(rest.alarmsSupported, true, "a Rest's schedules are readable");
assert.deepEqual(rest.alarms.map(alarm => [alarm.kind, alarm.name, alarm.wakeTime, alarm.days]), [
  ["wake", "Green", "06:45", "Tue, Wed, Thu, Fri"],
  ["bedtime", "Sleep", "19:00", "Every day"],
], "a Rest shows its wake-up and one bedtime; the duplicate, the unscheduled sleep and the favourites are left out");

assert.equal(first.devices[2].product, "restoreFuture");
assert.equal(first.devices[2].modelName, "Restore Next", "Hatch's own name is used for a product this code doesn't know");
assert.equal(first.devices[2].alarms.length, 0, "a device with no schedules is still listed");

const login = calls.find(call => call.path === "/public/v1/login");
assert.ok(login);
assert.equal(login.method, "POST");
assert.deepEqual(login.body, { email: "parent@example.com", password: "not-a-real-password" });
assert.ok(calls.filter(call => call.path !== "/public/v1/login").every(call => call.auth === "token-1"), "the token is sent on every data call");
const deviceCall = calls.find(call => call.path === "/service/app/iotDevice/v2/fetch");
assert.ok(deviceCall?.search.includes("iotProducts=restoreV5") && deviceCall.search.includes("iotProducts=restBaby"), "the default product list is sent as repeated parameters");
assert.ok(deviceCall?.search.includes("iotProducts=restoreFuture"), "products the account owns are requested too, even if unknown to this code");
const alarmCalls = calls.filter(call => call.path === "/service/app/routine/v3/fetch");
assert.equal(alarmCalls.length, 3, "schedules are read for every device");
assert.ok(alarmCalls[0].search.includes("macAddress=AA%3ABB%3ACC%3ADD%3AEE%3A01"));
assert.ok(alarmCalls.every(call => !call.search.includes("types=")), "everything Hatch holds for the device is requested; wake-ups and bedtimes are picked out afterwards");

// A second call within five minutes is served from the cache: no extra requests.
const callsBefore = calls.length;
const second = await getHatchSnapshot(account);
assert.equal(calls.length, callsBefore, "cached snapshot makes no network calls");
assert.equal(second, first);

// ── account handling ──────────────────────────────────────────────────────────
const logins = () => calls.filter(call => call.path === "/public/v1/login");

// A different household gets its own session and cache.
const otherAccount: HatchAccount = { key: "household:2", email: "other@example.com", password: "another-password" };
const loginsBeforeOther = logins().length;
const other = await getHatchSnapshot(otherAccount);
assert.ok(other);
assert.equal(logins().length, loginsBeforeOther + 1, "a second household signs in separately");
assert.deepEqual(logins().at(-1)?.body, { email: "other@example.com", password: "another-password" });

// Reconnecting the same household with new credentials never reuses the old session.
const changed: HatchAccount = { key: "household:1", email: "new@example.com", password: "new-password" };
const loginsBeforeChange = logins().length;
await getHatchSnapshot(changed);
assert.equal(logins().length, loginsBeforeChange + 1, "new credentials trigger a fresh sign-in");
assert.deepEqual(logins().at(-1)?.body, { email: "new@example.com", password: "new-password" });

// Disconnecting clears the cache, so the next request starts from scratch.
forgetHatchAccount("household:2");
const loginsBeforeForget = logins().length;
await getHatchSnapshot(otherAccount);
assert.equal(logins().length, loginsBeforeForget + 1, "a forgotten account signs in again");

// An expired session is refreshed once, transparently.
const flaky: HatchAccount = { key: "household:3", email: "flaky@example.com", password: "flaky-password" };
await getHatchSnapshot(flaky);
const loginsBeforeExpiry = logins().length;
forgetHatchAccount("household:3");
await getHatchSnapshot(flaky); // fresh state, fresh login
rejectNextAuthedCall = true;
forgetHatchAccount("household:3");
const recovered = await getHatchSnapshot(flaky);
assert.ok(recovered, "a 401 mid-request is recovered by signing in again");
assert.ok(logins().length >= loginsBeforeExpiry + 3);

// verifyHatchLogin: yes, no, and unreachable are told apart, and nothing is cached.
const loginsBeforeVerify = logins().length;
await verifyHatchLogin("parent@example.com", "right-password");
assert.equal(logins().length, loginsBeforeVerify + 1);
loginStatus = 401;
await assert.rejects(() => verifyHatchLogin("parent@example.com", "wrong"), HatchAuthError, "a refused login is an auth error");
loginStatus = 500;
await assert.rejects(
  () => verifyHatchLogin("parent@example.com", "anything"),
  (error: unknown) => error instanceof Error && !(error instanceof HatchAuthError),
  "an outage is not mistaken for a wrong password",
);
loginStatus = 200;

// A wrong password is not retried in a loop: after a failed sign-in the client waits.
const wrong: HatchAccount = { key: "household:4", email: "wrong@example.com", password: "wrong" };
loginStatus = 401;
const loginsBeforeWrong = logins().length;
assert.equal(await getHatchSnapshot(wrong), null, "bad credentials yield no data");
assert.equal(await getHatchSnapshot(wrong), null);
assert.equal(logins().length, loginsBeforeWrong + 1, "only one sign-in attempt, then it backs off");
loginStatus = 200;

// Hatch's own error styles. A refusal inside a normal-looking reply is a refused login...
loginMode = "error-payload";
await assert.rejects(() => verifyHatchLogin("parent@example.com", "wrong"), HatchAuthError, "an error payload at sign-in is a refused login");
loginMode = "ok";
// ...including the exact shape real Hatch uses (HTTP 200 with status "failure" and errorCode "1001").
loginMode = "real-failure";
await assert.rejects(() => verifyHatchLogin("parent@example.com", "wrong"), HatchAuthError, "Hatch's real bad-login reply is a refused login");
loginMode = "ok";
// ...a 400-style rejection at sign-in is too...
loginStatus = 400;
await assert.rejects(() => verifyHatchLogin("parent@example.com", "wrong"), HatchAuthError, "a 4xx at sign-in is a refused login");
// ...but a rate limit or an outage never is, so the household isn't told its password is wrong.
loginStatus = 429;
await assert.rejects(
  () => verifyHatchLogin("parent@example.com", "anything"),
  HatchRateError,
  "rate limiting is reported as rate limiting, not as a wrong password or an outage",
);
loginStatus = 200;

// An expired session reported the Hatch way (errorCode 1001 inside the reply) is also refreshed once.
const payloadExpiry: HatchAccount = { key: "household:5", email: "p@example.com", password: "payload-password" };
await getHatchSnapshot(payloadExpiry);
forgetHatchAccount("household:5");
expiredStyle = "payload";
rejectNextAuthedCall = true;
const recoveredFromPayload = await getHatchSnapshot(payloadExpiry);
assert.ok(recoveredFromPayload, "an expired-session code inside the reply is recovered by signing in again");
expiredStyle = "http";

// Devices with no wake-up schedule are noted in the log once per refresh; ones with a
// schedule aren't, and nothing is logged when no sink is given.
const noted: Array<{ details: Record<string, unknown>; message: string }> = [];
const probeAccount: HatchAccount = { key: "household:6", email: "probe@example.com", password: "probe-password" };
const probed = await getHatchSnapshot(probeAccount, { info: (details, message) => noted.push({ details: details as Record<string, unknown>, message }) });
assert.ok(probed);
const deviceNotes = noted.filter(note => note.message === "Hatch device with no wake-up schedule");
assert.equal(deviceNotes.length, 1, "only the device with no wake-up schedule is noted");
assert.equal(deviceNotes[0].details.product, "restoreFuture");
assert.equal(deviceNotes[0].details.routineCount, 2);
const accountNotes = noted.filter(note => note.message === "Hatch account shape");
assert.equal(accountNotes.length, 1, "the account's structure is noted once per refresh");
assert.ok(JSON.stringify(accountNotes[0]).includes("Cabin"), "location names from the account are visible in the note");
assert.ok(!JSON.stringify(noted).includes("AA:BB"), "device MAC addresses are never logged");
assert.ok(!JSON.stringify(noted).includes("probe-password") && !JSON.stringify(noted).includes("probe@example.com"), "credentials are never logged");

// Diagnostics describe structure without leaking personal data or device identifiers.
const shape = JSON.stringify(shapeOf({
  id: 7, email: "mom@example.com", macAddress: "AA:BB:CC:DD:EE:FF", token: "secret-token", firstName: "Emily",
  locations: [{ id: 3, locationName: "Cabin", homeAddress: "1 Lake Rd", macAddress: "AA:11" }],
  nested: { deep: { deeper: { deepest: { tooDeep: true } } } },
}));
assert.ok(shape.includes("Cabin"), "location names are shown");
assert.ok(!shape.includes("mom@example.com") && !shape.includes("AA:BB") && !shape.includes("secret-token") && !shape.includes("Emily") && !shape.includes("1 Lake Rd"), "personal data and identifiers are never shown");
assert.ok(shape.includes('"email":"string"') && shape.includes('"locations":{"array":1'), "structure and types are still visible");

// ── when reading the lights fails after a good sign-in ────────────────────────
type Note = { level: "info" | "warn"; details: Record<string, unknown>; message: string };
const sink = (notes: Note[]) => ({
  info: (details: object, message: string) => notes.push({ level: "info", details: details as Record<string, unknown>, message }),
  warn: (details: object, message: string) => notes.push({ level: "warn", details: details as Record<string, unknown>, message }),
});
const deviceCalls = (from: number) => calls.slice(from).filter(call => call.path === "/service/app/iotDevice/v2/fetch");
const neverLeaks = (notes: Note[], account: HatchAccount) => {
  const text = JSON.stringify(notes);
  assert.ok(!text.includes(account.email) && !text.includes(account.password), "credentials are never logged");
  assert.ok(!text.includes("AA:BB") && !/token-\d/.test(text), "no MAC addresses or tokens in the log");
  assert.ok(!text.includes("Unknown product") && !text.includes("Something went wrong"), "Hatch's reply bodies and messages are never logged");
};

// The account lists a product the device list won't take: asked again without the extras.
{
  memberProducts = ["riot", "hatchSleepApp"];
  refusedProducts = new Set(["hatchSleepApp"]);
  const acct: HatchAccount = { key: "household:7", email: "extras@example.com", password: "extras-password" };
  const notes: Note[] = [];
  const from = calls.length;
  const snap = await getHatchSnapshot(acct, sink(notes));
  assert.ok(snap, "an unknown product on the account no longer empties the list");
  assert.deepEqual(snap.devices.map(d => d.product), ["restoreV5", "riot"]);
  const asked = deviceCalls(from);
  assert.equal(asked.length, 2, "one try with the extras, one without");
  assert.ok(asked[0].search.includes("iotProducts=hatchSleepApp") && !asked[1].search.includes("hatchSleepApp"));
  const retried = notes.find(note => note.message.startsWith("Hatch refused the account's own products"));
  assert.equal(retried?.details.errorCode, "2001");
  assert.equal(retried?.details.step, "devices");
  assert.equal(notes.filter(note => note.level === "warn").length, 0, "a refresh that recovered isn't a failure");
  assert.equal(hatchReadProblem(acct.key), null);
  neverLeaks(notes, acct);
}

// Even one of our own products refused (as an HTTP 400): each product is asked on its own.
{
  memberProducts = [];
  refusedProducts = new Set(["restore"]);
  refusalStyle = "http";
  const acct: HatchAccount = { key: "household:8", email: "oneby@example.com", password: "oneby-password" };
  const notes: Note[] = [];
  const from = calls.length;
  const snap = await getHatchSnapshot(acct, sink(notes));
  assert.ok(snap, "one refused product doesn't empty the list");
  assert.deepEqual(snap.devices.map(d => d.product).sort(), ["restoreV5", "riot"]);
  assert.equal(deviceCalls(from).length, 1 + IOT_PRODUCTS.length, "the usual list once, then each product");
  assert.deepEqual(notes.find(note => note.message === "Hatch refused some products")?.details.refusedProducts, ["restore"]);
  refusalStyle = "payload";
  refusedProducts = new Set();
  memberProducts = ["riot", "restoreFuture"];
}

// One device whose schedules fail, plus odd entries in the list: the rest still show.
{
  failingRoutineMac = "AA:BB:CC:DD:EE:01";
  oddDeviceInList = true;
  const acct: HatchAccount = { key: "household:9", email: "odd@example.com", password: "odd-password" };
  const notes: Note[] = [];
  const snap = await getHatchSnapshot(acct, sink(notes));
  assert.ok(snap);
  assert.deepEqual(snap.devices.map(d => d.product), ["restoreV5", "riot", "restoreFuture"], "odd entries are skipped, real devices kept");
  assert.equal(snap.devices[0].alarmsSupported, false, "the failing device shows as unreadable");
  assert.equal(snap.devices[1].alarms.length, 2, "the others keep their schedules");
  const failed = notes.find(note => note.message === "Hatch device schedules couldn't be read");
  assert.equal(failed?.details.step, "routines");
  assert.equal(failed?.details.httpStatus, 500);
  neverLeaks(notes, acct);
  failingRoutineMac = null;
  oddDeviceInList = false;
}

// The device list itself is down: one warn line says why, the parent isn't told to sign in again,
// and Hatch isn't asked again straight away.
{
  devicesStatus = 500;
  const acct: HatchAccount = { key: "household:10", email: "down@example.com", password: "down-password" };
  const notes: Note[] = [];
  assert.equal(await getHatchSnapshot(acct, sink(notes)), null);
  const failures = notes.filter(note => note.message === "Hatch refresh failed");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].level, "warn", "failures go to warn when the sink has it");
  assert.deepEqual(failures[0].details, { errorClass: "Error", errorCode: null, httpStatus: 500, step: "devices", causeCode: null, problem: "read", hadCopy: false });
  assert.equal(hatchReadProblem(acct.key), "read", "Hatch accepted the login, so this isn't a sign-in problem");
  const from = calls.length;
  assert.equal(await getHatchSnapshot(acct, sink(notes)), null);
  assert.equal(calls.length, from, "a failed refresh isn't retried at once");
  neverLeaks(notes, acct);
  devicesStatus = 200;
}

// An error inside the reply (HTTP 200, status "failure") is reported with Hatch's code.
{
  devicesErrorPayload = true;
  const acct: HatchAccount = { key: "household:11", email: "payload@example.com", password: "payload-pass" };
  const notes: Note[] = [];
  assert.equal(await getHatchSnapshot(acct, sink(notes)), null);
  const failure = notes.find(note => note.message === "Hatch refresh failed");
  assert.equal(failure?.details.errorClass, "HatchRejectedError");
  assert.equal(failure?.details.errorCode, "5000");
  assert.equal(failure?.details.step, "devices");
  assert.equal(hatchReadProblem(acct.key), "read");
  neverLeaks(notes, acct);
  devicesErrorPayload = false;
}

// Hatch slowing us down is "busy"; a refused password is "sign_in"; a sink with only info still gets the line.
{
  devicesStatus = 429;
  const acct: HatchAccount = { key: "household:12", email: "busy@example.com", password: "busy-password" };
  const notes: Note[] = [];
  assert.equal(await getHatchSnapshot(acct, { info: (details, message) => notes.push({ level: "info", details: details as Record<string, unknown>, message }) }), null);
  assert.equal(notes.find(note => note.message === "Hatch refresh failed")?.details.errorClass, "HatchRateError");
  assert.equal(hatchReadProblem(acct.key), "busy");
  devicesStatus = 200;
}
assert.equal(hatchReadProblem("household:4"), "sign_in", "a refused password is the one case that asks to sign in again");
{
  loginStatus = 401;
  const acct: HatchAccount = { key: "household:13", email: "nope@example.com", password: "nope-password" };
  const notes: Note[] = [];
  assert.equal(await getHatchSnapshot(acct, sink(notes)), null);
  const failure = notes.find(note => note.message === "Hatch refresh failed");
  assert.equal(failure?.details.step, "sign-in");
  assert.equal(failure?.details.errorClass, "HatchAuthError");
  assert.equal(failure?.details.problem, "sign_in");
  neverLeaks(notes, acct);
  loginStatus = 200;
}

// ── alarms by product: the original Restore and the Restore 3 ────────────────
assert.equal(alarmSourceOf("restore"), "restore-alarms");
assert.equal(alarmSourceOf("restoreIot"), "typed-routines");
assert.equal(alarmSourceOf("restoreV4"), "typed-routines");
assert.equal(alarmSourceOf("restoreV5"), "typed-routines");
assert.equal(alarmSourceOf("riot"), "routines");
assert.deepEqual(restoreAlarmsAsRoutines([{ id: 1, active: false }, { active: true }, { id: 2, active: true, enabled: true, time: "2026-01-05 07:00:00", daysOfWeek: 62 }]).map(r => r.id), [2]);
{
  restoresInList = true;
  const acct: HatchAccount = { key: "household:14", email: "restores@example.com", password: "restores-password" };
  const notes: Note[] = [];
  const from = calls.length;
  const snap = await getHatchSnapshot(acct, sink(notes));
  assert.ok(snap);
  const daphne = snap.devices.find(d => d.name === "My Restore");
  assert.ok(daphne);
  assert.equal(daphne.product, "restore");
  assert.equal(daphne.modelName, null, "Hatch calling an original Restore \"Restore 3\" isn't shown; the page names it from the product code");
  assert.equal(daphne.alarmsSupported, true);
  assert.deepEqual(daphne.alarms.map(a => [a.kind, a.wakeTime, a.days, a.enabled]), [
    ["wake", "07:00", "Weekdays", true],
    ["wake", "08:15", "Weekends", false],
  ], "the original Restore's alarms come from alarm/v1; deleted and spent one-offs are left out");
  const v5 = snap.devices.find(d => d.name === "Mom's Restore");
  assert.deepEqual(v5?.alarms.map(a => [a.kind, a.name, a.wakeTime, a.days]), [["wake", "Work", "06:30", "Weekdays"]], "a Restore 3's typed alarm routines are read");
  const asked = calls.slice(from);
  assert.ok(asked.some(c => c.path.endsWith("/alarm/v1/fetch/AA%3ABB%3ACC%3ADD%3AEE%3A04") || c.path.endsWith("/alarm/v1/fetch/AA:BB:CC:DD:EE:04")), "the original Restore's own alarm API is used");
  assert.ok(!asked.some(c => c.path === "/service/app/routine/v3/fetch" && c.search.includes("EE%3A04")), "and not the routine endpoints, which never hold its alarms");
  assert.ok(asked.some(c => c.search.includes("EE%3A05") && c.search.includes("types=alarm")), "a Restore 3 is asked for its alarm routines");
  assert.ok(!asked.some(c => c.search.includes("EE%3A02") && c.search.includes("types=")), "a Rest keeps the one untyped read");
  assert.ok(!asked.some(c => c.search.includes("EE%3A01") && c.search.includes("types=")), "a Restore whose untyped read already has its alarm isn't asked twice");
  assert.equal(notes.filter(n => n.message === "Hatch device with no wake-up schedule").length, 1, "only the device with none is noted");
  neverLeaks(notes, acct);
}

// The alarm API answering only on prod-sleep.hatchbaby.com (as Hatch's app uses) still works...
{
  restoreAlarmHost = "prod-sleep";
  const acct: HatchAccount = { key: "household:15", email: "sleephost@example.com", password: "sleephost-password" };
  const snap = await getHatchSnapshot(acct);
  assert.equal(snap?.devices.find(d => d.product === "restore")?.alarms.length, 2, "the second alarm host is tried");
}
// ...and neither answering only leaves that Restore unreadable, with a count-only note.
{
  restoreAlarmHost = "none";
  const acct: HatchAccount = { key: "household:16", email: "nohost@example.com", password: "nohost-password" };
  const notes: Note[] = [];
  const snap = await getHatchSnapshot(acct, sink(notes));
  assert.ok(snap);
  assert.equal(snap.devices.find(d => d.product === "restore")?.alarmsSupported, false);
  assert.equal(snap.devices.filter(d => d.alarmsSupported).length, snap.devices.length - 1, "the others are unaffected");
  const failed = notes.find(n => n.message === "Hatch device schedules couldn't be read");
  assert.equal(failed?.details.step, "alarms");
  assert.equal(failed?.details.httpStatus, 404);
  neverLeaks(notes, acct);
}
// A device with no schedule is noted with counts and codes only.
{
  restoreAlarmHost = "data";
  const acct: HatchAccount = { key: "household:17", email: "counts@example.com", password: "counts-password" };
  const notes: Note[] = [];
  await getHatchSnapshot(acct, sink(notes));
  const note = notes.find(n => n.message === "Hatch device with no wake-up schedule");
  const { elsewhere: lookedElsewhere, ...counted } = note?.details ?? {};
  assert.ok(lookedElsewhere, "an unknown Restore model with nothing found is looked up elsewhere too");
  assert.deepEqual(counted, {
    product: "restoreFuture", marketingName: "Restore Next", alarmSource: "routines",
    replyKeys: ["status", "payload"], payloadKeys: "array",
    routineCount: 2, types: { flex: 2 }, typedAlarmCount: null, typedTypes: null, alarmCount: 0,
  }, "counts, codes and field names only");
  assert.ok(!JSON.stringify(notes).includes("Stars") && !JSON.stringify(notes).includes("Reading"), "routine names are never logged");
  restoresInList = false;
}

// ── the hourly "no wake-up schedule" note, on every refresh path ──────────────
{
  emptyRestoresInList = true;
  memberProducts = ["riot", "restoreV6"];
  const acct: HatchAccount = { key: "household:18", email: "daphne@example.com", password: "daphne-password" };
  const infos: Note[] = [];
  const warns: Note[] = [];
  // The wall screen's and voice's sink: drops ordinary info lines, but still gets this note.
  const wallSink = hatchFailuresOnly({
    info: (details, message) => infos.push({ level: "info", details: details as Record<string, unknown>, message }),
    warn: (details, message) => warns.push({ level: "warn", details: details as Record<string, unknown>, message }),
  });
  const from = calls.length;
  const snap = await getHatchSnapshot(acct, wallSink);
  assert.ok(snap);
  assert.deepEqual(infos.map(n => n.message).filter(m => m !== "Hatch device with no wake-up schedule"), [], "other info lines stay off that path");
  const notes = infos.filter(n => n.message === "Hatch device with no wake-up schedule");
  assert.equal(notes.length, 2, "the two Restores with nothing found are noted through the failures-only sink");

  const v5 = notes.find(n => n.details.product === "restoreV5")?.details;
  assert.ok(v5);
  assert.equal(v5.alarmSource, "typed-routines");
  assert.equal(v5.typedAlarmCount, 0);
  assert.deepEqual(v5.replyKeys, ["status", "payload", "sync"], "the reply's top-level field names");
  assert.deepEqual(v5.elsewhere, {
    routineV2Routine: { ok: true, keys: ["status", "payload"], payloadKeys: "array", count: 2, types: { routine: 2 } },
    alarmV1: { ok: true, keys: ["status", "payload"], payloadKeys: "array", count: 2, active: 1, enabled: 1 },
  }, "routine/v2 and alarm/v1 are each looked at once, counts only (routine/v3 types=alarm was already asked)");

  const unknown = notes.find(n => n.details.product === "restoreV6")?.details;
  assert.ok(unknown);
  assert.equal(unknown.alarmSource, "routines");
  const elsewhere = unknown.elsewhere as Record<string, Record<string, unknown>>;
  assert.equal(elsewhere.routineV3Alarm.ok, true, "a Restore model this code doesn't know is asked for typed alarms too");
  assert.equal(elsewhere.routineV3Alarm.count, 0);
  assert.equal(elsewhere.alarmV1.ok, false);
  assert.equal(elsewhere.alarmV1.errorCode, "404", "a refusal is reported by code");
  assert.equal(elsewhere.alarmV1.errorClass, "HatchRejectedError");

  const text = JSON.stringify(infos);
  assert.ok(!text.includes("AA:BB") && !text.includes("Wind down") && !text.includes("Wake up Daphne") && !text.includes("Daphne's") && !text.includes("06:50"), "no MACs, names or times");
  assert.ok(!text.includes(acct.email) && !text.includes(acct.password) && !text.includes("No alarms for"), "no credentials or reply messages");
  assert.equal(snap.devices.find(d => d.name === "Daphne's Restore")?.alarms.length, 0, "what the look-ups find isn't shown yet");
  assert.equal(warns.length, 0);
  const looked = calls.slice(from).filter(c => c.path === "/service/app/routine/v2/fetch" || c.path.startsWith("/service/app/alarm/v1/fetch/"));
  assert.equal(looked.length, 4, "two extra reads per Restore, once");

  // Within the hour: a fresh refresh (any path) neither notes them again nor looks again.
  forgetHatchAccount(acct.key);
  const before = calls.length;
  const again: Note[] = [];
  await getHatchSnapshot(acct, sink(again));
  assert.equal(again.filter(n => n.message === "Hatch device with no wake-up schedule").length, 0, "at most once an hour per device");
  assert.equal(calls.slice(before).filter(c => c.path === "/service/app/routine/v2/fetch" || c.path.startsWith("/service/app/alarm/v1/fetch/")).length, 0, "and the extra reads don't repeat");
  emptyRestoresInList = false;
  memberProducts = ["riot", "restoreFuture"];
}

// ── changing alarms (Kids → Alarms), against a pretend Hatch ──────────────────
// Payloads follow dahlb/hatch_rest_api's scheduled_routine.py and its tests.
{
  const H = "2026-05-08";
  // The payload builders on their own (the library's own cases).
  const base = { id: 1, name: "Wake", active: true, enabled: true, type: "alarm", displayOrder: 1 };
  const sameDay = alarmWakeTimePayload({ ...base, startTime: `${H}T07:00:00`, endTime: `${H}T07:30:00`, daysOfWeek: 62 }, "08:15", 0);
  assert.deepEqual(sameDay, { id: 1, name: "Wake", active: true, enabled: true, displayOrder: 1, startTime: `${H}T07:45:00`, endTime: `${H}T08:15:00` }, "a repeating alarm keeps its date and its 30-minute sunrise");
  const nowLocal = Date.UTC(2026, 4, 8, 8, 0); // 8:00 on the device
  const oneOff = alarmWakeTimePayload({ ...base, startTime: `${H}T07:00:00`, endTime: `${H}T07:30:00`, daysOfWeek: 0 }, "06:45", nowLocal);
  assert.equal(oneOff.startTime, "2026-05-09T06:15:00", "a one-time alarm moves to the next 6:45");
  assert.equal(oneOff.endTime, "2026-05-09T06:45:00");
  const sunriseOnly = alarmWakeTimePayload({ ...base, startTime: `${H}T10:45:00`, endTime: null, daysOfWeek: 62, steps: [{ name: "Sunrise", color: { duration: 900 } }] }, "10:45", 0);
  assert.equal(sunriseOnly.startTime, `${H}T10:30:00`, "with no end time, the sunrise's length comes from its steps");
  assert.equal(sunriseOnly.endTime, null);
  assert.equal(alarmWakeTimePayload({ ...base, startTime: "2026-01-07 06:15", endTime: "2026-01-07 06:45", daysOfWeek: 2 }, "07:00", 0).endTime, "2026-01-07 07:00", "kept in the original's own format");
  assert.throws(() => alarmWakeTimePayload({ ...base, startTime: null, endTime: `${H}T07:30:00`, daysOfWeek: 2 }, "07:00", 0), HatchAlarmShapeError);
  const enable = alarmEnabledPayload({ ...base, enabled: false, startTime: "2026-05-07T07:00:00", endTime: "2026-05-07T07:30:00", daysOfWeek: 0 }, true, nowLocal);
  assert.deepEqual([enable.enabled, enable.startTime, enable.endTime], [true, "2026-05-09T07:00:00", "2026-05-09T07:30:00"], "switching a one-time alarm on moves it to its next time");
  const disable = alarmEnabledPayload({ ...base, startTime: `${H}T07:00:00`, endTime: `${H}T07:30:00`, daysOfWeek: 62 }, false, nowLocal);
  assert.deepEqual(Object.keys(disable).sort(), ["active", "displayOrder", "enabled", "endTime", "id", "name", "startTime"], "only the fields the library sends");
  assert.equal(disable.enabled, false);
  assert.deepEqual(alarmDaysPayload({ ...base, startTime: `${H}T07:00:00`, endTime: `${H}T07:30:00`, daysOfWeek: 62 }, 2 | 8).daysOfWeek, 10);
  assert.throws(() => alarmDaysPayload(base, 0), HatchAlarmShapeError, "at least one day");
  assert.throws(() => alarmDaysPayload(base, 128), HatchAlarmShapeError);
  assert.ok(localNowIn("America/Chicago") !== null);
  assert.equal(localNowIn("Not/AZone"), null);

  // A pretend Hatch that holds alarms and applies edits.
  type Alarm = Record<string, unknown>;
  const store: Record<string, Alarm[]> = {
    "AA:BB:CC:DD:EE:51": [
      { id: 501, type: "alarm", name: "School", active: true, enabled: true, displayOrder: 1, startTime: `${H}T06:15:00`, endTime: `${H}T06:45:00`, daysOfWeek: 62, macAddress: "AA:BB:CC:DD:EE:51" },
      { id: 502, type: "alarm", name: "Trip", active: true, enabled: false, displayOrder: 2, startTime: "2026-05-07T07:00:00", endTime: "2026-05-07T07:30:00", daysOfWeek: 0 },
      { id: 503, type: "alarm", name: "Late", active: true, enabled: true, displayOrder: 3, startTime: `${H}T10:45:00`, endTime: null, daysOfWeek: 65, steps: [{ name: "Sunrise", color: { duration: 900 } }] },
      { id: 504, type: "alarm", name: "Odd", active: true, enabled: true, displayOrder: 4, startTime: "07:00", endTime: null, daysOfWeek: 62 },
    ],
  };
  let writeMode: "ok" | "refuse" | "down" | "slow-down" | "expired" | "odd" | "ignore" | "no-confirm" | "confirm-fails" = "ok";
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  const reads: string[] = [];
  const editFetch = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.ok(url.origin === "https://data.hatchbaby.com", "only ever talks to Hatch's own API");
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    if (url.pathname === "/public/v1/login") return json({ status: "success", token: "edit-token" });
    if ((init?.method ?? "GET") === "POST") {
      writes.push({ path: url.pathname, body: body! });
      if (url.pathname === "/service/app/routine/v2/editMultiple") {
        if (writeMode === "refuse") return json({ status: "failure", errorCode: "3003", message: "Invalid routine for AA:BB:CC:DD:EE:51" });
        if (writeMode === "down") return json({}, 503);
        if (writeMode === "slow-down") return json({}, 429);
        if (writeMode === "expired") return json({ status: "error", errorCode: "1001" });
        if (writeMode === "odd") return json({ status: "success", payload: "saved" });
        const mrd = (body!.mrds as Alarm[])[0];
        assert.equal(body!.type, "alarm");
        if (writeMode !== "ignore") {
          const list = store["AA:BB:CC:DD:EE:51"];
          const index = list.findIndex(alarm => alarm.id === mrd.id);
          list[index] = { ...list[index], ...mrd };
        }
        return writeMode === "no-confirm"
          ? json({ status: "success", payload: { item: [mrd] } })
          : json({ status: "success", payload: { confirmDataVersion: true, dataVersion: "v-1", item: [mrd] } });
      }
      if (url.pathname === "/service/app/v2/dataVersion") {
        if (writeMode === "confirm-fails") return json({}, 500);
        return json({ status: "success", payload: store["AA:BB:CC:DD:EE:51"] });
      }
      return json({}, 404);
    }
    reads.push(url.pathname);
    if (url.pathname === "/service/app/v2/member") return json({ status: "success", payload: { products: ["restoreV5", "riot", "restore"] } });
    if (url.pathname === "/service/app/iotDevice/v2/fetch") {
      return json({ status: "success", payload: [
        { macAddress: "AA:BB:CC:DD:EE:51", name: "Holden's Restore", product: "restoreV5" },
        { macAddress: "AA:BB:CC:DD:EE:52", name: "Brody's Rest", product: "riot" },
        { macAddress: "AA:BB:CC:DD:EE:53", name: "My Restore", product: "restore" },
      ].filter(device => url.searchParams.getAll("iotProducts").includes(device.product)) });
    }
    if (url.pathname === "/service/app/routine/v3/fetch") {
      const mac = url.searchParams.get("macAddress") ?? "";
      if (mac === "AA:BB:CC:DD:EE:52") return json({ status: "success", payload: [{ id: 21, type: "wake", name: "Green", enabled: true, startTime: "2026-01-07 06:45:00", endTime: null, daysOfWeek: 62 }] });
      return json({ status: "success", payload: store[mac] ?? [] });
    }
    if (decodeURIComponent(url.pathname) === "/service/app/alarm/v1/fetch/AA:BB:CC:DD:EE:53") {
      return json({ status: "success", payload: [{ id: 901, active: true, enabled: true, daysOfWeek: 62, time: "2026-01-05 06:20:00" }] });
    }
    return json({}, 404);
  }) as typeof fetch;
  const savedFetch = globalThis.fetch;
  globalThis.fetch = editFetch;

  const acct: HatchAccount = { key: "household:31", email: "edit@example.com", password: "edit-password" };
  const snap = await getHatchSnapshot(acct);
  assert.ok(snap);
  const [restore3, rest, original] = snap.devices;
  assert.equal(restore3.id, hatchDeviceKey("AA:BB:CC:DD:EE:51"), "the id is the light's HMAC key");
  assert.ok(!JSON.stringify(snap).includes("AA:BB") && !JSON.stringify(snap).includes(Buffer.from("AA:BB:CC:DD:EE:51").toString("base64url")), "no MAC in anything a browser gets, not even encoded");
  assert.deepEqual(restore3.alarms.map(alarm => [alarm.id, alarm.wakeTime, alarm.editable]), [["501", "06:45", true], ["502", "07:30", true], ["503", "11:00", true], ["504", null, false]],
    "a Restore 3's alarms can be changed when their times are a shape the library covers; with no end time the wake-up is the end of the sunrise");
  assert.deepEqual(rest.alarms.map(alarm => alarm.editable), [false], "a Rest's routines can't be changed (no documented write)");
  assert.equal(original.product, "restore");
  assert.deepEqual(original.alarms.map(alarm => [alarm.wakeTime, alarm.editable]), [["06:20", false]], "an original Restore with alarms is listed, read-only (its writes need a device sync over MQTT)");

  const seen501 = { enabled: true, wakeTime: "06:45", daysMask: 62 };
  const expectEdit = async (problem: string, run: () => Promise<unknown>, message: string) => {
    await assert.rejects(run, (error: unknown) => error instanceof HatchEditError && error.problem === problem, message);
  };

  // A new time: one editMultiple with the library's fields, then the data-version confirm.
  writes.length = 0;
  const changed = await editHatchAlarm(acct, restore3.id, "501", seen501, { wakeTime: "06:30" }, null);
  assert.equal(changed.alarm.wakeTime, "06:30");
  assert.equal(changed.sent, 1);
  assert.deepEqual(writes.map(w => w.path), ["/service/app/routine/v2/editMultiple", "/service/app/v2/dataVersion"]);
  assert.deepEqual(writes[0].body, { mrds: [{ id: 501, name: "School", active: true, enabled: true, displayOrder: 1, startTime: `${H}T06:00:00`, endTime: `${H}T06:30:00` }], type: "alarm" });
  assert.deepEqual(writes[1].body, { dataVersion: "v-1", macAddress: "AA:BB:CC:DD:EE:51", success: true, returnAllRoutines: true });
  // The cached alarms were dropped: the next read asks Hatch.
  reads.length = 0;
  const fresh = await getHatchSnapshot(acct);
  assert.ok(reads.includes("/service/app/iotDevice/v2/fetch"), "the cache is cleared after a change");
  assert.equal(fresh?.devices[0].alarms[0].wakeTime, "06:30");

  // Days and on/off together: two edits, days first, each with only its own fields.
  writes.length = 0;
  const both = await editHatchAlarm(acct, restore3.id, "501", { ...seen501, wakeTime: "06:30" }, { daysMask: 2 | 8, enabled: false }, null);
  assert.equal(both.sent, 2);
  const mrds = writes.filter(w => w.path.endsWith("editMultiple")).map(w => (w.body.mrds as Alarm[])[0]);
  assert.equal(mrds[0].daysOfWeek, 10);
  assert.equal(mrds[1].enabled, false);
  assert.ok(!("daysOfWeek" in mrds[1]), "the on/off edit sends only what the library's does");
  assert.deepEqual([both.alarm.enabled, both.alarm.daysMask], [false, 10]);

  // Nothing sent: changed meanwhile, not changeable, a one-time alarm without a time zone, nothing to change.
  writes.length = 0;
  await expectEdit("changed", () => editHatchAlarm(acct, restore3.id, "501", seen501, { wakeTime: "07:00" }, null), "refused if it isn't what the page showed");
  await expectEdit("changed", () => editHatchAlarm(acct, restore3.id, "999", seen501, { wakeTime: "07:00" }, null), "an alarm that's gone");
  await expectEdit("not_editable", () => editHatchAlarm(acct, rest.id, "21", { enabled: true, wakeTime: "06:45", daysMask: 62 }, { enabled: false }, null), "a Rest");
  await expectEdit("not_editable", () => editHatchAlarm(acct, original.id, "901", { enabled: true, wakeTime: "06:20", daysMask: 62 }, { enabled: false }, null), "an original Restore");
  await expectEdit("not_editable", () => editHatchAlarm(acct, restore3.id, "504", { enabled: true, wakeTime: null, daysMask: 62 }, { enabled: false }, null), "an alarm in a shape the library doesn't cover");
  await expectEdit("not_found", () => editHatchAlarm(acct, "x".repeat(22), "501", seen501, { enabled: false }, null), "an unknown light");
  await expectEdit("needs_time_zone", () => editHatchAlarm(acct, restore3.id, "502", { enabled: false, wakeTime: "07:30", daysMask: 0 }, { enabled: true }, null), "a one-time alarm needs the household's clock");
  assert.equal(writes.length, 0, "none of those sent anything to Hatch");
  const same = await editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:30", daysMask: 10 }, { enabled: false }, null);
  assert.equal(same.sent, 0, "asking for what it already is sends nothing");

  // A one-time alarm switched on, on the household's clock: moved to its next time.
  writes.length = 0;
  const trip = await editHatchAlarm(acct, restore3.id, "502", { enabled: false, wakeTime: "07:30", daysMask: 0 }, { enabled: true }, nowLocal);
  assert.equal(trip.alarm.enabled, true);
  assert.deepEqual([(writes[0].body.mrds as Alarm[])[0].startTime, (writes[0].body.mrds as Alarm[])[0].endTime], ["2026-05-09T07:00:00", "2026-05-09T07:30:00"]);

  // When Hatch says no, or doesn't answer: one try, never a second, and a clear problem.
  const seenNow = { enabled: false, wakeTime: "06:30", daysMask: 10 };
  const once = async (mode: typeof writeMode, problem: string, what: string) => {
    writeMode = mode;
    writes.length = 0;
    await expectEdit(problem, () => editHatchAlarm(acct, restore3.id, "501", seenNow, { wakeTime: "06:00" }, null), what);
    assert.equal(writes.filter(w => w.path.endsWith("editMultiple")).length, 1, `${what}: sent once, never retried`);
    writeMode = "ok";
  };
  await once("refuse", "refused", "Hatch refusing the change");
  await once("down", "no_answer", "Hatch failing mid-change (it may or may not have gone through)");
  await once("slow-down", "busy", "Hatch asking us to slow down");
  await once("expired", "expired", "an expired session isn't re-sent");
  await once("odd", "odd_reply", "a reply HomeHub doesn't recognise");
  await once("ignore", "odd_reply", "Hatch says yes but the alarm didn't change");
  // The data-version confirm failing: like the library, the alarm is read again, and that decides.
  writeMode = "confirm-fails";
  writes.length = 0;
  const confirmFailed = await editHatchAlarm(acct, restore3.id, "501", seenNow, { wakeTime: "06:00" }, null);
  assert.equal(confirmFailed.alarm.wakeTime, "06:00", "the re-read shows it took");
  assert.equal(writes.filter(w => w.path.endsWith("editMultiple")).length, 1);
  writeMode = "ok";
  // …and when the re-read doesn't show it, the parent is told to check rather than told it worked.
  writeMode = "confirm-fails";
  writes.length = 0;
  await expectEdit("unconfirmed", () => editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:00", daysMask: 10 }, { wakeTime: "06:05", enabled: true }, null), "unconfirmed and not all of it there");
  assert.equal(writes.filter(w => w.path.endsWith("editMultiple")).length, 1, "nothing after an unconfirmed edit is sent");
  writeMode = "no-confirm";
  writes.length = 0;
  const noConfirm = await editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:05", daysMask: 10 }, { wakeTime: "06:15" }, null);
  assert.equal(noConfirm.alarm.wakeTime, "06:15");
  assert.deepEqual(writes.map(w => w.path), ["/service/app/routine/v2/editMultiple"], "no data-version call when Hatch doesn't ask for one");
  writeMode = "ok";

  // A refusal's log details carry codes only.
  writeMode = "refuse";
  const failure = await editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:15", daysMask: 10 }, { wakeTime: "06:00" }, null).catch(error => error as HatchEditError);
  writeMode = "ok";
  assert.ok(failure instanceof HatchEditError);
  assert.deepEqual(failure.details, { errorClass: "HatchRejectedError", errorCode: "3003", httpStatus: 200, step: "routines", causeCode: null });
  assert.ok(!JSON.stringify(failure.details).includes("AA:BB") && !failure.message.includes("AA:BB"), "never the MAC");

  // One change at a time per login: a second one while the first is on its way sends nothing.
  writes.length = 0;
  const first = editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:15", daysMask: 10 }, { wakeTime: "06:20" }, null);
  await expectEdit("in_progress", () => editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:15", daysMask: 10 }, { wakeTime: "06:25" }, null), "refused while another change is going");
  assert.equal((await first).alarm.wakeTime, "06:20");
  assert.equal(writes.filter(w => w.path.endsWith("editMultiple")).length, 1, "only the first change was sent");
  const afterLock = await editHatchAlarm(acct, restore3.id, "501", { enabled: false, wakeTime: "06:20", daysMask: 10 }, { wakeTime: "06:15" }, null);
  assert.equal(afterLock.alarm.wakeTime, "06:15", "the lock is let go afterwards");

  // Rate limits: 20 a household and 100 server-wide per 10 minutes, counted before sending.
  resetHatchEditLimits();
  const t0 = Date.now();
  for (let i = 0; i < HATCH_EDIT_LIMITS.household; i++) assert.equal(allowHatchEdit(1, t0).ok, true);
  assert.deepEqual(allowHatchEdit(1, t0), { ok: false, reason: "household" });
  assert.equal(allowHatchEdit(1, t0 + HATCH_EDIT_LIMITS.windowMs + 1).ok, true, "the window moves on");
  resetHatchEditLimits();
  for (let i = 0; i < 6; i++) assert.equal(allowHatchEdit(2, t0, 3).ok, true);
  assert.deepEqual(allowHatchEdit(2, t0, 3), { ok: false, reason: "household" }, "each field changed counts as a write");
  assert.equal(allowHatchEdit(2, t0, 2).ok, true, "up to exactly 20");
  resetHatchEditLimits();
  for (let h = 0; h < 5; h++) for (let i = 0; i < 20; i++) allowHatchEdit(100 + h, t0);
  assert.deepEqual(allowHatchEdit(200, t0), { ok: false, reason: "server" });
  resetHatchEditLimits();

  globalThis.fetch = savedFetch;
}

console.log("hatch-client: all checks passed");

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { HOUSE_LIMITS, checkSetpointChange, limitsFor, parseSetpointRequest, toTenthsF } from "../src/lib/thermostatLimits";
import { changeThermostat, forgetThermostatCache, getThermostats, type ThermostatChangeError } from "../src/lib/thermostats";
import { ECOBEE_CHANGE_SCOPE, ECOBEE_SCOPE, ecobeeCanWrite, extraEcobeeScopes, forgetEcobeeSession, type EcobeeTokenStore } from "../src/lib/ecobeeClient";
import { forgetHoneywellSession, type HoneywellTokenStore } from "../src/lib/honeywellClient";

const isProblem = (problem: string) => (error: unknown) => (error as ThermostatChangeError)?.problem === problem;

// ── never by voice; from the wall screen only through its one PIN route ──────
// The wall screen may change a setpoint with the exit PIN (owner's yes,
// 2026-12-15), through exactly one route and one module. No other kiosk file
// and no voice file may reach a thermostat change, and nothing voice can
// reach imports the wall's module (so no phrase or AI tool can change one).
const src = path.resolve("src");
const WALL_CHANGE_FILES = new Set(["routes/kioskThermostatChange.ts", "lib/kioskThermostatChange.ts"]);
const CHANGE_WORDS = /changeThermostat|setHoneywellSetpoints|setEcobeeSetpoints|thermostats\/change|lib\/thermostats|kioskThermostatChange|changeThermostatAtWall/;
for (const dir of ["routes", "lib"]) {
  for (const file of readdirSync(path.join(src, dir))) {
    if (!/^(kiosk|voice)/i.test(file) || WALL_CHANGE_FILES.has(`${dir}/${file}`)) continue;
    const text = readFileSync(path.join(src, dir, file), "utf8");
    assert.ok(!CHANGE_WORDS.test(text), `${dir}/${file} must not change a thermostat`);
  }
}
// Nothing else in src imports the wall's change module, except its route.
for (const dir of ["routes", "lib", "middlewares"]) {
  let files: string[] = [];
  try { files = readdirSync(path.join(src, dir)); } catch { continue; }
  for (const file of files) {
    if (WALL_CHANGE_FILES.has(`${dir}/${file}`) || !file.endsWith(".ts")) continue;
    const text = readFileSync(path.join(src, dir, file), "utf8");
    assert.ok(!/from "[^"]*kioskThermostatChange"|import\([^)]*kioskThermostatChange/.test(text) || (dir === "routes" && file === "index.ts"), `${dir}/${file} must not reach the wall's thermostat change`);
  }
}
const wallRoute = readFileSync(path.join(src, "routes/kioskThermostatChange.ts"), "utf8");
assert.deepEqual([...wallRoute.matchAll(/router\.(get|post|put|patch|delete|use|all)\(\s*"([^"]*)"\s*,\s*(\w+)/g)].map(m => `${m[1]} ${m[2]} ${m[3]}`),
  ["post /kiosk/thermostats/change requireKioskPairing"], "exactly one wall route, behind the home screen's pairing");
assert.deepEqual([...wallRoute.matchAll(/^import [^;]*from "([^"]+)";/gm)].map(m => m[1]).sort(),
  ["../lib/householdActivity", "../lib/kioskAccess", "../lib/kioskThermostatChange", "express"], "the route only calls the wall module");
assert.ok(!/req\.body\?*\.pin|log[^;]*body/.test(wallRoute.replace(/^\s*\/\/.*$/gm, "")), "the route never reads or logs the PIN itself");
const wallLib = readFileSync(path.join(src, "lib/kioskThermostatChange.ts"), "utf8");
assert.match(wallLib, /checkExitPin\)\(householdId/, "every wall change checks the exit PIN");
assert.ok(wallLib.indexOf("checkExitPin)(householdId") < wallLib.indexOf("changeThermostat)(householdId"), "the PIN is checked before any change");
assert.match(wallLib, /THERMOSTAT_CHANGE_LIMITS/, "the wall spends the app's own change counters");
assert.ok(!/hvacMode|setMode|"mode":/.test(wallLib), "the wall never changes the mode");
const routes = readFileSync(path.join(src, "routes/honeywell.ts"), "utf8");
assert.match(routes, /router\.post\("\/thermostats\/change"/);
assert.ok(!/hvacMode|"mode"|setMode/.test(readFileSync(path.join(src, "lib/thermostatLimits.ts"), "utf8").replace(/reading\.mode|mode:/g, "")), "HomeHub never changes the mode");

// ── the limits ────────────────────────────────────────────────────────────────
assert.deepEqual(HOUSE_LIMITS.F.heat, [50, 80], "the heat floor keeps an empty cabin from freezing");
const f = limitsFor("F", [40, 90], [50, 99], null);
assert.deepEqual([f.heat, f.cool, f.gap], [[50, 80], [62, 88], 2], "HomeHub's bounds win over a wider device range");
const narrow = limitsFor("F", [55.5, 70], null, 5);
assert.deepEqual([narrow.heat, narrow.gap], [[56, 70], 5], "a narrower device range wins, snapped to whole degrees; ecobee's gap is kept");
const c = limitsFor("C", [4.5, 32], [10, 37], null);
assert.deepEqual([c.heat, c.cool, c.step], [[10, 27], [17, 31], 0.5]);
assert.equal(toTenthsF(68, "F"), 680);
assert.equal(toTenthsF(20, "C"), 680);

assert.deepEqual(parseSetpointRequest({ heat: 66 }), { heat: 66, cool: null });
assert.deepEqual(parseSetpointRequest({ resume: true }), { resume: true });
assert.equal(parseSetpointRequest({ resume: true, heat: 70 }), null, "one thing at a time");
assert.equal(parseSetpointRequest({ heat: "70" }), null, "numbers only");
assert.equal(parseSetpointRequest({ heat: Number.NaN }), null);
assert.equal(parseSetpointRequest({}), null);
assert.equal(parseSetpointRequest({ mode: "off", heat: 60 }) && "mode" in (parseSetpointRequest({ mode: "off", heat: 60 }) as object), false, "a mode in the body is ignored, never passed on");

const heating = { mode: "heat", heatSetpoint: 66, coolSetpoint: 76, hold: null };
assert.deepEqual(checkSetpointChange(heating, f, { heat: 64.4 }), { ok: true, resume: false, heat: 64, cool: null });
assert.deepEqual(checkSetpointChange(heating, f, { heat: 49 }), { ok: false, problem: "out_of_range" });
assert.deepEqual(checkSetpointChange(heating, f, { heat: 81 }), { ok: false, problem: "out_of_range" });
assert.deepEqual(checkSetpointChange(heating, f, { cool: 75 }), { ok: false, problem: "not_allowed" }, "cooling can't be set while heating");
assert.deepEqual(checkSetpointChange({ ...heating, mode: "off" }, f, { heat: 66 }), { ok: false, problem: "not_allowed" }, "a thermostat that's off stays off");
assert.deepEqual(checkSetpointChange({ ...heating, mode: "off" }, f, { resume: true }), { ok: false, problem: "not_allowed" });
const auto = { mode: "auto", heatSetpoint: 66, coolSetpoint: 74, hold: null };
assert.equal(checkSetpointChange(auto, f, { heat: 72 }).ok, true);
assert.deepEqual(checkSetpointChange(auto, f, { heat: 73 }), { ok: false, problem: "out_of_range" }, "auto keeps heat and cool apart");

// ── against a pretend Resideo and ecobee ──────────────────────────────────────
type Call = { method: string; path: string; query: URLSearchParams; body: string };
const calls: Call[] = [];
let honeywellChange: "ok" | "refuse" = "ok";
let ecobeeChange: "ok" | "invalid" = "ok";
let ecobeeScope = ECOBEE_CHANGE_SCOPE;
const MAC = "B82CA00245E5";
const LOCATIONS = [{
  locationID: 559589,
  name: "Cabin",
  devices: [
    {
      deviceClass: "Thermostat", deviceID: `LCC-${MAC}`, macID: MAC, userDefinedDeviceName: "Living room", units: "Fahrenheit", isAlive: true,
      indoorTemperature: 60, minHeatSetpoint: 40, maxHeatSetpoint: 90, minCoolSetpoint: 50, maxCoolSetpoint: 99,
      changeableValues: { mode: "Heat", heatSetpoint: 55, coolSetpoint: 80, thermostatSetpointStatus: "NoHold", autoChangeoverActive: false, emergencyHeatActive: false, nextPeriodTime: "18:00:00" },
    },
    {
      deviceClass: "Thermostat", deviceID: "TCC-2", userDefinedDeviceName: "Bunk room", units: "Fahrenheit", isAlive: true,
      changeableValues: { mode: "Off", heatSetpoint: 50, coolSetpoint: 80 },
    },
  ],
}];
const THERMOSTATS = {
  status: { code: 0, message: "" },
  thermostatList: [{
    identifier: "511863952496", name: "Main Floor",
    runtime: { connected: true, actualTemperature: 684, actualHumidity: 41, desiredHeat: 680, desiredCool: 760 },
    settings: { hvacMode: "heat", useCelsius: false, heatRangeLow: 450, heatRangeHigh: 790, coolRangeLow: 650, coolRangeHigh: 920, heatCoolMinDelta: 50 },
    events: [],
  }],
};

async function readBody(req: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw;
}
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake");
  const body = await readBody(req);
  calls.push({ method: req.method ?? "GET", path: url.pathname, query: url.searchParams, body });
  const json = (status: number, payload: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  if (url.pathname === "/oauth2/token") return json(200, { access_token: "hw-access", expires_in: "1799" });
  if (url.pathname === "/oauth/token") return json(200, { access_token: "eco-access", expires_in: 3600, scope: ecobeeScope });
  if (url.pathname === "/v2/locations") return json(200, LOCATIONS);
  if (url.pathname.startsWith("/v2/devices/thermostats/")) return honeywellChange === "ok" ? json(200, {}) : json(400, { code: 400, message: "Invalid setpoint" });
  if (url.pathname === "/1/thermostat" && req.method === "GET") return json(200, THERMOSTATS);
  if (url.pathname === "/1/thermostat" && req.method === "POST") {
    return ecobeeChange === "ok" ? json(200, { status: { code: 0, message: "" } }) : json(500, { status: { code: 6, message: "Validation error" } });
  }
  json(404, {});
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.HONEYWELL_API_URL = base;
process.env.ECOBEE_AUTH_URL = base;
process.env.ECOBEE_API_URL = base;
const env = { HONEYWELL_CONSUMER_KEY: "consumer-key", HONEYWELL_CONSUMER_SECRET: "consumer-secret" } as NodeJS.ProcessEnv;

const honeywellStore: HoneywellTokenStore = {
  async load() { return { refreshToken: "hw-refresh", needsReconnect: false }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
let allowChanges = true;
const ecobeeStore: EcobeeTokenStore = {
  async load() { return { refreshToken: "eco-refresh", needsReconnect: false, allowChanges }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const deps = { honeywellStore, ecobeeStore, env };
const reset = (household: number) => {
  forgetThermostatCache(household);
  forgetHoneywellSession(household);
  forgetEcobeeSession(household);
};

// What a parent's browser gets: opaque keys and limits, never a device id.
const snapshot = await getThermostats(1, { ...deps, viewerCanChange: true });
const [home, cabin, bunk] = snapshot.thermostats;
assert.deepEqual([home.name, cabin.name, bunk.name], ["Main Floor", "Living room", "Bunk room"]);
assert.equal(home.canChange, true);
assert.equal(cabin.canChange, true);
assert.equal(bunk.canChange, false, "a thermostat that's off can't be changed");
assert.deepEqual(cabin.limits, { heat: [50, 80], cool: [62, 88], gap: 2 });
assert.deepEqual(home.limits, { heat: [50, 79], cool: [65, 88], gap: 5 }, "ecobee's own range and auto gap narrow HomeHub's");
const shown = JSON.stringify(snapshot);
for (const secret of [MAC, "559589", "511863952496"]) assert.ok(!shown.includes(secret), `no device or location ids in the browser: ${secret}`);
assert.match(cabin.key!, /^[A-Za-z0-9_-]{22}$/);

// Anyone else in the family sees readings only: no key to change anything with.
const viewer = await getThermostats(1, { ...deps, viewerCanChange: false });
assert.ok(viewer.thermostats.every(reading => reading.key === undefined && reading.canChange === false && reading.limits === null));

// Honeywell: a heat change is a temporary hold, sent with the rest of the current values. Mode untouched.
calls.length = 0;
const changed = await changeThermostat(1, cabin.key!, { heat: 58 }, deps);
assert.equal(changed.heatSetpoint, 58);
assert.equal(changed.hold, "temporary");
const post = calls.find(call => call.method === "POST" && call.path.startsWith("/v2/devices"))!;
assert.equal(post.path, `/v2/devices/thermostats/LCC-${MAC}`);
assert.equal(post.query.get("locationId"), "559589");
assert.equal(post.query.get("apikey"), "consumer-key");
assert.deepEqual(JSON.parse(post.body), { mode: "Heat", heatSetpoint: 58, coolSetpoint: 80, thermostatSetpointStatus: "TemporaryHold", autoChangeoverActive: false, nextPeriodTime: "18:00:00" },
  "only the writable values go back; emergency heat isn't touched");
assert.equal(calls.filter(call => call.path === "/v2/locations").length, 1, "read fresh once right before the change, so a stale mode is never sent back");
assert.equal((await getThermostats(1, { ...deps, viewerCanChange: true })).thermostats[1].heatSetpoint, 58, "the app shows the change straight away");

// Outside the limits: refused before anything is sent.
calls.length = 0;
await assert.rejects(changeThermostat(1, cabin.key!, { heat: 45 }, deps), isProblem("out_of_range"));
await assert.rejects(changeThermostat(1, cabin.key!, { cool: 75 }, deps), isProblem("not_allowed"));
await assert.rejects(changeThermostat(1, bunk.key!, { heat: 60 }, deps), isProblem("not_allowed"));
await assert.rejects(changeThermostat(1, "A".repeat(22), { heat: 60 }, deps), isProblem("not_found"));
await assert.rejects(changeThermostat(2, cabin.key!, { heat: 60 }, deps), isProblem("not_found"), "a key only works for its own household");
const changeCalls = () => calls.filter(call => call.method === "POST" && (call.path.startsWith("/v2/devices") || call.path === "/1/thermostat"));
assert.equal(changeCalls().length, 0, "nothing reached a thermostat");

// Someone switched the cabin to Cool at the thermostat since the app loaded: refuse, send nothing.
const device0 = LOCATIONS[0].devices[0] as { changeableValues: Record<string, unknown> };
device0.changeableValues.mode = "Cool";
calls.length = 0;
await assert.rejects(changeThermostat(1, cabin.key!, { heat: 60 }, deps), isProblem("mode_changed"));
assert.equal(changeCalls().length, 0, "a stale mode is never written back");
device0.changeableValues.mode = "Heat";
await getThermostats(1, { ...deps, viewerCanChange: true });

honeywellChange = "refuse";
await assert.rejects(changeThermostat(1, cabin.key!, { heat: 60 }, deps), isProblem("refused"));
honeywellChange = "ok";

calls.length = 0;
const resumed = await changeThermostat(1, cabin.key!, { resume: true }, deps);
assert.equal(resumed.hold, "schedule");
assert.equal(JSON.parse(changeCalls()[0].body).thermostatSetpointStatus, "NoHold");

// ecobee: a hold until the next scheduled change, both setpoints in tenths of °F.
calls.length = 0;
await changeThermostat(1, home.key!, { heat: 70 }, deps);
const ecoPost = calls.find(call => call.method === "POST" && call.path === "/1/thermostat")!;
assert.equal(ecoPost.query.get("format"), "json");
assert.deepEqual(JSON.parse(ecoPost.body), {
  selection: { selectionType: "thermostats", selectionMatch: "511863952496" },
  functions: [{ type: "setHold", params: { holdType: "nextTransition", heatHoldTemp: 700, coolHoldTemp: 760 } }],
});
ecobeeChange = "invalid";
await assert.rejects(changeThermostat(1, home.key!, { heat: 71 }, deps), isProblem("refused"));
ecobeeChange = "ok";

// ecobee connected without "Allow changing the temperature": read-only, nothing sent.
reset(3);
allowChanges = false;
const readOnly = await getThermostats(3, { ...deps, viewerCanChange: true });
assert.equal(readOnly.thermostats[0].canChange, false);
calls.length = 0;
await assert.rejects(changeThermostat(3, readOnly.thermostats[0].key!, { heat: 70 }, deps), isProblem("read_only"));
assert.ok(!calls.some(call => call.method === "POST" && call.path === "/1/thermostat"));

// Allowed by the parent, but ecobee didn't grant smartWrite: still read-only.
reset(4);
allowChanges = true;
ecobeeScope = ECOBEE_SCOPE;
const notGranted = await getThermostats(4, { ...deps, viewerCanChange: true });
assert.equal(notGranted.thermostats[0].canChange, false);
await assert.rejects(changeThermostat(4, notGranted.thermostats[0].key!, { heat: 70 }, deps), isProblem("read_only"));

// Scope bookkeeping.
assert.equal(ecobeeCanWrite("", ECOBEE_CHANGE_SCOPE), true, "no scope echoed: what was asked");
assert.equal(ecobeeCanWrite("openid smartRead", ECOBEE_CHANGE_SCOPE), false);
assert.deepEqual(extraEcobeeScopes("openid smartRead smartWrite", ECOBEE_CHANGE_SCOPE), [], "smartWrite isn't 'extra' when it was asked for");
assert.deepEqual(extraEcobeeScopes("openid smartRead smartWrite piiRead", ECOBEE_CHANGE_SCOPE), ["piiRead"]);

// ── the wall screen: the app's change, behind the exit PIN ───────────────────
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/none";
const { changeThermostatAtWall, parseWallChange, wallChangeDetail } = await import("../src/lib/kioskThermostatChange");
const { cachedThermostatControls } = await import("../src/lib/thermostats");
const { SlidingWindowLimiter } = await import("../src/lib/voiceLimits");
const rules = (perHousehold: number, server = 1000) => [
  { limiter: new SlidingWindowLimiter(perHousehold, 60_000), perHousehold: true },
  { limiter: new SlidingWindowLimiter(server, 60_000), perHousehold: false },
];
reset(5);
allowChanges = true;
ecobeeScope = ECOBEE_CHANGE_SCOPE;
honeywellChange = "ok";
const wallSnapshot = await getThermostats(5, { ...deps, viewerCanChange: true });
const [wallHome, wallCabin, wallBunk] = wallSnapshot.thermostats;
const controls = cachedThermostatControls(5);
assert.deepEqual(controls.get(wallCabin.key!), { heat: [50, 80], cool: [62, 88], gap: 2, step: 1, held: false }, "the wall gets the app's limits");
assert.ok(controls.has(wallHome.key!));
assert.equal(controls.has(wallBunk.key!), false, "a thermostat that's off gets no controls");
assert.equal(cachedThermostatControls(6).size, 0, "nothing cached, nothing to change, no provider call");

assert.equal(parseWallChange({ key: wallCabin.key, heat: 60, pin: "1234" })?.key, wallCabin.key);
assert.deepEqual(parseWallChange({ key: wallCabin.key, heat: 60, pin: "1234" })?.request, { heat: 60, cool: null }, "the PIN never reaches the setpoint parser");
assert.equal(parseWallChange({ key: wallCabin.key, heat: 60, cool: 75 }), null, "one setpoint at a time from the wall");
assert.equal(parseWallChange({ key: "../../etc", heat: 60 }), null, "keys are 22 url-safe characters");
assert.equal(parseWallChange({ key: wallCabin.key, mode: "off" }), null, "no mode, ever");
assert.deepEqual(parseWallChange({ key: wallCabin.key, resume: true })?.request, { resume: true });

let pinChecks = 0;
let pinAnswer: "ok" | "wrong" | "locked" | "not_set" = "wrong";
const checkPin = async (_household: number, pin: unknown) => { pinChecks += 1; return pin === "2468" && pinAnswer === "ok" ? "ok" as const : pinAnswer === "ok" ? "wrong" as const : pinAnswer; };
const wallOptions = () => ({ checkPin, deps, requestLimits: rules(100), dailyLimits: rules(100), changeLimits: rules(100) });

// Bad body: refused before the PIN is even checked (no miss counted).
let wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: "warm", pin: "2468" }, wallOptions());
assert.deepEqual([wall.ok, !wall.ok && wall.status, pinChecks], [false, 400, 0]);
// Wrong PIN, no PIN set, locked: nothing is sent to the thermostat.
calls.length = 0;
for (const [answer, status] of [["wrong", 401], ["not_set", 404], ["locked", 429]] as const) {
  pinAnswer = answer;
  wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 60, pin: "2468" }, wallOptions());
  assert.equal(!wall.ok && wall.status, status, answer);
}
assert.ok(!calls.some(call => call.method === "POST"), "no change without the right PIN");
pinAnswer = "ok";
wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 60, pin: "1111" }, wallOptions());
assert.equal(!wall.ok && wall.status, 401, "only the right PIN");

// The right PIN: the same change the app makes (a temporary hold, mode untouched).
calls.length = 0;
wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 60.4, pin: "2468" }, wallOptions());
assert.ok(wall.ok);
assert.deepEqual([wall.place, wall.heat, wall.cool, wall.resume], ["Cabin", 60, null, false], "snapped to the step");
assert.equal(wallChangeDetail(wall), "60°");
const wallPost = calls.find(call => call.method === "POST" && call.path.startsWith("/v2/devices"))!;
assert.equal(JSON.parse(wallPost.body).mode, "Heat", "the mode goes back as it was");
assert.equal(JSON.parse(wallPost.body).thermostatSetpointStatus, "TemporaryHold");
assert.equal(cachedThermostatControls(5).get(wallCabin.key!)?.held, true, "now held, so Back to schedule shows");
// The app's rules still apply: range, mode, unknown key.
wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 45, pin: "2468" }, wallOptions());
assert.equal(!wall.ok && wall.problem, "out_of_range");
wall = await changeThermostatAtWall(5, { key: wallCabin.key, cool: 75, pin: "2468" }, wallOptions());
assert.equal(!wall.ok && wall.problem, "not_allowed");
wall = await changeThermostatAtWall(5, { key: wallBunk.key, heat: 60, pin: "2468" }, wallOptions());
assert.equal(!wall.ok && wall.problem, "not_allowed", "off stays off");
wall = await changeThermostatAtWall(6, { key: wallCabin.key, heat: 60, pin: "2468" }, wallOptions());
assert.equal(!wall.ok && wall.problem, "not_found", "a key only works for its own household");
// Back to schedule, then the cache is read again so the wall still shows it.
let refreshed = 0;
wall = await changeThermostatAtWall(5, { key: wallCabin.key, resume: true, pin: "2468" }, { ...wallOptions(), refresh: async (...args) => { refreshed += 1; const { refreshThermostatEntries } = await import("../src/lib/thermostats"); return refreshThermostatEntries(...args); } });
assert.ok(wall.ok && wall.resume);
assert.equal(wallChangeDetail(wall as Extract<typeof wall, { ok: true }>), "schedule");
assert.equal(refreshed, 1);
assert.ok(cachedThermostatControls(5).has(wallCabin.key!), "still on the wall after going back to the schedule");

// Limits: the wall's daily cap, and the app's shared counters, taken together or not at all.
const daily = rules(1);
const shared = rules(100);
const capped = { ...wallOptions(), dailyLimits: daily, changeLimits: shared };
assert.ok((await changeThermostatAtWall(5, { key: wallCabin.key, heat: 61, pin: "2468" }, capped)).ok);
wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 62, pin: "2468" }, capped);
assert.equal(!wall.ok && wall.problem, "daily");
const sharedFull = rules(0);
const dailyFresh = rules(5);
wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 62, pin: "2468" }, { ...wallOptions(), dailyLimits: dailyFresh, changeLimits: sharedFull });
assert.equal(!wall.ok && wall.problem, "rate_limited", "the app's 20-per-10-minutes counter stops the wall too");
assert.ok(dailyFresh[0].limiter.allows("household:5") && (await changeThermostatAtWall(5, { key: wallCabin.key, heat: 62, pin: "2468" }, { ...wallOptions(), dailyLimits: rules(1) })).ok, "a refused change didn't use the wall's daily count");
// The request rate is checked before the PIN.
pinChecks = 0;
wall = await changeThermostatAtWall(5, { key: wallCabin.key, heat: 62, pin: "2468" }, { ...wallOptions(), requestLimits: rules(0) });
assert.deepEqual([!wall.ok && wall.status, pinChecks], [429, 0]);
// The shared counters are the app's own (routes/honeywell.ts takes the same slots).
const { THERMOSTAT_CHANGE_LIMITS } = await import("../src/lib/thermostatLimits");
assert.match(readFileSync(path.join(src, "routes/honeywell.ts"), "utf8"), /takeVoiceSlot\(THERMOSTAT_CHANGE_LIMITS, scope\.householdId\)/);
assert.equal(THERMOSTAT_CHANGE_LIMITS.length, 2);

server.close();
console.log("thermostat-control tests passed");

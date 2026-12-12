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

// ── never from the wall screen or by voice ────────────────────────────────────
const src = path.resolve("src");
for (const dir of ["routes", "lib"]) {
  for (const file of readdirSync(path.join(src, dir))) {
    if (!/^(kiosk|voice)/i.test(file)) continue;
    const text = readFileSync(path.join(src, dir, file), "utf8");
    assert.ok(!/changeThermostat|setHoneywellSetpoints|setEcobeeSetpoints|thermostats\/change|lib\/thermostats/.test(text), `${dir}/${file} must not change a thermostat`);
  }
}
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

server.close();
console.log("thermostat-control tests passed");

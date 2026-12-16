import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { AlertKind } from "../src/lib/thermostatAlerts";
import type { ThermostatEntry } from "../src/lib/thermostats";
import type { ThermostatReading } from "../src/lib/honeywellClient";

// The alert module loads the database client, which wants a URL; nothing here connects.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/none";
const {
  DEFAULT_HIGH_F, DEFAULT_LOW_F, OFFLINE_AFTER_MS, REARM_MS, alertView, evaluateThermostat, goneAlertKeys, settingsOrDefaults, shapeKioskThermostats, stillHappening,
} = await import("../src/lib/thermostatAlerts");
const { cachedThermostatEntries, signInAlertKey } = await import("../src/lib/thermostats");

// ── the wall screen can only read, and only from the cache ────────────────────
const VOICE_READS_THERMOSTATS = new Set(["lib/voiceThermostats.ts", "lib/voiceCommands.ts", "lib/voiceHouseholdData.ts", "lib/voiceHouseholdReads.ts", "lib/voiceAi.ts", "routes/kioskVoice.ts"]);
const src = path.resolve("src");
const kioskRoute = readFileSync(path.join(src, "routes/kioskThermostats.ts"), "utf8");
assert.ok(/router\.get\("\/kiosk\/thermostats", requireKioskPairing/.test(kioskRoute), "behind the wall screen's pairing");
assert.ok(!/router\.(post|put|patch|delete)/.test(kioskRoute), "no write route for thermostats on the wall screen");
assert.deepEqual([...kioskRoute.matchAll(/import \{([^}]*)\} from "\.\.\/lib\/thermostatAlerts"/g)].map(match => match[1].trim()), ["kioskThermostats"], "the kiosk route uses only the read-only shaper");
for (const dir of ["routes", "lib"]) {
  for (const file of readdirSync(path.join(src, dir))) {
    // The wall's PIN-checked change (owner's yes, 2026-12-15) has its own checks in test:thermostat-control.
    if (!/^(kiosk|voice)/i.test(file) || file === "kioskThermostats.ts" || file === "kioskThermostatChange.ts") continue;
    const text = readFileSync(path.join(src, dir, file), "utf8");
    // Voice may read the same cached glance the wall screen shows ("is the cabin cold?", AJ's yes
    // 2026-12-15): only through kioskThermostats and lib/voiceThermostats.ts, never anything else.
    if (VOICE_READS_THERMOSTATS.has(`${dir}/${file}`)) {
      const imports = [...text.matchAll(/^import[^;]*from "([^"]+)";/gm)].map(match => match[0]).filter(line => /thermostat/i.test(line));
      for (const line of imports) {
        assert.ok(/^import \{ kioskThermostats \} from "\.\.?\/(lib\/)?thermostatAlerts";$/.test(line) || /from "\.\.?\/(lib\/)?voiceThermostats";$/.test(line) || /^import type /.test(line), `${dir}/${file}: ${line}`);
      }
      const code = text.replace(/^\s*\/\/.*$/gm, "");
      assert.ok(!/\b(getThermostats|changeThermostat|cachedThermostatEntries|refreshThermostatEntries|checkHousehold|runThermostatChecks|forgetThermostatCache|ecobee|honeywell|resideo)\b/i.test(code), `${dir}/${file} reads only the cached glance`);
      assert.ok(!/import\([^)]*thermostat/i.test(code), `${dir}/${file}: no dynamic thermostat imports`);
      continue;
    }
    assert.ok(!/thermostat/i.test(text), `${dir}/${file} must not reach thermostats`);
  }
}
const shaper = readFileSync(path.join(src, "lib/thermostatAlerts.ts"), "utf8");
const kioskPart = shaper.slice(shaper.indexOf("export async function kioskThermostats"));
assert.ok(!/refreshThermostatEntries|getThermostats|fetch(Honeywell|Ecobee)/.test(kioskPart), "the wall screen's answer never asks a provider");
// Nothing in the cache yet: empty, and no provider was asked (the module has no stores to ask with).
assert.deepEqual(cachedThermostatEntries(99), []);

// ── raising and clearing ──────────────────────────────────────────────────────
const NOW = Date.parse("2026-12-12T12:00:00Z");
const reading = (temperature: number | null, extra: Partial<ThermostatReading> = {}): ThermostatReading => ({
  provider: "honeywell", place: "Cabin", name: "Living room", unit: "F", temperature, humidity: 30, outdoorTemperature: null,
  mode: "heat", heatSetpoint: 55, coolSetpoint: 80, hold: "schedule", online: true, running: "idle", ...extra,
});
const entry = (r: ThermostatReading, readAt = new Date(NOW - 60_000).toISOString()) => ({ reading: r, readAt });
const defaults = settingsOrDefaults(undefined);
assert.deepEqual([defaults.lowF, defaults.highF, defaults.alertsEnabled], [DEFAULT_LOW_F, DEFAULT_HIGH_F, true]);
assert.equal(DEFAULT_LOW_F, 55);
const none = new Set<AlertKind>();

assert.deepEqual(evaluateThermostat(entry(reading(60)), defaults, none, null, NOW).raise, []);
assert.deepEqual(evaluateThermostat(entry(reading(48)), defaults, none, null, NOW).raise, [{ kind: "low", temperatureF: 48, limitF: 55 }]);
assert.deepEqual(evaluateThermostat(entry(reading(48)), defaults, new Set(["low"]), null, NOW), { raise: [], clear: [], offlineSince: null }, "raised once, not every check");
// Back inside the limit is normal: the alert goes away right then (the owner, 2026-12-13).
assert.deepEqual(evaluateThermostat(entry(reading(54.9)), defaults, new Set(["low"]), null, NOW).clear, [], "still below: stays up");
assert.deepEqual(evaluateThermostat(entry(reading(55)), defaults, new Set(["low"]), null, NOW).clear, ["low"], "at the limit clears it");
assert.deepEqual(evaluateThermostat(entry(reading(56)), defaults, new Set(["low"]), null, NOW).clear, ["low"], "56 against 55: cleared (was kept up until 57)");
assert.deepEqual(evaluateThermostat(entry(reading(84)), defaults, none, null, NOW).raise, [{ kind: "high", temperatureF: 84, limitF: 82 }]);
assert.deepEqual(evaluateThermostat(entry(reading(82.5)), defaults, new Set(["high"]), null, NOW).clear, [], "still above: stays up");
assert.deepEqual(evaluateThermostat(entry(reading(82)), defaults, new Set(["high"]), null, NOW).clear, ["high"], "at the limit clears it");
assert.deepEqual(evaluateThermostat(entry(reading(81)), defaults, new Set(["high"]), null, NOW).clear, ["high"]);

// Anti-flapping is on the raising side: just after a clear, coming back needs 2° past the limit.
const justCleared = { low: NOW - 10 * 60_000, high: NOW - 10 * 60_000 };
assert.deepEqual(evaluateThermostat(entry(reading(54)), defaults, none, null, NOW, justCleared).raise, [], "54 ten minutes after a clear: not again yet");
assert.deepEqual(evaluateThermostat(entry(reading(53.5)), defaults, none, null, NOW, justCleared).raise, [], "1.5° under: still not");
assert.deepEqual(evaluateThermostat(entry(reading(52.9)), defaults, none, null, NOW, justCleared).raise, [{ kind: "low", temperatureF: 52.9, limitF: 55 }], "over 2° under: back up");
assert.deepEqual(evaluateThermostat(entry(reading(83)), defaults, none, null, NOW, justCleared).raise, [], "high, likewise");
assert.deepEqual(evaluateThermostat(entry(reading(84.1)), defaults, none, null, NOW, justCleared).raise.map(a => a.kind), ["high"]);
assert.deepEqual(evaluateThermostat(entry(reading(54)), defaults, none, null, NOW, { low: NOW - REARM_MS }).raise.map(a => a.kind), ["low"], "after the quiet spell, the limit itself again");
assert.deepEqual(evaluateThermostat(entry(reading(54)), defaults, none, null, NOW, { high: NOW - 60_000 }).raise.map(a => a.kind), ["low"], "only the kind that cleared waits");
// The garage on 2026-12-13: raised at 50.7 against 55; at 55 or 56 it's gone, not kept until 57.
assert.deepEqual(evaluateThermostat(entry(reading(55.4)), defaults, new Set(["low"]), null, NOW).clear, ["low"]);
assert.deepEqual(evaluateThermostat(entry(reading(10, { unit: "C" })), defaults, none, null, NOW).raise, [{ kind: "low", temperatureF: 50, limitF: 55 }], "Celsius thermostats are compared in °F");
const custom = settingsOrDefaults({ alertsEnabled: true, lowLimitF: 45, highLimitF: 90, showOnWall: false });
assert.deepEqual(evaluateThermostat(entry(reading(48)), custom, none, null, NOW).raise, [], "a parent's own limit is used");
const off = settingsOrDefaults({ alertsEnabled: false, lowLimitF: null, highLimitF: null, showOnWall: false });
assert.deepEqual(evaluateThermostat(entry(reading(40)), off, new Set(["low"]), null, NOW), { raise: [], clear: ["low"], offlineSince: null }, "switching alerts off clears them and raises none");

// Not reporting: only after four hours, and it says nothing new about temperature meanwhile.
const offline = evaluateThermostat(entry(reading(40, { online: false })), defaults, none, null, NOW);
assert.deepEqual(offline, { raise: [], clear: [], offlineSince: NOW }, "an offline thermostat isn't judged on its last temperature");
assert.deepEqual(evaluateThermostat(entry(reading(40, { online: false })), defaults, none, NOW - OFFLINE_AFTER_MS, NOW).raise, [{ kind: "offline", temperatureF: null, limitF: null }]);
const quietProvider = evaluateThermostat(entry(reading(60), new Date(NOW - OFFLINE_AFTER_MS - 1).toISOString()), defaults, none, null, NOW);
assert.deepEqual(quietProvider.raise.map(a => a.kind), ["offline"], "a provider that hasn't answered for 4 hours counts too");
assert.deepEqual(evaluateThermostat(entry(reading(60)), defaults, new Set(["offline"]), NOW - 1, NOW).clear, ["offline"], "reporting again clears it");

// ── live lists drop an alert as soon as the cached reading says it's over ─────
{
  const KEY = "c".repeat(22);
  const live = (r: ThermostatReading, kind: string, extra: { stale?: boolean; settings?: Map<string, ReturnType<typeof settingsOrDefaults>> } = {}) =>
    stillHappening({ thermostatKey: KEY, kind }, [{ key: KEY, reading: r, stale: extra.stale ?? false }], extra.settings ?? new Map());
  assert.equal(live(reading(50), "low"), true);
  assert.equal(live(reading(55), "low"), false, "back at the limit: gone from the banner and the wall screen now");
  assert.equal(live(reading(83), "high"), true);
  assert.equal(live(reading(82), "high"), false);
  assert.equal(live(reading(60), "offline"), false, "reporting again");
  assert.equal(live(reading(60, { online: false }), "offline"), true);
  assert.equal(live(reading(null), "low"), true, "no temperature: can't tell, keep it");
  assert.equal(live(reading(60), "low", { stale: true }), true, "a reading kept through an outage proves nothing");
  assert.equal(stillHappening({ thermostatKey: KEY, kind: "low" }, [], new Map()), true, "no reading at all: keep it");
  assert.equal(live(reading(50), "low", { settings: new Map([[KEY, { ...settingsOrDefaults(undefined), lowF: 45 }]]) }), false, "a parent lowered the limit");
  assert.equal(live(reading(50), "low", { settings: new Map([[KEY, { ...settingsOrDefaults(undefined), alertsEnabled: false }]]) }), false, "alerts switched off");
}

// ── what the wall screen gets ─────────────────────────────────────────────────
const KEY_HOME = "a".repeat(22);
const KEY_CABIN = "b".repeat(22);
const entries: ThermostatEntry[] = [
  { key: KEY_HOME, readAt: new Date(NOW).toISOString(), stale: false, reading: reading(68, { provider: "ecobee", place: "Home", name: "Main Floor", mode: "heat", heatSetpoint: 68, running: "heating" }) },
  { key: KEY_CABIN, readAt: new Date(NOW).toISOString(), stale: false, reading: reading(48) },
];
const cabinAlert = { thermostatKey: KEY_CABIN, kind: "low" as const, name: "Living room", place: "Cabin", temperatureF: 48.4, limitF: 55, startedAt: new Date(NOW) };
const shaped = shapeKioskThermostats(entries, new Map(), [cabinAlert]);
assert.deepEqual(shaped.thermostats.map(t => [t.place, t.main, t.alert]), [["Home", true, null], ["Cabin", false, "low"]], "the first Home thermostat is main until one is picked");
assert.deepEqual(shaped.alerts, [{ name: "Living room", place: "Cabin", kind: "low", temperature: 48, unit: "F" }]);
const app = alertView(cabinAlert);
assert.deepEqual([app.name, app.place, app.kind, app.temperatureF], [shaped.alerts[0].name, shaped.alerts[0].place, shaped.alerts[0].kind, shaped.alerts[0].temperature], "the wall screen and the app show the same alert");
// An alert is shown even when the thermostat isn't in the cache (just after a restart).
assert.equal(shapeKioskThermostats([], new Map(), [cabinAlert]).alerts.length, 1);
const long = shapeKioskThermostats([{ ...entries[0], reading: { ...entries[0].reading, name: "A very long thermostat name that would never fit a row", place: "The family cabin up north by the lake" } }], new Map(), []);
assert.ok(long.thermostats[0].name.length <= 40 && long.thermostats[0].name.endsWith("…"), "names are capped for fixed-height rows");
assert.ok(long.thermostats[0].place.length <= 40);
assert.equal(shaped.thermostats[0].running, "heating");
const text = JSON.stringify(shaped);
for (const secret of [KEY_HOME, KEY_CABIN, "limit", "key"]) assert.ok(!text.includes(secret), `nothing the wall screen could use elsewhere: ${secret}`);
// With controls (the wall's own answer, only while an exit PIN is set): key and range only for a thermostat that can change,
// and only the setpoints its mode uses.
const control = { heat: [50, 80] as [number, number], cool: [62, 88] as [number, number], gap: 2, step: 1, held: true };
const withControls = shapeKioskThermostats(entries, new Map(), [], new Map([[KEY_CABIN, control]]));
assert.equal(withControls.thermostats[0].key, undefined, "no controls, no key");
assert.equal(withControls.thermostats[0].control, undefined);
assert.equal(withControls.thermostats[1].key, KEY_CABIN);
assert.deepEqual(withControls.thermostats[1].control, { ...control, cool: null }, "heating: only heat can move");
const staleControls = shapeKioskThermostats(entries.map(entry => ({ ...entry, stale: true })), new Map(), [], new Map([[KEY_CABIN, control]]));
assert.equal(staleControls.thermostats[1].control, undefined, "a reading kept through an outage can't be changed");
const picked = shapeKioskThermostats(entries, new Map([[KEY_CABIN, settingsOrDefaults({ alertsEnabled: true, lowLimitF: null, highLimitF: null, showOnWall: true })]]), []);
assert.deepEqual(picked.thermostats.map(t => t.main), [false, true], "Settings' pick wins");
assert.equal(shapeKioskThermostats(Array.from({ length: 12 }, (_, i) => ({ ...entries[0], key: String(i).padStart(22, "x") })), new Map(), []).thermostats.length, 8, "at most 8, so the screen never has to scroll");

// The key the old sign-in alerts used (still cleared by the check; lib/connectionHealth.ts reports sign-ins now).
assert.match(signInAlertKey(1, "honeywell"), /^[A-Za-z0-9_-]{22}$/);
assert.notEqual(signInAlertKey(1, "honeywell"), signInAlertKey(1, "ecobee"));
assert.notEqual(signInAlertKey(1, "honeywell"), signInAlertKey(2, "honeywell"));
const checker = readFileSync(path.join(src, "lib/thermostatAlerts.ts"), "utf8");
assert.match(checker, /goneAlertKeys\(active, seen, \{ failed, needsReconnect \}\)/, "the check uses the rule tested below: a signed-out provider never clears its thermostats' alerts");

// ── a lost sign-in never takes a temperature alert down ──────────────────────
// The cabin is cold (an active "low" alert), then Honeywell stops accepting
// HomeHub's sign-in: its thermostats drop out of the readings, but the alert stays.
{
  const coldCabin = [{ thermostatKey: "cabin-living-room" }, { thermostatKey: "home-hall" }];
  const seenWhileSignedOut = new Set(["home-hall"]); // only ecobee's thermostats came back
  assert.deepEqual(goneAlertKeys(coldCabin, seenWhileSignedOut, { failed: false, needsReconnect: ["honeywell"] }), [], "signed out: the cabin's alert stays up");
  assert.deepEqual(goneAlertKeys(coldCabin, seenWhileSignedOut, { failed: true, needsReconnect: [] }), [], "provider down: stays up too");
  // Only when every provider answered and the thermostat really is gone is its alert dropped.
  assert.deepEqual(goneAlertKeys(coldCabin, seenWhileSignedOut, { failed: false, needsReconnect: [] }), ["cabin-living-room"]);
  assert.deepEqual(goneAlertKeys(coldCabin, new Set(["home-hall", "cabin-living-room"]), { failed: false, needsReconnect: [] }), []);
}
// The check no longer raises its own sign-in alert: connections health reports it, run from this same timer, before old sign-in rows are cleared.
{
  const check = shaper.slice(shaper.indexOf("export async function checkHousehold"), shaper.indexOf("// ── the timer"));
  assert.ok(!/kind: "offline",\s*name: `\$\{/.test(check) && !/detail: "sign-in"/.test(check), "no sign-in alert row or activity of its own");
  assert.ok(check.indexOf("syncConnectionActivity(") > -1 && check.indexOf("syncConnectionActivity(") < check.indexOf("signInKeys.includes"), "registry first, then old rows cleared: never a gap");
}

console.log("thermostat-alerts tests passed");

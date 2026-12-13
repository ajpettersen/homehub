// A thermostat or security card must say "isn't answering" only when the
// provider isn't. HomeHub's own database failing is "couldn't load" (Settings
// only, logged); a table whose migration hasn't run is "not connected".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.DATABASE_URL ??= "postgres://test@127.0.0.1:1/test";
process.env.SESSION_SECRET ??= "provider-status-test-secret-provider-status";
// The server-error cases log on purpose; keep the output clean.
const logged: unknown[][] = [];
console.error = (...args: unknown[]) => { logged.push(args); };

const { isMissingTable, nullIfMissingTable, readStoredLogin, sqlState } = await import("../src/lib/dbErrors");
const { forgetThermostatCache, getThermostats } = await import("../src/lib/thermostats");
const { forgetSecurityCache, getCabinSecurity } = await import("../src/lib/cabinSecurity");

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "../src");

/** What node-postgres throws, optionally wrapped the way Drizzle wraps it. */
function pgError(code: string, wrapped = false): Error {
  const base = Object.assign(new Error(`relation does not exist`), { code });
  return wrapped ? Object.assign(new Error("Failed query"), { cause: base }) : base;
}

// --- Telling database errors apart ---
assert.equal(sqlState(pgError("42P01")), "42P01");
assert.equal(sqlState(pgError("53300", true)), "53300", "Drizzle's wrapper keeps the cause");
assert.equal(sqlState(new Error("fetch failed")), null);
assert.equal(sqlState(Object.assign(new Error("x"), { code: "ECONNRESET" })), null, "a network error is not a database error");
assert.equal(sqlState(Object.assign(new Error("x"), { code: "ERR_X" })), null);
assert.equal(isMissingTable(pgError("42P01", true)), true);
assert.equal(await nullIfMissingTable(Promise.reject(pgError("42P01"))), null);
await assert.rejects(nullIfMissingTable(Promise.reject(pgError("57P01"))), /relation/);

// --- Thermostats ---
const noop = async () => undefined;
const ecobeeStore = (load: () => Promise<never>) => ({ load, saveRefreshToken: noop, markNeedsReconnect: noop });
const honeywellStore = { load: async () => null, saveRefreshToken: noop, markNeedsReconnect: noop };
const env = {}; // no Honeywell app keys: only ecobee is read

async function ecobeeStatus(householdId: number, error: unknown) {
  forgetThermostatCache(householdId);
  const snapshot = await getThermostats(householdId, { ecobeeStore: ecobeeStore(async () => { throw error; }), honeywellStore, env });
  return snapshot.providers.find(status => status.provider === "ecobee")!;
}

const missing = await ecobeeStatus(101, pgError("42P01", true));
assert.equal(missing.connected, false, "no table yet: not connected");
assert.equal(missing.problemMessage, null, "and nothing to say about it");

const broken = await ecobeeStatus(102, pgError("57P01"));
assert.equal(broken.connected, false, "Home hides it");
assert.equal(broken.problem, "server_error");
assert.match(broken.problemMessage ?? "", /HomeHub couldn't load/);
assert.doesNotMatch(broken.problemMessage ?? "", /isn't available|isn't answering/);
assert.deepEqual(logged.at(-1), ["Couldn't read the thermostat connection", "ecobee", "57P01"], "logged: the code, nothing else");

// The database unreachable (no SQLSTATE at all): the stored-login read says it was HomeHub's, not ecobee's.
forgetThermostatCache(104);
const unreachable = (await getThermostats(104, { ecobeeStore: { load: () => readStoredLogin(Promise.reject(new Error("Connection terminated unexpectedly"))) as Promise<never>, saveRefreshToken: noop, markNeedsReconnect: noop }, honeywellStore, env }))
  .providers.find(status => status.provider === "ecobee")!;
assert.equal(unreachable.problem, "server_error");
assert.equal(unreachable.connected, false);
assert.equal(await readStoredLogin(Promise.reject(pgError("42P01", true))), null, "missing table: not connected");

// The provider itself failing still says so.
const down = await ecobeeStatus(103, new TypeError("fetch failed"));
assert.equal(down.connected, true);
assert.equal(down.problem, "unavailable");

// --- SimpliSafe ---
const simplisafe = (error: unknown) => ({ load: async () => { throw error; }, saveRefreshToken: noop, markNeedsReconnect: noop });
forgetSecurityCache(201);
const securityMissing = await getCabinSecurity(201, simplisafe(pgError("42P01")));
assert.deepEqual(securityMissing, { connected: false, systems: [], readAt: null, problem: null, problemMessage: null });
forgetSecurityCache(202);
const securityBroken = await getCabinSecurity(202, simplisafe(pgError("08006", true)));
assert.equal(securityBroken.connected, false);
assert.equal(securityBroken.problem, "server_error");
assert.match(securityBroken.problemMessage ?? "", /HomeHub couldn't load the SimpliSafe connection/);
forgetSecurityCache(204);
const securityUnreachable = await getCabinSecurity(204, { load: () => readStoredLogin(Promise.reject(new Error("timeout exceeded when trying to connect"))) as Promise<never>, saveRefreshToken: noop, markNeedsReconnect: noop });
assert.equal(securityUnreachable.problem, "server_error");
forgetSecurityCache(203);
const securityDown = await getCabinSecurity(203, simplisafe(new TypeError("fetch failed")));
assert.equal(securityDown.connected, true);
assert.equal(securityDown.problem, "unavailable");

// --- Every stored-login lookup and the alert lists treat a missing table as nothing set up ---
for (const file of ["lib/ecobeeConnection.ts", "lib/honeywellConnection.ts", "lib/simplisafeConnection.ts"]) {
  const source = readFileSync(path.join(src, file), "utf8");
  assert.equal((source.match(/nullIfMissingTable\(db\.select/g) ?? []).length, 1, `${file}: connection info`);
  assert.equal((source.match(/readStoredLogin\(db\.select/g) ?? []).length, 1, `${file}: token load`);
}
const alerts = readFileSync(path.join(src, "lib/thermostatAlerts.ts"), "utf8");
assert.equal((alerts.match(/nullIfMissingTable\(db\.select\(\)\.from\(thermostat(Settings|Alerts)Table\)/g) ?? []).length, 2);
assert.match(readFileSync(path.join(src, "routes/honeywell.ts"), "utf8"), /isMissingTable\(err\)[\s\S]{0,80}status\(503\)/, "saving limits before 0087 says why");

console.log("provider-status tests passed");

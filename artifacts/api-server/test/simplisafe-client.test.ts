import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  SIMPLISAFE_CLIENT_ID,
  SIMPLISAFE_REDIRECT_URI,
  SimplisafeError,
  buildSimplisafeAuthorizeUrl,
  countSimplisafeSystems,
  createSimplisafeVerifier,
  exchangeSimplisafeCode,
  extractSimplisafeCode,
  fetchSimplisafeSystems,
  fetchSimplisafeUserId,
  forgetSimplisafeSession,
  parseAlarmState,
  parseSensors,
  parseSubscriptions,
  revokeSimplisafeToken,
  simplisafeChallenge,
  simplisafeProblemMessage,
  userIdFromAccessToken,
  type SimplisafeTokenStore,
} from "../src/lib/simplisafeClient";
import { forgetSecurityCache, getCabinSecurity, SECURITY_TTL_MS } from "../src/lib/cabinSecurity";
import { HONEYWELL_TOKEN_PURPOSE, SIMPLISAFE_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";

const isProblem = (problem: string) => (error: unknown) => error instanceof SimplisafeError && error.problem === problem;

// ── never a control: no write call exists anywhere in the SimpliSafe code ────
const src = path.resolve("src");
const simplisafeFiles = ["lib/simplisafeClient.ts", "lib/simplisafeConnection.ts", "lib/cabinSecurity.ts", "routes/simplisafe.ts"].map(file => readFileSync(path.join(src, file), "utf8"));
for (const text of simplisafeFiles) {
  assert.ok(!/\/state\/(off|home|away)|settings\/pins|\/locks?\/|"(POST|PUT|PATCH|DELETE)"\s*,?\s*`?\$\{apiBase/i.test(text), "no arm/disarm, PIN or lock calls");
  assert.ok(!/method:\s*"(PUT|PATCH|DELETE)"/.test(text.replace(/router\.delete/g, "")), "nothing writes to SimpliSafe");
}
// Only the token endpoint is ever POSTed to.
const client = simplisafeFiles[0];
assert.equal((client.match(/method:\s*"POST"/g) ?? []).length, 2, "the only POSTs are the sign-in token request and revoking a token");
for (const match of client.matchAll(/timedFetch\(`\$\{(\w+)\(\)\}([^`]*)`/g)) {
  if (match[1] === "authBase") assert.ok(["/oauth/token", "/oauth/revoke"].includes(match[2]), `sign-in host: ${match[2]}`);
}
// And nothing on the wall screen or in voice knows about it.
for (const dir of ["routes", "lib"]) {
  for (const file of readdirSync(path.join(src, dir))) {
    if (!/^(kiosk|voice)/i.test(file)) continue;
    assert.ok(!/simplisafe|cabinSecurity|\/security/i.test(readFileSync(path.join(src, dir, file), "utf8")), `${dir}/${file} must not reach the security system`);
  }
}
const index = readFileSync(path.join(src, "routes/index.ts"), "utf8");
assert.ok(index.indexOf("router.use(simplisafeRouter)") > index.indexOf("router.use(requireApprovedHousehold)"), "mounted only behind sign-in");

// ── encryption purpose ────────────────────────────────────────────────────────
const sealed = encryptSecret("rt", "secret", SIMPLISAFE_TOKEN_PURPOSE);
assert.equal(decryptSecret(sealed, "secret", SIMPLISAFE_TOKEN_PURPOSE), "rt");
assert.equal(decryptSecret(sealed, "secret", HONEYWELL_TOKEN_PURPOSE), null);

// ── the sign-in link and the pasted code ──────────────────────────────────────
const verifier = createSimplisafeVerifier();
assert.match(verifier, /^[A-Za-z0-9]{40,}$/);
const link = new URL(buildSimplisafeAuthorizeUrl(verifier, { NODE_ENV: "production", SIMPLISAFE_AUTH_URL: "http://127.0.0.1:1" }));
assert.equal(link.origin + link.pathname, "https://auth.simplisafe.com/authorize", "the test override is ignored in production");
assert.equal(link.searchParams.get("client_id"), SIMPLISAFE_CLIENT_ID);
assert.equal(link.searchParams.get("redirect_uri"), SIMPLISAFE_REDIRECT_URI);
assert.equal(link.searchParams.get("code_challenge"), simplisafeChallenge(verifier));
assert.ok(!link.toString().includes(verifier), "the verifier stays on the server");

assert.equal(extractSimplisafeCode(`${SIMPLISAFE_REDIRECT_URI}?code=AbC123-xyz_987`), "AbC123-xyz_987");
assert.equal(extractSimplisafeCode(`Failed to launch '${SIMPLISAFE_REDIRECT_URI}?code=AbC123-xyz_987' because the scheme does not have a registered handler.`), "AbC123-xyz_987");
assert.equal(extractSimplisafeCode("  AbC123-xyz_987  "), "AbC123-xyz_987");
assert.equal(extractSimplisafeCode("short"), null);
assert.equal(extractSimplisafeCode("not a code at all"), null);

// ── shaping what SimpliSafe says ──────────────────────────────────────────────
assert.equal(parseAlarmState("OFF", false), "off");
assert.equal(parseAlarmState("AWAY", false), "away");
assert.equal(parseAlarmState("AWAY_COUNT", false), "arming");
assert.equal(parseAlarmState("ENTRY_DELAY", false), "entry_delay");
assert.equal(parseAlarmState("AWAY", true), "alarm", "isAlarming wins");
assert.equal(parseAlarmState("SOMETHING_NEW", false), "unknown");

const SUBSCRIPTIONS = {
  subscriptions: [
    {
      uid: 12345, sid: 98765, status: { hasBaseStation: true },
      location: {
        locationName: "Cabin", street1: "1 Lake Rd", safeWord: "TRUSTME", primaryContacts: [{ name: "Grandma", phone: "555-0100" }],
        system: { serial: "1234ABCD", alarmState: "AWAY", isAlarming: false, version: 3, cameras: [{ uuid: "cam-1" }] },
      },
    },
    { uid: 12345, sid: 11111, status: { hasBaseStation: false }, location: { system: { alarmState: "OFF", version: 3 } } },
  ],
};
assert.deepEqual(parseSubscriptions(SUBSCRIPTIONS), [{ sid: 98765, place: "Cabin", state: "away", alarming: false, version: 3 }], "inactive systems are skipped");

const SENSORS = {
  sensors: [
    { type: 5, serial: "aa11", name: "Front Door", status: { triggered: true }, flags: { lowBattery: false, offline: false } },
    { type: 5, serial: "aa12", name: "Back Door", status: { triggered: false }, flags: { lowBattery: true, offline: false } },
    { type: 9, serial: "aa13", name: "Water Heater", status: { triggered: true }, flags: {} },
    { type: 10, serial: "aa14", name: "Crawlspace", status: { temperature: 38.4, triggered: true }, flags: {} },
    { type: 14, serial: "aa15", name: "Hallway", status: { smokeTriggered: false, coTriggered: false, malfunction: true }, flags: { offline: true } },
    { type: 4, serial: "aa16", name: "Living Room", status: {}, flags: {} },
  ],
};
const sensors = parseSensors(SENSORS);
assert.deepEqual(sensors.alerts.map(alert => `${alert.kind}:${alert.name}`), [
  "leak:Water Heater", "temperature:Crawlspace", "open:Front Door", "malfunction:Hallway", "offline:Hallway", "low_battery:Back Door",
], "only sensors with something wrong, most urgent first");
assert.deepEqual(sensors.temperatures, [{ name: "Crawlspace", degrees: 38 }]);
const exposed = JSON.stringify([parseSubscriptions(SUBSCRIPTIONS).map(({ place, state }) => ({ place, state })), sensors]);
for (const secret of ["aa11", "1234ABCD", "Lake Rd", "TRUSTME", "Grandma", "555-0100", "cam-1", "12345"]) {
  assert.ok(!exposed.includes(secret), `serials, addresses, the safe word, contacts, cameras and ids never leave the server: ${secret}`);
}
assert.match(simplisafeProblemMessage("reconnect"), /Settings → Connections → Cabin security/);

// ── the access token's account claim ──────────────────────────────────────────
const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
assert.equal(userIdFromAccessToken(jwt({ "http://simplisafe.com/uid": 12345 })), "12345");
assert.equal(userIdFromAccessToken(jwt({ "http://simplisafe.com/uid": "12345" })), "12345");
assert.equal(userIdFromAccessToken(jwt({ "http://simplisafe.com/uid": "../admin" })), null, "only a plain number is trusted as an id");
assert.equal(userIdFromAccessToken("garbage"), null);

// ── against a pretend SimpliSafe ──────────────────────────────────────────────
let tokenCount = 0;
let authCheck: "ok" | "forbidden" = "ok";
let refreshMode: "ok" | "rotate" | "refused" | "down" = "ok";
let apiMode: "ok" | "expire-once" | "down" = "ok";
const issued = new Map<string, string>([["good-code-123", ""]]);
const calls: { method: string; path: string }[] = [];
const revoked: string[] = [];

async function readJson(req: IncomingMessage): Promise<Record<string, string>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const accessFor = (n: number) => jwt({ "http://simplisafe.com/uid": 12345, n });
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake");
  calls.push({ method: req.method ?? "GET", path: url.pathname });
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  assert.equal(req.method === "GET" || url.pathname === "/oauth/token" || url.pathname === "/oauth/revoke", true, `HomeHub only reads from SimpliSafe (saw ${req.method} ${url.pathname})`);
  if (url.pathname === "/oauth/revoke") {
    const body = await readJson(req);
    assert.equal(body.client_id, SIMPLISAFE_CLIENT_ID);
    revoked.push(body.token);
    return json(200, {});
  }
  if (url.pathname === "/oauth/token") {
    const body = await readJson(req);
    assert.equal(body.client_id, SIMPLISAFE_CLIENT_ID);
    if (body.grant_type === "authorization_code") {
      if (!issued.has(body.code)) return json(403, { error: "invalid_grant" });
      assert.equal(simplisafeChallenge(body.code_verifier), issued.get(body.code), "PKCE verifier matches the link's challenge");
      assert.equal(body.redirect_uri, SIMPLISAFE_REDIRECT_URI);
      issued.delete(body.code);
      tokenCount += 1;
      return json(200, { access_token: accessFor(tokenCount), refresh_token: "refresh-1", expires_in: 3600 });
    }
    if (refreshMode === "refused") return json(403, { error: "invalid_grant" });
    if (refreshMode === "down") return json(503, {});
    tokenCount += 1;
    return json(200, { access_token: accessFor(tokenCount), ...(refreshMode === "rotate" ? { refresh_token: `refresh-${tokenCount}` } : {}), expires_in: 3600 });
  }
  const auth = req.headers.authorization ?? "";
  if (apiMode === "down") return json(500, {});
  if (apiMode === "expire-once") {
    apiMode = "ok";
    return json(401, {});
  }
  if (auth !== `Bearer ${accessFor(tokenCount)}`) return json(401, {});
  if (url.pathname === "/v1/api/authCheck") return authCheck === "ok" ? json(200, { userId: 12345 }) : json(403, { error: "Forbidden" });
  if (url.pathname === "/v1/users/12345/subscriptions") {
    assert.equal(url.searchParams.get("activeOnly"), "true");
    return json(200, SUBSCRIPTIONS);
  }
  if (url.pathname === "/v1/ss3/subscriptions/98765/sensors") {
    assert.equal(url.searchParams.get("forceUpdate"), "false", "never wakes the base station");
    return json(200, SENSORS);
  }
  json(404, {});
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.SIMPLISAFE_AUTH_URL = base;
process.env.SIMPLISAFE_API_URL = base;

// Connecting: the code from the link, exchanged with the verifier only the server knew.
const connectVerifier = createSimplisafeVerifier();
issued.set("good-code-123", simplisafeChallenge(connectVerifier));
await assert.rejects(exchangeSimplisafeCode("wrong-code-123", connectVerifier), isProblem("bad_code"));
const tokens = await exchangeSimplisafeCode("good-code-123", connectVerifier);
assert.equal(tokens.refreshToken, "refresh-1");
await assert.rejects(exchangeSimplisafeCode("good-code-123", connectVerifier), isProblem("bad_code"), "a code works once");
assert.equal(await fetchSimplisafeUserId(tokens.accessToken), "12345");
authCheck = "forbidden";
assert.equal(await fetchSimplisafeUserId(tokens.accessToken), "12345", "SimpliSafe's 403 on authCheck falls back to the token's own claim");
authCheck = "ok";
assert.equal(await countSimplisafeSystems(tokens.accessToken, "12345"), 1);

// Reading.
const stored = new Map<number, { refreshToken: string; userId: string; needsReconnect: boolean }>();
let marks = 0;
const store: SimplisafeTokenStore = {
  async load(householdId) { return stored.get(householdId) ?? null; },
  async saveRefreshToken(householdId, refreshToken) { stored.set(householdId, { ...stored.get(householdId)!, refreshToken }); },
  async markNeedsReconnect(householdId) {
    marks += 1;
    stored.set(householdId, { ...stored.get(householdId)!, needsReconnect: true });
  },
};
await assert.rejects(fetchSimplisafeSystems(1, store), isProblem("not_connected"));
stored.set(1, { refreshToken: "refresh-1", userId: "12345", needsReconnect: false });
const systems = await fetchSimplisafeSystems(1, store);
assert.equal(systems.length, 1);
assert.equal(systems[0].state, "away");
assert.equal(systems[0].alerts[0].kind, "leak");

apiMode = "expire-once";
calls.length = 0;
await fetchSimplisafeSystems(1, store);
assert.deepEqual(calls.map(call => call.path).slice(0, 3), ["/v1/users/12345/subscriptions", "/oauth/token", "/v1/users/12345/subscriptions"], "an early-expired token is refreshed once");

forgetSimplisafeSession(1);
refreshMode = "rotate";
await fetchSimplisafeSystems(1, store);
assert.equal(stored.get(1)!.refreshToken, `refresh-${tokenCount}`, "a rotated refresh token is saved");

forgetSimplisafeSession(1);
refreshMode = "down";
await assert.rejects(fetchSimplisafeSystems(1, store), isProblem("unavailable"));
assert.equal(marks, 0, "an outage keeps the login");
forgetSimplisafeSession(1);
refreshMode = "refused";
await assert.rejects(fetchSimplisafeSystems(1, store), isProblem("reconnect"));
assert.equal(marks, 1);
calls.length = 0;
await assert.rejects(fetchSimplisafeSystems(1, store), isProblem("reconnect"));
assert.equal(calls.length, 0, "a refused login is never retried against SimpliSafe");
refreshMode = "ok";

// The cached snapshot the app shows.
stored.set(2, { refreshToken: "refresh-1", userId: "12345", needsReconnect: false });
let clock = 1_000_000;
const snapshot = await getCabinSecurity(2, store, () => clock);
assert.equal(snapshot.connected, true);
assert.equal(snapshot.systems[0].state, "away");
const before = calls.length;
clock += SECURITY_TTL_MS - 1;
await getCabinSecurity(2, store, () => clock);
assert.equal(calls.length, before, "SimpliSafe is asked at most every two minutes");
clock += 2;
apiMode = "down";
const stale = await getCabinSecurity(2, store, () => clock);
assert.equal(stale.problem, "unavailable");
assert.equal(stale.systems[0].state, "away", "the last known status stays up…");
assert.equal(stale.readAt, snapshot.readAt, "…with the time SimpliSafe last answered");
apiMode = "ok";
forgetSecurityCache(2);
forgetSimplisafeSession(2);
stored.delete(2);
assert.equal((await getCabinSecurity(2, store, () => clock)).connected, false);

// Revoking is best effort and only goes to the sign-in host.
assert.equal(await revokeSimplisafeToken("refresh-old"), true);
assert.deepEqual(revoked, ["refresh-old"]);
assert.equal(await revokeSimplisafeToken(""), false, "nothing to revoke, no call");
server.close();
assert.equal(await revokeSimplisafeToken("refresh-x"), false, "SimpliSafe unreachable: no throw");
console.log("simplisafe-client tests passed");

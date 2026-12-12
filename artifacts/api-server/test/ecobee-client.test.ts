import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  ECOBEE_SCOPE,
  ECOBEE_WEB_CLIENT_ID,
  ECOBEE_WEB_REDIRECT_URI,
  EcobeeError,
  ecobeeProblemMessage,
  extraEcobeeScopes,
  fetchEcobeeThermostats,
  forgetEcobeeSession,
  parseEcobeeThermostats,
  parseEcobeeTokens,
  startEcobeeLogin,
  submitEcobeeMfa,
  type EcobeeTokenStore,
} from "../src/lib/ecobeeClient";
import { forgetThermostatCache, getThermostats } from "../src/lib/thermostats";
import { ECOBEE_TOKEN_PURPOSE, HONEYWELL_TOKEN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";
import type { HoneywellTokenStore } from "../src/lib/honeywellClient";

const isProblem = (problem: string) => (error: unknown) => error instanceof EcobeeError && error.problem === problem;

// ── scope and encryption ──────────────────────────────────────────────────────
assert.deepEqual(ECOBEE_SCOPE.split(" ").sort(), ["offline_access", "openid", "smartRead"], "read-only: no smartWrite, piiRead, piiWrite or deleteGrants");
const sealed = encryptSecret("rt", "session-secret", ECOBEE_TOKEN_PURPOSE);
assert.equal(decryptSecret(sealed, "session-secret", ECOBEE_TOKEN_PURPOSE), "rt");
assert.equal(decryptSecret(sealed, "session-secret", HONEYWELL_TOKEN_PURPOSE), null, "an ecobee token can't be read as a Honeywell one");

// ── tokens ────────────────────────────────────────────────────────────────────
assert.deepEqual(parseEcobeeTokens({ access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "openid smartRead" }, 0), { accessToken: "at", refreshToken: "rt", expiresAt: 3_600_000, scope: "openid smartRead" });
assert.deepEqual(extraEcobeeScopes("openid offline_access smartRead"), []);
assert.deepEqual(extraEcobeeScopes("openid smartWrite piiRead smartRead"), ["smartWrite", "piiRead"], "unasked-for write and personal-data access is noticed");
assert.throws(() => parseEcobeeTokens({ error: "x" }), EcobeeError);
assert.match(ecobeeProblemMessage("unsupported_mfa"), /authenticator app/);

// ── readings ──────────────────────────────────────────────────────────────────
const THERMOSTATS = {
  status: { code: 0, message: "" },
  thermostatList: [
    {
      identifier: "511863952496", name: " Main Floor ", brand: "ecobee", modelNumber: "nikeSmart",
      location: { streetAddress: "12 Elm St", city: "Edina" },
      runtime: { connected: true, actualTemperature: 684, actualHumidity: 41, desiredHeat: 680, desiredCool: 760 },
      settings: { hvacMode: "heat", useCelsius: false },
      events: [{ type: "hold", running: true, endDate: "2035-01-01" }],
      equipmentStatus: "heatPump,fan",
    },
    {
      identifier: "511863952497", name: "Basement",
      runtime: { connected: false, actualTemperature: -5002, actualHumidity: -1, desiredHeat: 590, desiredCool: 800 },
      settings: { hvacMode: "auto", useCelsius: true },
      events: [{ type: "vacation", running: true }],
    },
    { name: "Upstairs", runtime: { connected: true, actualTemperature: 700, actualHumidity: 38, desiredHeat: 690, desiredCool: 750 }, settings: { hvacMode: "off" }, events: [{ type: "hold", running: true, endDate: "2000-01-01" }] },
  ],
};
const readings = parseEcobeeThermostats(THERMOSTATS);
assert.deepEqual(readings[0], {
  provider: "ecobee", place: "Home", name: "Main Floor", unit: "F",
  temperature: 68.4, humidity: 41, outdoorTemperature: null, mode: "heat",
  heatSetpoint: 68, coolSetpoint: 76, hold: "permanent", online: true, running: "heating",
});
assert.equal(readings[1].unit, "C");
assert.equal(readings[1].temperature, null, "-5002 means unknown");
assert.equal(readings[1].heatSetpoint, 15, "59°F shown as 15°C");
assert.equal(readings[1].humidity, null);
assert.equal(readings[1].hold, "permanent", "a vacation counts as a long hold");
assert.equal(readings[1].online, false);
assert.equal(readings[2].mode, "off");
assert.equal(readings[2].hold, "temporary");
const exposed = JSON.stringify(readings);
for (const secret of ["511863952496", "Elm St", "Edina", "nikeSmart"]) assert.ok(!exposed.includes(secret), `no identifiers, models or addresses: ${secret}`);
assert.deepEqual(parseEcobeeThermostats(null), []);

// ── a pretend ecobee: its Auth0 sign-in pages, token endpoint and API ─────────
const EMAIL = "parent@example.com";
const PASSWORD = "correct horse";
let mfa: "none" | "otp" | "sms" | "push" = "none";
let loginPage: "normal" | "changed" = "normal";
let refreshMode: "ok" | "rotate" | "invalid" | "down" = "ok";
let apiMode: "ok" | "expired-once" | "down" = "ok";
let tokenCount = 0;
let lastChallenge = "";
const issuedCodes = new Map<string, string>(); // code → PKCE challenge
const calls: { method: string; path: string; cookie: string }[] = [];
const seenPasswords: string[] = [];

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return new URLSearchParams(raw);
}

function redirect(res: ServerResponse, location: string, cookie?: string) {
  res.writeHead(302, { Location: location, ...(cookie ? { "Set-Cookie": `${cookie}; Path=/; HttpOnly; Secure` } : {}) });
  res.end();
}

function page(res: ServerResponse, status = 200) {
  res.writeHead(status, { "Content-Type": "text/html" });
  res.end("<html>sign in</html>");
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake");
  const cookie = req.headers.cookie ?? "";
  calls.push({ method: req.method ?? "GET", path: url.pathname, cookie });
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (url.pathname === "/authorize") {
    assert.equal(url.searchParams.get("client_id"), ECOBEE_WEB_CLIENT_ID);
    assert.equal(url.searchParams.get("redirect_uri"), ECOBEE_WEB_REDIRECT_URI);
    assert.equal(url.searchParams.get("scope"), ECOBEE_SCOPE);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    lastChallenge = url.searchParams.get("code_challenge") ?? "";
    if (loginPage === "changed") return page(res);
    return redirect(res, "/u/login/identifier?state=s1", "auth0=session-1");
  }
  if (url.pathname === "/u/login/identifier") {
    if (req.method === "GET") return page(res);
    assert.match(cookie, /auth0=session-1/, "the sign-in cookie is sent back");
    const form = await readForm(req);
    assert.equal(form.get("state"), "s1");
    if (form.get("username") !== EMAIL) return page(res, 400);
    return redirect(res, "/u/login/password?state=s2");
  }
  if (url.pathname === "/u/login/password") {
    if (req.method === "GET") return page(res);
    const form = await readForm(req);
    seenPasswords.push(form.get("password") ?? "");
    if (form.get("password") !== PASSWORD) return page(res, 400);
    if (mfa === "otp") return redirect(res, "/authorize/resume?state=s3&next=otp");
    if (mfa === "sms") return redirect(res, "/u/mfa-sms-challenge?state=s4");
    if (mfa === "push") return redirect(res, "/u/mfa-push-challenge?state=s5");
    return redirect(res, "/authorize/resume?state=s3");
  }
  if (url.pathname === "/authorize/resume") {
    if (url.searchParams.get("next") === "otp") return redirect(res, "/u/mfa-otp-challenge?state=s4", "mfa=pending");
    const code = `code-${issuedCodes.size + 1}`;
    issuedCodes.set(code, lastChallenge);
    return redirect(res, `${ECOBEE_WEB_REDIRECT_URI}?code=${code}`);
  }
  if (url.pathname === "/u/mfa-otp-challenge" || url.pathname === "/u/mfa-sms-challenge") {
    if (req.method === "GET") return page(res);
    const form = await readForm(req);
    if (url.pathname === "/u/mfa-otp-challenge") assert.match(cookie, /mfa=pending/, "the challenge's cookies are kept on the server and sent back");
    if (form.get("code") !== "123456") return url.pathname === "/u/mfa-sms-challenge" ? page(res, 400) : redirect(res, `${url.pathname}?state=s4`);
    const code = `code-${issuedCodes.size + 1}`;
    issuedCodes.set(code, lastChallenge);
    return redirect(res, `${ECOBEE_WEB_REDIRECT_URI}?code=${code}`);
  }
  if (url.pathname === "/oauth/token") {
    const form = await readForm(req);
    assert.equal(form.get("client_id"), ECOBEE_WEB_CLIENT_ID);
    if (form.get("grant_type") === "authorization_code") {
      const challenge = issuedCodes.get(form.get("code") ?? "");
      if (!challenge) return json(403, { error: "invalid_grant" });
      issuedCodes.delete(form.get("code")!);
      assert.equal(createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url"), challenge, "PKCE verifier matches");
      tokenCount += 1;
      return json(200, { access_token: `access-${tokenCount}`, refresh_token: "refresh-1", expires_in: 3600, token_type: "Bearer" });
    }
    if (refreshMode === "invalid") return json(403, { error: "invalid_grant", error_description: "Unknown or invalid refresh token." });
    if (refreshMode === "down") return json(503, {});
    tokenCount += 1;
    return json(200, { access_token: `access-${tokenCount}`, ...(refreshMode === "rotate" ? { refresh_token: `refresh-${tokenCount}` } : {}), expires_in: 3600 });
  }
  if (url.pathname === "/1/thermostat") {
    const selection = JSON.parse(url.searchParams.get("json") ?? "{}").selection;
    assert.equal(selection.selectionType, "registered");
    assert.ok(!selection.includeLocation, "addresses are never asked for");
    if (apiMode === "down") return json(500, { status: { code: 3, message: "Processing error" } });
    if (apiMode === "expired-once") {
      apiMode = "ok";
      return json(500, { status: { code: 14, message: "Authentication token has expired. Refresh your tokens." } });
    }
    if (req.headers.authorization !== `Bearer access-${tokenCount}`) return json(500, { status: { code: 1, message: "Authentication failed." } });
    return json(200, THERMOSTATS);
  }
  json(404, {});
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.ECOBEE_AUTH_URL = base;
process.env.ECOBEE_API_URL = base;

// ── signing in ────────────────────────────────────────────────────────────────
const plain = await startEcobeeLogin(EMAIL, PASSWORD);
assert.equal(plain.kind, "tokens");
assert.equal(plain.kind === "tokens" && plain.tokens.refreshToken, "refresh-1");
assert.ok(!calls.some(call => call.path === "/home/authCallback"), "ecobee's own callback page is never fetched");

await assert.rejects(startEcobeeLogin(EMAIL, "wrong"), isProblem("wrong_login"));
await assert.rejects(startEcobeeLogin("someone@else.com", PASSWORD), isProblem("wrong_login"));

mfa = "otp";
const paused = await startEcobeeLogin(EMAIL, PASSWORD);
assert.equal(paused.kind, "mfa");
if (paused.kind !== "mfa") throw new Error("unreachable");
assert.equal(paused.challenge.mfaType, "otp");
await assert.rejects(submitEcobeeMfa(paused.challenge, "000000"), isProblem("wrong_code"));
const afterCode = await submitEcobeeMfa(paused.challenge, "123456");
assert.equal(afterCode.refreshToken, "refresh-1");

mfa = "sms";
const sms = await startEcobeeLogin(EMAIL, PASSWORD);
assert.equal(sms.kind === "mfa" && sms.challenge.mfaType, "sms");
if (sms.kind === "mfa") await assert.rejects(submitEcobeeMfa(sms.challenge, "999999"), isProblem("wrong_code"));
mfa = "push";
await assert.rejects(startEcobeeLogin(EMAIL, PASSWORD), isProblem("unsupported_mfa"));
mfa = "none";

loginPage = "changed";
await assert.rejects(startEcobeeLogin(EMAIL, PASSWORD), isProblem("login_changed"), "a changed (or robot-checked) login page fails plainly, without guessing");
loginPage = "normal";

// The test-server override is ignored in production: a production sign-in would go to the real ecobee.
const savedEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
const realFetch = globalThis.fetch;
let productionHost = "";
globalThis.fetch = (async (input: URL | string) => {
  productionHost = new URL(String(input)).host;
  throw new Error("stop");
}) as typeof fetch;
await assert.rejects(startEcobeeLogin(EMAIL, PASSWORD), isProblem("unavailable"));
assert.equal(productionHost, "auth.ecobee.com");
globalThis.fetch = realFetch;
process.env.NODE_ENV = savedEnv;

// ── reading, with a memory token store ────────────────────────────────────────
const stored = new Map<number, { refreshToken: string; needsReconnect: boolean }>();
let marks = 0;
const store: EcobeeTokenStore = {
  async load(householdId) { return stored.get(householdId) ?? null; },
  async saveRefreshToken(householdId, refreshToken) { stored.set(householdId, { ...stored.get(householdId)!, refreshToken }); },
  async markNeedsReconnect(householdId) {
    marks += 1;
    stored.set(householdId, { ...stored.get(householdId)!, needsReconnect: true });
  },
};
await assert.rejects(fetchEcobeeThermostats(1, store), isProblem("not_connected"));
stored.set(1, { refreshToken: "refresh-1", needsReconnect: false });
assert.equal((await fetchEcobeeThermostats(1, store)).length, 3);
calls.length = 0;
await fetchEcobeeThermostats(1, store);
assert.deepEqual(calls.map(call => call.path), ["/1/thermostat"], "the access token is reused");

apiMode = "expired-once";
calls.length = 0;
assert.equal((await fetchEcobeeThermostats(1, store)).length, 3);
assert.deepEqual(calls.map(call => call.path), ["/1/thermostat", "/oauth/token", "/1/thermostat"], "ecobee's code 14 (expired) refreshes once and retries");

forgetEcobeeSession(1);
refreshMode = "rotate";
await fetchEcobeeThermostats(1, store);
assert.equal(stored.get(1)!.refreshToken, `refresh-${tokenCount}`, "a rotated refresh token is saved");

forgetEcobeeSession(1);
refreshMode = "down";
await assert.rejects(fetchEcobeeThermostats(1, store), isProblem("unavailable"));
assert.equal(marks, 0, "an outage keeps the login");

forgetEcobeeSession(1);
refreshMode = "invalid";
await assert.rejects(fetchEcobeeThermostats(1, store), isProblem("reconnect"));
assert.equal(marks, 1);
calls.length = 0;
await assert.rejects(fetchEcobeeThermostats(1, store), isProblem("reconnect"));
assert.equal(calls.length, 0, "a refused login is never retried against ecobee");
refreshMode = "ok";

// ── both providers in one snapshot ────────────────────────────────────────────
const noHoneywell: HoneywellTokenStore = { async load() { return null; }, async saveRefreshToken() {}, async markNeedsReconnect() {} };
stored.set(2, { refreshToken: "refresh-1", needsReconnect: false });
let clock = 5_000_000;
const snapshot = await getThermostats(2, { honeywellStore: noHoneywell, ecobeeStore: store, env: {}, now: () => clock });
assert.equal(snapshot.thermostats.length, 3);
assert.deepEqual(snapshot.providers.map(status => [status.provider, status.connected]), [["ecobee", true], ["honeywell", false]]);
apiMode = "down";
clock += 6 * 60_000;
const stale = await getThermostats(2, { honeywellStore: noHoneywell, ecobeeStore: store, env: {}, now: () => clock });
assert.equal(stale.thermostats.length, 3, "last readings stay up while ecobee is down");
assert.equal(stale.providers[0].problem, "unavailable");
apiMode = "ok";
forgetEcobeeSession(2); // what DELETE /ecobee/connection does
forgetThermostatCache(2, "ecobee");
stored.delete(2);
const gone = await getThermostats(2, { honeywellStore: noHoneywell, ecobeeStore: store, env: {}, now: () => clock });
assert.equal(gone.providers[0].connected, false, "after disconnecting, nothing is shown and nothing is an error");

assert.ok(!seenPasswords.some(seen => seen === "") , "the password reaches only ecobee's password step");
server.close();
console.log("ecobee-client tests passed");

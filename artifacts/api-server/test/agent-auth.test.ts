// The assistant's API key (lib/agentAuth.ts): off unless set up right, the
// key compared in constant time, the deny list (checked against every route
// in src/routes), the limits, and that the key never reaches a log.
// No database. Run: pnpm --filter @workspace/api-server run test:agent-auth
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import pino from "pino";
import type { Request, Response } from "express";
import {
  AGENT_DENY_LIST,
  AGENT_KEY_MIN_LENGTH,
  AGENT_LIMITS,
  agentDenyRule,
  agentKeyLocked,
  agentKeyMatches,
  agentRequestAllowed,
  bearerToken,
  createAgentKeyAuth,
  readAgentConfig,
  recordAgentKeyFailure,
  resetAgentLimits,
} from "../src/lib/agentAuth";
import { agentActivityKind } from "../src/lib/agentActivity";
import { documentedRoutes } from "../src/lib/agentDocs";
import { cleanExternalId, decodeCursor, encodeCursor, parseSince } from "../src/lib/agentSync";
import { LOG_REDACT_PATHS } from "../src/lib/logRedaction";
import { serializeRequestForLog } from "../src/lib/requestLogging";

const KEY = "0123456789abcdef0123456789abcdef"; // 32 characters, 16 different
const EMAIL = "owner@example.test";

// --- Off unless both variables are right --------------------------------------
assert.equal(readAgentConfig({}), null, "unset: off");
assert.equal(readAgentConfig({ HOMEHUB_AGENT_API_KEY: KEY }), null, "no account: off");
assert.equal(readAgentConfig({ HOMEHUB_AGENT_ACCOUNT_EMAIL: EMAIL }), null, "no key: off");
assert.equal(readAgentConfig({ HOMEHUB_AGENT_API_KEY: KEY.slice(1), HOMEHUB_AGENT_ACCOUNT_EMAIL: EMAIL }), null, "31 characters: off");
assert.equal(readAgentConfig({ HOMEHUB_AGENT_API_KEY: "   ", HOMEHUB_AGENT_ACCOUNT_EMAIL: EMAIL }), null);
assert.equal(readAgentConfig({ HOMEHUB_AGENT_API_KEY: "k".repeat(64), HOMEHUB_AGENT_ACCOUNT_EMAIL: EMAIL }), null, "a repeated character: off");
assert.equal(readAgentConfig({ HOMEHUB_AGENT_API_KEY: "abcdefghijk".repeat(4), HOMEHUB_AGENT_ACCOUNT_EMAIL: EMAIL }), null, "11 different characters: off");
assert.ok(readAgentConfig({ HOMEHUB_AGENT_API_KEY: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", HOMEHUB_AGENT_ACCOUNT_EMAIL: EMAIL }), "openssl rand -hex 32 is fine");
assert.equal(readAgentConfig({ HOMEHUB_AGENT_API_KEY: KEY, HOMEHUB_AGENT_ACCOUNT_EMAIL: "not-an-email" }), null);
assert.equal(AGENT_KEY_MIN_LENGTH, 32);
const config = readAgentConfig({ HOMEHUB_AGENT_API_KEY: KEY, HOMEHUB_AGENT_ACCOUNT_EMAIL: " Owner@Example.TEST " });
assert.ok(config);
assert.equal(config.accountEmail, EMAIL, "the email is matched lower case");
assert.equal(config.keyDigest.length, 32, "only the key's digest is kept");

// --- The comparison -------------------------------------------------------------
assert.equal(agentKeyMatches(KEY, config.keyDigest), true);
assert.equal(agentKeyMatches(KEY.slice(0, -1) + "Y", config.keyDigest), false);
assert.equal(agentKeyMatches("short", config.keyDigest), false, "a different length doesn't throw");
assert.equal(agentKeyMatches(KEY + KEY, config.keyDigest), false);
// Constant time: SHA-256 digests (always 32 bytes) through timingSafeEqual,
// never ===, so neither content nor length shows in the timing.
const authSource = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/lib/agentAuth.ts"), "utf8");
assert.match(authSource, /timingSafeEqual\(digest\(presented\), keyDigest\)/);
assert.doesNotMatch(authSource, /presented\s*===|===\s*presented|token\s*===\s*key|key\s*===\s*token/);

// --- The header -----------------------------------------------------------------
assert.equal(bearerToken(undefined), undefined);
assert.equal(bearerToken("Basic abc"), undefined, "other schemes are left alone");
assert.equal(bearerToken(`Bearer ${KEY}`), KEY);
assert.equal(bearerToken(`bearer   ${KEY} `), KEY);
assert.equal(bearerToken("Bearer"), null);
assert.equal(bearerToken("Bearer a b"), null);
assert.equal(bearerToken(`Bearer ${"x".repeat(513)}`), null);

// --- The deny list --------------------------------------------------------------
const denied = (method: string, url: string) => agentDenyRule(method, url) !== null;
for (const [method, url] of [
  ["POST", "/auth/change-password"], ["POST", "/auth/sign-in"], ["GET", "/auth/session"],
  ["POST", "/auth/password-setup/complete"],
  ["PUT", "/admin/users/user_1"], ["POST", "/admin/users/user_1/password-link"], ["GET", "/admin/users"],
  ["PUT", "/admin/join-requests/4"], ["POST", "/admin/family-members/merge-adults"],
  ["POST", "/me/household-invites"], ["POST", "/me/join-request"], ["PATCH", "/me/family-profile"],
  ["POST", "/onboarding"],
  ["GET", "/kiosk/summary"], ["POST", "/kiosk/pair"], ["POST", "/kiosk/exit-pin"],
  ["POST", "/household/kiosk-pair"], ["PUT", "/household/kiosk-exit-pin"], ["DELETE", "/household/kiosk-exit-pin"],
  ["DELETE", "/household/kiosk-screens/abc"], ["PATCH", "/household/kiosk-screens/abc"],
  ["POST", "/household/members/merge"], ["PUT", "/family-members/2"], ["DELETE", "/family-members/2"],
  ["POST", "/spotify/player/token"], ["POST", "/sonos-relay"], ["POST", "/relay/pair"],
  ["POST", "/ring/connection"], ["DELETE", "/spotify/connection"], ["POST", "/fantasy/account/sign-in"],
  // However it's spelled, it's the same route to Express.
  ["GET", "/KIOSK/summary"], ["GET", "/kiosk/summary/"], ["GET", "//kiosk//summary"],
  ["GET", "/%6Biosk/summary"], ["POST", "/Auth/Change-Password/"], ["POST", "/spotify/player/token?x=1"],
  ["HEAD", "/auth/session"], ["GET", "/%E0%A4%A"],
  ["POST", "/ring/view"], ["POST", "/ring/still"], ["PUT", "/ring/cameras/abc"], ["PUT", "/ring/wall-settings"], ["GET", "/ring/events"],
  ["POST", "/thermostats/change"], ["POST", "/ai/chat"], ["GET", "/ai/memories"], ["POST", "/ai/workout-week-plan"],
  ["DELETE", "/properties/2"], ["GET", "/babysitter"], ["PUT", "/babysitter"],
]) {
  assert.ok(denied(method, url), `${method} ${url} should be refused`);
}
for (const [method, url] of [
  ["GET", "/me"], ["GET", "/family-members"], ["GET", "/workouts"], ["POST", "/workouts"],
  ["PUT", "/workout-sessions/by-external-id/abc"], ["POST", "/maintenance-tasks/3/complete"],
  ["DELETE", "/todo-items/9"], ["GET", "/agent/changes"], ["GET", "/spotify/player"],
  ["GET", "/household/members/merge-preview"], ["GET", "/kiosk-ish"], ["GET", "/authors"],
  ["GET", "/properties"], ["PUT", "/properties/2"], ["GET", "/thermostats"], ["GET", "/aisles"],
]) {
  assert.ok(!denied(method, url), `${method} ${url} should be allowed`);
}

// Every route in src/routes that's about sign-in, access, the wall screen or
// tokens must be refused, or be listed here on purpose with why it's fine.
const SENSITIVE = /auth|admin|invite|join|password|credential|session|pin|pair|token|role|relay|merge|approv|onboard|account|sign|login|connection|^\/kiosk|kiosk-(pair|exit|screen)|member|setup|push|^\/me(\/|$)/i;
const ALLOWED_SENSITIVE: Record<string, string> = {
  "GET /me": "who the key is (read only)",
  "GET /household/anniversary": "owner: Harper has owner access",
  "PUT /household/anniversary": "owner: Harper has owner access",
  "GET /family-members": "member ids for workouts (read only)",
  "GET /household/members/duplicates": "read only",
  "GET /household/members/merge-preview": "read only; merging itself is denied",
  "GET /connections/health": "read only status",
  "GET /spotify/connection": "read only status, no token",
  "GET /sonos/connection": "read only status, no token",
  "GET /ecobee/connection": "read only status, no token",
  "GET /honeywell/connection": "read only status, no token",
  "GET /simplisafe/connection": "read only status, no token",
  "GET /hatch/connection": "read only status, no token",
  "GET /fantasy/account": "read only status, no cookies",
  "GET /fantasy/account/leagues": "read only",
  "GET /sonos-relay": "read only list; pairing codes are only made by POST",
  "GET /web-push/public-key": "a public key",
  "GET /workout-sessions": "workouts", "GET /workout-sessions/overdue": "workouts",
  "POST /workout-sessions": "workouts", "POST /workout-sessions/:id/complete": "workouts",
  "POST /workout-sessions/:id/status": "workouts", "POST /workout-sessions/:id/reschedule": "workouts",
  "POST /workout-sessions/:id/reopen": "workouts",
  "GET /workout-sessions/by-external-id/:externalId": "workouts",
  "PUT /workout-sessions/by-external-id/:externalId": "workouts",
  "POST /chores/:id/approve": "a parent approving a paid chore, as the owner can",
  "POST /grocery-requests/:id/approve": "a parent adding a kid's grocery ask",
  "POST /reward-requests/:id/approve": "a parent approving a reward",
  "GET /points/:memberId/history": "kids' points", "POST /points/:memberId/adjust": "kids' points",
  "POST /points/:memberId/to-wallet": "kids' points", "PUT /points/:memberId/goal": "kids' points",
  "POST /wallets/:memberId/transactions": "kids' wallet records",
  "GET /home-setup": "maintenance quick setup", "PUT /home-setup/answers": "maintenance quick setup",
  "POST /home-setup/preview": "maintenance quick setup", "POST /home-setup/add": "maintenance quick setup",
  "POST /home-setup/place": "maintenance quick setup",
  "GET /kitchen-setup": "kitchen questions", "GET /kitchen-setup/items": "kitchen questions",
  "PUT /kitchen-setup/household": "kitchen questions", "PUT /kitchen-setup/me": "kitchen questions",
  "POST /kitchen-setup/complete": "kitchen questions", "POST /kitchen-setup/item-stores": "kitchen questions",
  "POST /kitchen-setup/never": "kitchen questions", "POST /kitchen-setup/prompted": "kitchen questions",
  "PUT /household/kiosk-calendar-people/:key": "wall screen settings, as the owner can in Settings",
  "PUT /household/kiosk-calendar-series/:key": "wall screen settings",
  "PUT /household/kiosk-calendar-sorting/events/:key": "wall screen settings",
  "POST /maintenance-supplies/:id/shopping-list": "maintenance supplies",
};
const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/routes");
const routes = new Set<string>();
for (const file of readdirSync(routesDir).filter(name => name.endsWith(".ts"))) {
  const source = readFileSync(path.join(routesDir, file), "utf8");
  // No router is mounted under a path prefix: every route's full path is /api + its own.
  assert.doesNotMatch(source, /router\.use\(\s*["'`]/, `${file} mounts a router under a path`);
  for (const match of source.matchAll(/router\.(get|post|put|patch|delete|all)\(\s*["'`]([^"'`]+)["'`]/g)) {
    const [, method, route] = match;
    routes.add(`${method.toUpperCase()} ${route}`);
  }
}
assert.ok(routes.size > 300, `found only ${routes.size} routes`);
let sensitiveSeen = 0;
for (const name of routes) {
  const [method, route] = name.split(" ");
  if (method === "ALL") assert.fail(`${name}: router.all isn't classified`);
  if (!SENSITIVE.test(route)) continue;
  sensitiveSeen += 1;
  if (ALLOWED_SENSITIVE[name]) {
    assert.ok(!denied(method, route.replace(/:[A-Za-z]+/g, "x")), `${name} is listed as allowed but the deny list refuses it`);
    continue;
  }
  assert.ok(denied(method, route.replace(/:[A-Za-z]+/g, "x")),
    `${name} looks like sign-in, access, the wall screen or a token. Add it to AGENT_DENY_LIST in lib/agentAuth.ts, or to ALLOWED_SENSITIVE here with why the key may use it.`);
}
assert.ok(sensitiveSeen > 60, `only ${sensitiveSeen} sensitive routes`);
// Allowed on the owner's word even where the pattern above doesn't flag them.
for (const name of ["GET /household/anniversary", "PUT /household/anniversary"]) {
  assert.ok(routes.has(name), `${name} not found`);
  assert.ok(ALLOWED_SENSITIVE[name] && !denied(name.split(" ")[0], name.split(" ")[1]), `${name} should be open to the key`);
}
// Every wall-screen route is refused, by name.
for (const name of routes) {
  const [method, route] = name.split(" ");
  if (route.startsWith("/kiosk")) assert.ok(denied(method, route), name);
}
// Each deny rule still matches at least one real route (none left stale).
for (const rule of AGENT_DENY_LIST) {
  const hit = [...routes].some(name => {
    const [method, route] = name.split(" ");
    const clean = route.toLowerCase();
    return (clean === rule.path || (rule.prefix === true && clean.startsWith(`${rule.path}/`)))
      && (!rule.methods || rule.methods.includes(method));
  });
  assert.ok(hit, `deny rule ${rule.path} matches no route`);
}

// The docs list only routes that exist.
for (const name of documentedRoutes()) {
  assert.ok(routes.has(name), `/api/agent/docs lists ${name}, which no router has`);
  const [method, route] = name.split(" ");
  assert.ok(!denied(method, route.replace(/:[A-Za-z]+/g, "x")), `/api/agent/docs lists ${name}, which the key can't use`);
}

// --- Limits -----------------------------------------------------------------------
resetAgentLimits();
const t0 = 1_800_000_000_000;
for (let i = 0; i < AGENT_LIMITS.maxFailures - 1; i += 1) recordAgentKeyFailure(t0);
assert.equal(agentKeyLocked(t0), false);
recordAgentKeyFailure(t0);
assert.equal(agentKeyLocked(t0), true, "20 wrong keys lock it");
assert.equal(agentKeyLocked(t0 + 15 * 60_000), false, "for 15 minutes");
resetAgentLimits();
for (let i = 0; i < AGENT_LIMITS.perMinute; i += 1) assert.equal(agentRequestAllowed(t0), true);
assert.equal(agentRequestAllowed(t0), false, "120 a minute");
assert.equal(agentRequestAllowed(t0 + 60_000), true, "the next minute");
resetAgentLimits();

// --- The middleware -------------------------------------------------------------
interface Logged { obj: Record<string, unknown>; msg: string }
function fakeRequest(method: string, url: string, authorization?: string) {
  const logs: Logged[] = [];
  const finishers: Array<() => void> = [];
  const req = {
    method, path: url.split("?")[0], baseUrl: "/api", url,
    headers: authorization === undefined ? {} : { authorization },
    homehubUserId: "user_cookie_owner",
    log: { info: (obj: Record<string, unknown>, msg: string) => logs.push({ obj, msg }), error: () => undefined },
  } as unknown as Request;
  const res = {
    statusCode: 200, body: undefined as unknown, headers: {} as Record<string, string>, locals: {},
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; finishers.forEach(f => f()); return this; },
    setHeader(name: string, value: string) { this.headers[name] = value; },
    on(event: string, fn: () => void) { if (event === "finish") finishers.push(fn); return this; },
  };
  return { req, res: res as typeof res & Response, logs, finish: () => finishers.forEach(f => f()) };
}
async function run(
  mw: ReturnType<typeof createAgentKeyAuth>,
  method: string,
  url: string,
  authorization?: string,
) {
  const call = fakeRequest(method, url, authorization);
  let passed = false;
  await mw(call.req, call.res, () => { passed = true; });
  if (passed) call.finish();
  return { ...call, passed };
}
const on = createAgentKeyAuth({ readConfig: () => config, resolveAccount: async () => "user_owner" });
const off = createAgentKeyAuth({ readConfig: () => null, resolveAccount: async () => "user_owner" });
const noAccount = createAgentKeyAuth({ readConfig: () => config, resolveAccount: async () => null });

// No Bearer header: cookie sign-in exactly as before.
let result = await run(on, "GET", "/workouts");
assert.equal(result.passed, true);
assert.equal(result.req.homehubUserId, "user_cookie_owner");
assert.equal(result.req.homehubAgent, undefined);
result = await run(on, "GET", "/workouts", "Basic dXNlcjpwdw==");
assert.equal(result.passed, true, "other schemes untouched");
// The relay device's own Bearer token is left to its route.
result = await run(on, "POST", "/relay/poll", "Bearer relay-token");
assert.equal(result.passed, true);
assert.equal(result.req.homehubUserId, "user_cookie_owner");

// Off, wrong, right.
result = await run(off, "GET", "/workouts", `Bearer ${KEY}`);
assert.equal(result.passed, false);
assert.equal(result.res.statusCode, 401);
assert.equal(result.req.homehubUserId, null, "a Bearer request never falls back to the cookie");
result = await run(noAccount, "GET", "/workouts", `Bearer ${KEY}`);
assert.equal(result.res.statusCode, 401, "no approved admin account: off");
result = await run(on, "GET", "/workouts", `Bearer ${KEY}x`);
assert.equal(result.res.statusCode, 401);
assert.equal(result.req.homehubUserId, null);
result = await run(on, "GET", "/workouts", `Bearer ${KEY}`);
assert.equal(result.passed, true);
assert.equal(result.req.homehubUserId, "user_owner");
assert.equal(result.req.homehubAgent, true);
result = await run(on, "POST", "/auth/change-password", `Bearer ${KEY}`);
assert.equal(result.passed, false);
assert.equal(result.res.statusCode, 403);
result = await run(on, "GET", "/Kiosk/Summary/", `Bearer ${KEY}`);
assert.equal(result.res.statusCode, 403);

// One log line per key request: method, route pattern, status. Never the key.
for (const entry of [result, await run(on, "GET", "/workouts", `Bearer ${KEY}`), await run(on, "GET", "/x", `Bearer ${KEY}nope`)]) {
  assert.equal(entry.logs.length, 1);
  const line = JSON.stringify(entry.logs[0]);
  assert.ok(!line.includes(KEY), "the key isn't logged");
  assert.deepEqual(Object.keys(entry.logs[0].obj).sort(), ["agent", "method", "route", "status"]);
}

// Off, wrong and no account all say the same, so strangers can't tell which.
assert.deepEqual((await run(off, "GET", "/workouts", `Bearer ${KEY}`)).res.body, (await run(on, "GET", "/workouts", "Bearer nope")).res.body);
assert.deepEqual((await run(noAccount, "GET", "/workouts", `Bearer ${KEY}`)).res.body, (await run(on, "GET", "/workouts", "Bearer nope")).res.body);

// After 20 wrong keys, wrong keys get 429 for 15 minutes; the right key still works.
resetAgentLimits();
for (let i = 0; i < AGENT_LIMITS.maxFailures; i += 1) await run(on, "GET", "/workouts", `Bearer wrong-${i}`);
result = await run(on, "GET", "/workouts", "Bearer wrong-again");
assert.equal(result.res.statusCode, 429);
assert.equal(result.res.headers["Retry-After"], "900");
result = await run(on, "GET", "/workouts", `Bearer ${KEY}`);
assert.equal(result.passed, true, "a stranger can't lock the right key out");
resetAgentLimits();

// --- Logs ---------------------------------------------------------------------------
// The access log keeps method and path only.
const serialized = serializeRequestForLog({ id: "1", method: "GET", url: "/api/workouts?since=x", headers: { authorization: `Bearer ${KEY}` } } as never);
assert.deepEqual(serialized, { id: "1", method: "GET", url: "/api/workouts" });
// And the logger redacts the header if a line ever includes it.
assert.ok(LOG_REDACT_PATHS.includes("req.headers.authorization"));
let output = "";
const sink = new Writable({ write(chunk, _enc, done) { output += chunk.toString(); done(); } });
pino({ redact: LOG_REDACT_PATHS }, sink).info({ req: { headers: { authorization: `Bearer ${KEY}` } } }, "a request");
assert.ok(output.includes("a request"));
assert.ok(!output.includes(KEY), "authorization is redacted");

// --- Activity, external ids, changes' inputs ----------------------------------------
assert.equal(agentActivityKind("/api/workouts/:id"), "harper.workouts");
assert.equal(agentActivityKind("/api/workout-sessions/by-external-id/:externalId"), "harper.workouts");
assert.equal(agentActivityKind("/api/exercise-library"), "harper.workouts");
assert.equal(agentActivityKind("/api/maintenance-tasks/:id/complete"), "harper.maintenance");
assert.equal(agentActivityKind("/api/todo-items/:id"), "harper.todos");
assert.equal(agentActivityKind("/api/grocery-items"), "harper.other");

assert.equal(cleanExternalId(undefined), undefined);
assert.equal(cleanExternalId(null), null);
assert.equal(cleanExternalId("  "), null);
assert.equal(cleanExternalId(" abc "), "abc");
assert.equal(cleanExternalId("x".repeat(200)), "x".repeat(200));
assert.equal(cleanExternalId("bad"), "bad", "any text is a fine id");
assert.equal(cleanExternalId("x".repeat(201)), false);
assert.equal(cleanExternalId("a\nb"), false);
assert.equal(cleanExternalId(42), false);

const now = Date.parse("2026-12-14T12:00:00Z");
assert.equal(parseSince(undefined, now), "missing");
assert.equal(parseSince("yesterday", now), "bad");
assert.equal(parseSince("2026-12-13", now), "bad", "a zone is required");
assert.equal(parseSince("2026-08-01T00:00:00Z", now), "too_old");
assert.ok(parseSince("2026-12-13T08:00:00.123456Z", now) instanceof Date);
assert.ok(parseSince("2026-12-13T08:00:00-06:00", now) instanceof Date);
const cursor = encodeCursor({ kind: "todo_item", id: 5, changedAt: "2026-12-14T10:00:00.123456Z" });
assert.deepEqual(decodeCursor(cursor), { t: "2026-12-14T10:00:00.123456Z", k: "todo_item", i: 5 });
assert.equal(decodeCursor(undefined), null);
assert.equal(decodeCursor("garbage"), "bad");
assert.equal(decodeCursor(Buffer.from(JSON.stringify({ t: "x'; drop", k: "todo_item", i: 1 })).toString("base64url")), "bad");
assert.equal(decodeCursor(Buffer.from(JSON.stringify({ t: "2026-12-14T10:00:00Z", k: "users", i: 1 })).toString("base64url")), "bad");

console.log("agent auth tests passed");
process.exit(0);

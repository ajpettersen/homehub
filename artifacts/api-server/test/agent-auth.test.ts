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
  AGENT_AI_LIMITS,
  AGENT_DENY_LIST,
  AGENT_KEY_MIN_LENGTH,
  AGENT_LIMITS,
  agentAiAllowed,
  agentDenyRule,
  agentKeyLocked,
  agentKeyMatches,
  agentRequestAllowed,
  bearerToken,
  createAgentKeyAuth,
  denyRuleMatches,
  isPaidAiRequest,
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
// The owner gave the key his own access (2026-12-15). Kept: signing in or out,
// sessions and passwords, and the wall screen's pairing, routes and exit PIN.
const denied = (method: string, url: string) => agentDenyRule(method, url) !== null;
for (const [method, url] of [
  ["POST", "/auth/change-password"], ["POST", "/auth/sign-in"], ["POST", "/auth/sign-out"], ["POST", "/auth/sign-up"],
  ["GET", "/auth/session"], ["POST", "/auth/password-setup/complete"], ["POST", "/auth/password-setup/validate"],
  ["POST", "/admin/users/user_1/password-link"], ["POST", "/admin/users/hh_owner/password-link/"],
  ["POST", "/admin/users/a%2Fb/password-link"],
  ["GET", "/kiosk/summary"], ["POST", "/kiosk/pair"], ["POST", "/kiosk/exit-pin"], ["POST", "/kiosk/stars"],
  ["POST", "/household/kiosk-pair"], ["GET", "/household/kiosk-exit-pin"], ["PUT", "/household/kiosk-exit-pin"],
  ["DELETE", "/household/kiosk-exit-pin"],
  ["DELETE", "/household/kiosk-screens/abc"], ["PATCH", "/household/kiosk-screens/abc"],
  // A gym screen's unlock PIN and music rooms are a paired screen's settings too.
  ["PUT", "/household/kiosk-screens/abc/gym-pin"], ["DELETE", "/household/kiosk-screens/abc/gym-pin"],
  ["PUT", "/household/kiosk-screens/abc/music-rooms"], ["PUT", "/household/kiosk-screens/abc/gym-voice"],
  // However it's spelled, it's the same route to Express.
  ["GET", "/KIOSK/summary"], ["GET", "/kiosk/summary/"], ["GET", "//kiosk//summary"],
  ["GET", "/%6Biosk/summary"], ["POST", "/Auth/Change-Password/"], ["POST", "/auth/sign-out?x=1"],
  ["HEAD", "/auth/session"], ["GET", "/%E0%A4%A"], ["POST", "/Admin/Users/X/Password-Link"],
  // Owner: Harper must not change thermostats (2026-12-15), setpoints or "back to the schedule".
  ["POST", "/thermostats/change"], ["POST", "/Thermostats/Change/"], ["POST", "/thermostats/%63hange"], ["PUT", "/thermostats/change"],
]) {
  assert.ok(denied(method, url), `${method} ${url} should be refused`);
}
for (const [method, url] of [
  ["GET", "/me"], ["GET", "/family-members"], ["GET", "/workouts"], ["POST", "/workouts"],
  ["PUT", "/workout-sessions/by-external-id/abc"], ["POST", "/maintenance-tasks/3/complete"],
  ["DELETE", "/todo-items/9"], ["GET", "/agent/changes"], ["GET", "/spotify/player"],
  ["GET", "/household/members/merge-preview"], ["GET", "/kiosk-ish"], ["GET", "/authors"],
  ["GET", "/properties"], ["PUT", "/properties/2"], ["GET", "/thermostats"], ["GET", "/aisles"],
  // Opened 2026-12-15.
  ["POST", "/ring/view"], ["POST", "/ring/still"], ["PUT", "/ring/cameras/abc"], ["GET", "/ring/events"],
  ["POST", "/ring/connection"], ["GET", "/thermostats"], ["POST", "/ai/chat"], ["GET", "/ai/memories"],
  ["POST", "/ai/workout-week-plan"], ["DELETE", "/properties/2"], ["GET", "/babysitter"], ["PUT", "/babysitter"],
  ["PUT", "/babysitter/tonight"], ["PUT", "/babysitter/shown"],
  ["PUT", "/admin/users/user_1"], ["GET", "/admin/users"], ["PUT", "/admin/join-requests/4"],
  ["POST", "/admin/users/user_1/new-parent"], ["POST", "/admin/family-members/merge-adults"],
  ["POST", "/me/household-invites"], ["POST", "/me/join-request"], ["PATCH", "/me/family-profile"],
  ["POST", "/onboarding"], ["POST", "/household/members/merge"], ["PUT", "/family-members/2"],
  ["DELETE", "/family-members/2"], ["POST", "/spotify/player/token"], ["POST", "/sonos-relay"],
  ["DELETE", "/spotify/connection"], ["POST", "/fantasy/account/sign-in"], ["PUT", "/household/wake-voices/2"],
  ["GET", "/workout-health"], ["PUT", "/workout-reminder"], ["POST", "/workout-reminders/3/answer"],
  ["PUT", "/parent-alerts"], ["POST", "/web-push/subscriptions"], ["POST", "/push-tokens"],
  ["GET", "/household/kiosk-screens"], ["PUT", "/household/kiosk-voice"], ["GET", "/admin/users/x/password-links"],
  ["GET", "/household/kiosk-screens/music-rooms"],
  // Homie's style (Calm / Hype), an ordinary household voice setting like the one above.
  ["PUT", "/household/kiosk-voice/style"],
]) {
  assert.ok(!denied(method, url), `${method} ${url} should be allowed`);
}

// Every route in src/routes that's about sign-in, access, the wall screen or
// tokens must be refused, or be listed here on purpose with why it's fine.
const SENSITIVE = /auth|admin|invite|join|password|credential|session|pin|pair|token|role|relay|merge|approv|onboard|account|sign|login|connection|^\/kiosk|kiosk-(pair|exit|screen)|member|setup|push|^\/me(\/|$)|^\/ai(\/|$)|^\/ring|thermostats\/change|babysitter|wake-voices|workout-(health|reminder)|parent-alerts|voice-learned|^\/properties\/:id$/i;
const OWNER = "allowed: owner gave Harper owner access 2026-12-15";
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
  "PUT /properties/:id": "editing a home, allowed since the key began (only DELETE was opened 2026-12-15)",
  "GET /household/kiosk-screens": "read only list of paired screens; changing or removing one is denied",
  "GET /household/kiosk-screens/music-rooms": "read only list of the household's Sonos rooms to tick for a gym screen; saving them is denied",
  "POST /relay/pair": "the Sonos relay device's own Bearer token: the key's middleware never handles /relay",
  "POST /relay/poll": "the Sonos relay device's own Bearer token",
  "POST /relay/state": "the Sonos relay device's own Bearer token",
  "POST /relay/printer": "the Sonos relay device's own Bearer token",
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
  "POST /wallet-buckets/:memberId/split": "kids' Spend, Invest and Give (a record only)",
  "POST /wallet-buckets/:memberId/invest-to-spend": "kids' Spend, Invest and Give (a record only)",
  "POST /wallet-buckets/:memberId/invest-to-give": "kids' Spend, Invest and Give (a record only)",
  "POST /wallet-buckets/:memberId/donate": "kids' Spend, Invest and Give (a record only)",
  "POST /wallet-buckets/:memberId/move-from-spend": "kids' Spend, Invest and Give (a record only)",
  "POST /invest-requests/:id/approve": "a parent approving a kid's ask to move Invest money to Spend (a record only, like other wallet routes)",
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
  "PUT /babysitter/tonight": "tonight's sitter check-in notes, as a parent sets them in the app (AJ, 2026-12-15); the wall screen only reads them",
  "PUT /home-today/:memberId": "a kid staying home from school today, as a parent sets it in Kids or Calendar → Leaving (owner, 2026-12-22); the wall screen and voice only read it",
  // What Homie learned at the wall screen (Settings → Voice; PR #288, project manager's decision on record 2026-12-23).
  "GET /household/voice-learned": "acts as the owner; read and delete only (Settings → Voice → What Homie learned)",
  "DELETE /household/voice-learned/:id": "acts as the owner; read and delete only (Settings → Voice → What Homie learned)",
  "DELETE /household/voice-learned": "acts as the owner; read and delete only (Settings → Voice → What Homie learned)",
  // The parents' logged weights (migration 0156): read only, the owner's decision (2026-12-24).
  "GET /workout-sessions/:id/weights": "owner (2026-12-24): Harper may read both parents' logged weights, never add, change or delete one",
};
// Opened 2026-12-15: everything that was on the deny list before and isn't kept.
const OPENED = [
  /^\/admin\/(?!users\/[^/]+\/password-link$)/, /^\/me\//, /^\/onboarding$/, /^\/household\/wake-voices/,
  /^\/household\/members\/merge$/, /^\/family-members/, /^\/sonos-relay/, /^\/spotify\/player\/token$/,
  /^\/push-tokens/, /^\/web-push/, /\/connection(\/|$)/, /^\/fantasy\/account/, /^\/ring/,
  /^\/ai(\/|$)/, /^\/properties\/:id$/, /^\/babysitter/, /^\/workout-health$/,
  /^\/workout-reminders?(\/|$)/, /^\/parent-alerts$/,
];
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
const classified: Record<string, string> = {};
let sensitiveSeen = 0;
let openedSeen = 0;
for (const name of routes) {
  const [method, route] = name.split(" ");
  if (method === "ALL") assert.fail(`${name}: router.all isn't classified`);
  if (!SENSITIVE.test(route)) continue;
  sensitiveSeen += 1;
  const probe = route.replace(/:[A-Za-z]+/g, "x");
  const why = ALLOWED_SENSITIVE[name] ?? (OPENED.some(re => re.test(route)) ? OWNER : undefined);
  if (why) {
    if (why === OWNER) openedSeen += 1;
    classified[name] = why;
    assert.ok(!denied(method, probe), `${name} is listed as allowed but the deny list refuses it`);
    continue;
  }
  assert.ok(denied(method, probe),
    `${name} looks like sign-in, access, the wall screen or a token. Add it to AGENT_DENY_LIST in lib/agentAuth.ts, or to ALLOWED_SENSITIVE here with why the key may use it.`);
  classified[name] = "denied";
}
assert.ok(sensitiveSeen > 100, `only ${sensitiveSeen} sensitive routes`);
assert.ok(openedSeen > 60, `only ${openedSeen} routes opened for the owner's access`);
if (process.env.AGENT_AUTH_LIST === "1") {
  for (const name of Object.keys(classified).sort()) console.log(`${classified[name] === "denied" ? "DENIED " : "allowed"}  ${name}  (${classified[name]})`);
}
// Allowed on the owner's word even where the pattern above doesn't flag them.
// Kids' Hatch lights (2026-12-15): whose light and changing alarms, as the owner can in Kids → Alarms.
for (const name of ["PUT /hatch/lights/:deviceId/owner", "PATCH /hatch/lights/:deviceId/alarms/:alarmId"]) {
  ALLOWED_SENSITIVE[name] = "owner: Harper has owner access (Kids → Alarms; parents only, never the wall screen or voice)";
}
for (const name of ["GET /household/anniversary", "PUT /household/anniversary", "PUT /babysitter/tonight", "PUT /hatch/lights/:deviceId/owner", "PATCH /hatch/lights/:deviceId/alarms/:alarmId", "PUT /home-today/:memberId",
  "GET /household/voice-learned", "DELETE /household/voice-learned/:id", "DELETE /household/voice-learned"]) {
  assert.ok(routes.has(name), `${name} not found`);
  assert.ok(ALLOWED_SENSITIVE[name] && !denied(name.split(" ")[0], name.split(" ")[1]), `${name} should be open to the key`);
}
// Kids' gym workouts (owner, 2026-12-24: Harper loads the kids' workouts at 6 AM; lib/gymKidWorkoutsApi.ts). Not
// sign-in, access, the wall screen or a token: the same as a parent's Kids → Routines → Gym workout in the app, gym
// workouts only, stars within what a parent sets, writes for parents and the key only.
const GYM_KID_ROUTES: Record<string, string> = {
  "GET /gym-kid-workouts": "read kids' gym workouts, as the family can in Kids → Routines",
  "POST /gym-kid-workouts": "a parent's add, as in Kids → Routines (gym only)",
  "GET /gym-kid-workouts/progress": "read the kids' gym workouts done, stars and scores by day, as a parent can (owner, 2026-12-29)",
  "GET /gym-kid-workouts/:id": "read one kid's gym workout",
  "PUT /gym-kid-workouts/:id": "a parent's change, as in Kids → Routines (gym only)",
  "DELETE /gym-kid-workouts/:id": "a parent's delete, as in Kids → Routines (gym only)",
  "GET /gym-kid-workouts/by-external-id/:externalId": "the assistant's own id, as for its workouts",
  "PUT /gym-kid-workouts/by-external-id/:externalId": "the assistant's daily load without duplicates, as PUT /workout-sessions/by-external-id",
  "DELETE /gym-kid-workouts/by-external-id/:externalId": "the assistant removing its own workout",
};
for (const [name, why] of Object.entries(GYM_KID_ROUTES)) {
  assert.ok(routes.has(name), `${name} not found`);
  assert.ok(why && !denied(name.split(" ")[0], name.split(" ")[1].replace(/:[A-Za-z]+/g, "x")), `${name} should be open to the key (${why})`);
  assert.ok(documentedRoutes().includes(name), `${name} is in /api/agent/docs`);
}
assert.deepEqual([...routes].filter(name => / \/gym-kid-workouts/.test(name)).sort(), Object.keys(GYM_KID_ROUTES).sort(), "every kids' gym route is classified here");

// Pregame shows (owner, 2026-12-26: "Harper could add the games in"; routes/gameShows.ts). Words for the wall
// screen to read aloud at a game, moderated and capped; the same as a parent's own, and nothing about the screen itself.
const GAME_SHOW_ROUTES: Record<string, string> = {
  "GET /game-shows": "read the shows it wrote",
  "GET /game-shows/:id": "read one show",
  "PUT /game-shows/:id": "add or replace a game's show under its own id",
  "DELETE /game-shows/:id": "remove a show",
};
for (const [name, why] of Object.entries(GAME_SHOW_ROUTES)) {
  assert.ok(why && !denied(name.split(" ")[0], name.split(" ")[1].replace(/:[A-Za-z]+/g, "x")), `${name} should be open to the key (${why})`);
  assert.ok(documentedRoutes().includes(name), `${name} is in /api/agent/docs`);
}
assert.deepEqual([...routes].filter(name => / \/game-shows/.test(name)).sort(), Object.keys(GAME_SHOW_ROUTES).sort(), "every pregame show route is classified here");

// News for the wall screen's family news (owner, 2026-12-27: "Harper could do this"; routes/newsItems.ts): the same.
const NEWS_ITEM_ROUTES: Record<string, string> = {
  "GET /news-items": "read the items it sent",
  "GET /news-items/:id": "read one item",
  "PUT /news-items/:id": "add or replace an item under its own id",
  "DELETE /news-items/:id": "remove an item",
};
for (const [name, why] of Object.entries(NEWS_ITEM_ROUTES)) {
  assert.ok(why && !denied(name.split(" ")[0], name.split(" ")[1].replace(/:[A-Za-z]+/g, "x")), `${name} should be open to the key (${why})`);
  assert.ok(documentedRoutes().includes(name), `${name} is in /api/agent/docs`);
}
assert.deepEqual([...routes].filter(name => / \/news-items/.test(name)).sort(), Object.keys(NEWS_ITEM_ROUTES).sort(), "every news item route is classified here");
assert.ok(denied("GET", "/kiosk/news"), "the screen's own read stays the screen's");

// Saved cartoon shows (routes/savedShows.ts, routes/sharedShow.ts): the key watches and tidies like the owner, but a
// link that lets anyone hear the kids' names and plans is a parent's to make or end.
const SAVED_SHOW_ROUTES: Record<string, string> = {
  "GET /saved-shows": "list the shows kept for two weeks",
  "GET /saved-shows/:id": "read one show's words and timing",
  "GET /saved-shows/:id/sound": "read one show's sound",
  "DELETE /saved-shows/:id": "delete one show",
  "POST /shared-show": "no sign-in: needs a share link's token, and the key can't get one",
  "POST /shared-show/sound": "the same",
};
const SAVED_SHOW_REFUSED = ["POST /saved-shows/:id/share", "DELETE /saved-shows/:id/share"];
for (const [name, why] of Object.entries(SAVED_SHOW_ROUTES)) assert.ok(why && !denied(name.split(" ")[0], name.split(" ")[1].replace(/:[A-Za-z]+/g, "3")), `${name} should be open to the key (${why})`);
for (const name of SAVED_SHOW_REFUSED) for (const path of ["/saved-shows/3/share", "/saved-shows/3/share/", "/SAVED-SHOWS/3/Share", "/saved-shows//3/share", "/saved-shows/3/%73hare"]) assert.ok(denied(name.split(" ")[0], path), `${name} as ${path}`);
assert.deepEqual([...routes].filter(name => / \/(saved-shows|shared-show)/.test(name)).sort(), [...Object.keys(SAVED_SHOW_ROUTES), ...SAVED_SHOW_REFUSED].sort(), "every saved show route is classified here");
assert.ok(denied("POST", "/kiosk/shows/played"), "the screen's own");

// Every wall-screen route is refused, by name, and so is every sign-in route.
for (const name of routes) {
  const [method, route] = name.split(" ");
  if (route.startsWith("/kiosk") || route.startsWith("/auth/")) assert.ok(denied(method, route), name);
  if (route.endsWith("/password-link")) assert.ok(denied(method, route.replace(/:[A-Za-z]+/g, "x")), name);
}
// Owner (2026-12-15): Harper must not change thermostats. Every route that can
// (today only POST /thermostats/change; it also does "back to the schedule")
// stays refused, and the rule can't be dropped from the list.
assert.ok(routes.has("POST /thermostats/change"), "the thermostat change route moved: keep it refused for the key");
for (const name of routes) {
  const [method, route] = name.split(" ");
  if (/^\/thermostats\/change/.test(route)) assert.ok(denied(method, route), `${name}: owner says Harper must not change thermostats`);
}
assert.ok(AGENT_DENY_LIST.some(rule => rule.path === "/thermostats/change" && !rule.methods), "the thermostat rule covers every method");
// Owner (2026-12-24): the key reads the parents' logged weights but never writes one. /workout-weights is read
// only; a write route added anywhere with "weights" in it fails the loop below until it is refused.
assert.ok(routes.has("GET /workout-weights") && routes.has("GET /workout-sessions/:id/weights") && routes.has("PUT /workout-sessions/:id/weights"), "the weights routes moved");
for (const url of ["/workout-weights", "/workout-sessions/7/weights"]) assert.ok(!denied("GET", url), `GET ${url}: the key may read weights`);
for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
  for (const url of ["/workout-sessions/7/weights", "/WORKOUT-SESSIONS/7/weights/"]) {
    assert.ok(denied(method, url), `${method} ${url}: the key never writes a weight`);
  }
}
for (const name of routes) {
  const [method, route] = name.split(" ");
  if (method !== "GET" && /weights/.test(route) && !route.startsWith("/kiosk")) assert.ok(denied(method, route.replace(/:[A-Za-z]+/g, "x")), `${name}: the key never writes a weight`);
}
// Unchanged by it: Health and the reminder stay as they were.
for (const [method, url] of [["GET", "/workout-health"], ["PUT", "/workout-reminder"]]) assert.ok(!denied(method, url), `${method} ${url} unchanged`);
assert.ok(!denied("GET", "/thermostats"), "reading thermostats stays open");
// Each deny rule still matches at least one real route (none left stale).
for (const rule of AGENT_DENY_LIST) {
  const hit = [...routes].some(name => {
    const [method, route] = name.split(" ");
    return denyRuleMatches(rule, method, route.toLowerCase().replace(/:[a-z]+/g, "x"));
  });
  assert.ok(hit, `deny rule ${rule.path} matches no route`);
}

// The docs list only routes that exist.
for (const name of documentedRoutes()) {
  assert.ok(routes.has(name), `/api/agent/docs lists ${name}, which no router has`);
  const [method, route] = name.split(" ");
  assert.ok(!denied(method, route.replace(/:[A-Za-z]+/g, "x")), `/api/agent/docs lists ${name}, which the key can't use`);
}

// Paid AI calls: every POST under /ai, and only those.
assert.equal(isPaidAiRequest("POST", "/ai/chat"), true);
assert.equal(isPaidAiRequest("POST", "/ai/workout-week-plan"), true);
assert.equal(isPaidAiRequest("GET", "/ai/chat/history"), false);
// A home check's two model steps spend the same budget; its other routes don't.
assert.equal(isPaidAiRequest("POST", "/home-checks/7/questions"), true);
assert.equal(isPaidAiRequest("POST", "/home-checks/7/review"), true);
assert.equal(isPaidAiRequest("POST", "/home-checks/7/photos"), false);
assert.equal(isPaidAiRequest("GET", "/home-checks/7"), false);
assert.equal(isPaidAiRequest("POST", "/home-check-plans/7/make"), true);
assert.equal(isPaidAiRequest("POST", "/home-check-plans/7/frames"), false);
assert.equal(isPaidAiRequest("POST", "/home-check-plans/7/film"), false);
assert.equal(isPaidAiRequest("DELETE", "/ai/memories/3"), false);
assert.equal(isPaidAiRequest("POST", "/aisles"), false);
assert.equal(isPaidAiRequest("POST", "/workout-coach/conversations"), true, "the workout coach calls a model too");
assert.equal(isPaidAiRequest("GET", "/workout-coach/conversations"), false);
// Paid model calls outside /ai with no cap of their own must be in the key's
// budget (PAID_OUTSIDE_AI in lib/agentAuth.ts). Checked by hand on
// 2026-12-15: the workout coach was the only one; the rest have their own
// per-household caps (grocery estimate and receipts, recipes auto-tag and
// short steps, the speech sample, calendar sorting and people).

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
for (let i = 0; i < AGENT_AI_LIMITS.perMinute; i += 1) assert.equal(agentAiAllowed(t0), true);
assert.equal(agentAiAllowed(t0), false, "6 paid AI calls a minute");
let at = t0;
for (let used = AGENT_AI_LIMITS.perMinute; used < AGENT_AI_LIMITS.perDay; used += 1) {
  if ((used % AGENT_AI_LIMITS.perMinute) === 0) at += 60_000;
  assert.equal(agentAiAllowed(at), true);
}
assert.equal(agentAiAllowed(at + 60_000), false, "60 paid AI calls a day");
assert.equal(agentAiAllowed(t0 + 24 * 60 * 60_000 + 1), true, "the next day");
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
result = await run(on, "POST", "/admin/users/user_owner/password-link", `Bearer ${KEY}`);
assert.equal(result.res.statusCode, 403, "no password link for anyone, the owner included");
result = await run(on, "POST", "/thermostats/change", `Bearer ${KEY}`);
assert.equal(result.res.statusCode, 403, "owner: Harper must not change thermostats");
result = await run(on, "POST", "/ring/view", `Bearer ${KEY}`);
assert.equal(result.passed, true, "cameras: opened 2026-12-15");
// Paid AI calls stop at the key's own budget; reads under /ai don't count.
resetAgentLimits();
for (let i = 0; i < AGENT_AI_LIMITS.perMinute; i += 1) assert.equal((await run(on, "POST", "/ai/chat", `Bearer ${KEY}`)).passed, true);
result = await run(on, "POST", "/ai/chat", `Bearer ${KEY}`);
assert.equal(result.res.statusCode, 429);
assert.equal(result.res.headers["Retry-After"], "60");
assert.equal((await run(on, "GET", "/ai/chat/history", `Bearer ${KEY}`)).passed, true);
assert.equal((await run(on, "POST", "/ai/chat")).passed, true, "the owner's own cookie isn't limited by the key's budget");
resetAgentLimits();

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

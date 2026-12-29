import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createKioskCookieValue, legacyScreenId, readKioskCookie } from "../src/lib/kioskAccess";
import { nextScreenName } from "../src/lib/kioskScreenNames";

// New screens never reuse a listed screen's name (the survey found several "Screen 9"s).
assert.equal(nextScreenName([]), "Wall screen");
assert.equal(nextScreenName(["Wall screen"]), "Screen 2");
assert.equal(nextScreenName(["Wall screen", "Screen 2", "Screen 3"]), "Screen 4");
// A removed "Screen 2" left a gap: fill it rather than repeat "Screen 4".
assert.equal(nextScreenName(["Wall screen", "Screen 3", "Screen 4"]), "Screen 2");
// The first one renamed: "Wall screen" is free again.
assert.equal(nextScreenName(["Kitchen", "Screen 2"]), "Wall screen");
// Case and spacing don't make a different name.
assert.equal(nextScreenName(["wall  SCREEN", " screen 2 "]), "Screen 3");

const key = "a-pairing-key-of-16+";
const otherKey = "another-pairing-key!";
const now = 1_800_000_000_000;

// Old cookies (before screens had ids) still pair, as the home screen.
const legacy = createKioskCookieValue(key, null, now);
assert.deepEqual(readKioskCookie(key, legacy, now), { screenId: null });
// A screen's cookie carries its id, signed.
const screenId = "AbCdEfGhIjKlMnOpQrStUvWx";
const screen = createKioskCookieValue(key, screenId, now);
assert.deepEqual(readKioskCookie(key, screen, now), { screenId });
// Changing the key un-pairs every screen, old and new.
assert.equal(readKioskCookie(otherKey, legacy, now), null);
assert.equal(readKioskCookie(otherKey, screen, now), null);
// Expired.
assert.equal(readKioskCookie(key, screen, now + 366 * 24 * 60 * 60 * 1000), null);
// Swapping the id (to become another screen) breaks the signature.
const [, , expiry, signature] = screen.split(".");
assert.equal(readKioskCookie(key, `s.ZZZZZZZZZZZZZZZZZZZZZZZZ.${expiry}.${signature}`, now), null);
// A screen signature can't be passed off as an old cookie or the other way round.
assert.equal(readKioskCookie(key, `${expiry}.${signature}`, now), null);
const [legacyExpiry, legacySignature] = legacy.split(".");
assert.equal(readKioskCookie(key, `s.${screenId}.${legacyExpiry}.${legacySignature}`, now), null);
// Junk.
for (const junk of [undefined, "", "x", "s.short.1.2", `s.${screenId}.${expiry}`, `${screen}.extra`, `s.bad/id!!!!!!!!!!!!!.${expiry}.${signature}`]) {
  assert.equal(readKioskCookie(key, junk, now), null, String(junk));
}
assert.throws(() => createKioskCookieValue(key, "no/good", now));

// Every wall-screen route goes through a role check. Home routes use
// requireKioskPairing (home only); only the routes listed here may use another.
const routesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/routes");
const OTHER_GATES: Record<string, string> = {
  "GET /kiosk/screen": "requireAnyKioskScreen",
  "POST /kiosk/client-error": "requireAnyKioskScreen",
  "GET /kiosk/workout/today": "requireWorkoutScreen",
  "POST /kiosk/workout/:id/complete": "requireWorkoutScreen",
  "POST /kiosk/workout/:id/reopen": "requireWorkoutScreen",
  "POST /kiosk/workout/:id/sections/:section": "requireWorkoutScreen",
  "POST /kiosk/workout/:id/exercises/:exerciseId/weights": "requireWorkoutScreen",
  // The gym screen's lock, look and music (routes/kioskGym.ts).
  "GET /kiosk/gym/lock": "requireWorkoutScreen",
  "POST /kiosk/gym/unlock": "requireWorkoutScreen",
  "POST /kiosk/gym/lock": "requireWorkoutScreen",
  "POST /kiosk/gym/still-here": "requireWorkoutScreen",
  "GET /kiosk/gym/photo": "requireWorkoutScreen",
  "GET /kiosk/gym/weather": "requireWorkoutScreen",
  "GET /kiosk/gym/avatars": "requireWorkoutScreen",
  "GET /kiosk/gym/avatars/:memberId": "requireWorkoutScreen",
  "GET /kiosk/gym/music": "requireWorkoutScreen",
  "GET /kiosk/gym/music/search": "requireWorkoutScreen",
  "POST /kiosk/gym/music/:action": "requireWorkoutScreen",
  // The gym screen's voice: kids' congratulations only (routes/kioskGymSpeech.ts).
  "GET /kiosk/gym/voice/speech": "requireWorkoutScreen",
  "POST /kiosk/gym/voice/speak-check": "requireWorkoutScreen",
  "POST /kiosk/gym/voice/speak-stream": "requireWorkoutScreen",
  // Kids' workouts on the gym screen (routes/kioskGymKids.ts): kitchen routines never answer here.
  "GET /kiosk/gym/kids": "requireWorkoutScreen",
  "POST /kiosk/gym/kids/:id/sets/:set": "requireWorkoutScreen",
  "POST /kiosk/gym/kids/:id/exercises/:step/score": "requireWorkoutScreen",
  "POST /kiosk/gym/kids/scores/:id/undo": "requireWorkoutScreen",
};
// The gym screen's PIN guards its workouts (lib/gymScreen.ts): every
// workout-screen route needs the screen unlocked, except these, which are
// open to anyone at the screen: the lock itself, the wall background photo,
// the music (AJ, 2026-12-23: "Music should be fully open") and the kids'
// workouts (AJ, 2026-12-24: kids use the screen on their own; they read and
// mark only kids' gym routines, never a parent's workout or photo). A new gym
// route is behind the lock unless it's added here.
const OPEN_GYM_ROUTES: Record<string, string | null> = {
  "GET /kiosk/gym/lock": null,
  "POST /kiosk/gym/unlock": null,
  "POST /kiosk/gym/lock": null,
  "GET /kiosk/gym/photo": null,
  "GET /kiosk/gym/weather": null,
  // The music reads the screen's own room (withGymSettings), never the lock.
  "GET /kiosk/gym/music": "withGymSettings",
  "GET /kiosk/gym/music/search": null,
  "POST /kiosk/gym/music/:action": "withGymSettings",
  // A kid's congratulations, said in the gym's voice while the workouts may be locked
  // (kids use the screen on their own; owner, 2026-12-24). It shows nothing, and only
  // cheer shapes naming the household's children are ever said.
  "GET /kiosk/gym/voice/speech": null,
  "POST /kiosk/gym/voice/speak-check": null,
  "POST /kiosk/gym/voice/speak-stream": null,
  "GET /kiosk/gym/kids": null,
  "POST /kiosk/gym/kids/:id/sets/:set": null,
  "POST /kiosk/gym/kids/:id/exercises/:step/score": null,
  "POST /kiosk/gym/kids/scores/:id/undo": null,
};
const UNGATED = new Set(["POST /kiosk/pair"]);
let seen = 0;
let workoutRoutes = 0;
for (const file of readdirSync(routesDir).filter(name => name.endsWith(".ts"))) {
  const source = readFileSync(path.join(routesDir, file), "utf8");
  for (const match of source.matchAll(/router\.(get|post|put|patch|delete|use)\(\s*"([^"]+)"\s*,\s*([A-Za-z]+)?(?:\s*,\s*([A-Za-z]+))?/g)) {
    const [, method, route, gate, second] = match;
    if (!route.startsWith("/kiosk")) continue;
    seen += 1;
    const name = `${method.toUpperCase()} ${route}`;
    if (UNGATED.has(name)) continue;
    assert.equal(gate, OTHER_GATES[name] ?? "requireKioskPairing", `${file}: ${name} uses ${gate}`);
    if (gate === "requireWorkoutScreen") {
      if (name in OPEN_GYM_ROUTES) {
        // `async` is the handler itself, not a middleware.
        const middleware = second && second !== "async" ? second : null;
        assert.equal(middleware, OPEN_GYM_ROUTES[name], `${file}: ${name} is open while locked, with only its listed middleware`);
      } else {
        workoutRoutes += 1;
        assert.equal(second, "requireGymUnlocked", `${file}: ${name} must check the gym screen's lock`);
      }
    }
  }
}
assert.ok(seen > 40, `found only ${seen} kiosk routes`);
assert.ok(workoutRoutes >= 6, `found only ${workoutRoutes} unlocked-only workout routes`);
// requireGymUnlocked is only ever used after requireWorkoutScreen (it needs the screen's id).
for (const file of readdirSync(routesDir).filter(name => name.endsWith(".ts"))) {
  const source = readFileSync(path.join(routesDir, file), "utf8");
  for (const match of source.matchAll(/router\.\w+\(\s*"[^"]+"\s*,\s*((?:[A-Za-z]+\s*,\s*)*)requireGymUnlocked\b/g)) {
    assert.equal(match[1].replace(/[\s,]+$/, ""), "requireWorkoutScreen", `${file}: requireGymUnlocked after ${match[1]}`);
  }
}
// Sockets aren't Express routes, so the check above can't see them. Anything
// anywhere in src/ that takes WebSocket upgrades is listed here, and the one
// under /api/kiosk checks the screen with kioskScopeFor, home only, before
// accepting.
{
  const srcDir = path.join(routesDir, "..");
  const files = (readdirSync(srcDir, { recursive: true }) as string[]).filter(name => /\.(ts|tsx|mts|js|mjs)$/.test(name)).map(name => name.split(path.sep).join("/")).sort();
  const read = (file: string) => readFileSync(path.join(srcDir, file), "utf8");
  const upgradeListeners = files.filter(file => /\b(?:on|once|addListener|prependListener|prependOnceListener)\(\s*["'`]upgrade["'`]/.test(read(file)));
  assert.deepEqual(upgradeListeners, ["routes/kioskLiveTranscribe.ts"], "a new socket needs its role check added here");
  // A WebSocketServer given the HTTP server would take upgrades itself, past the check.
  const socketServers = files.filter(file => /new\s+WebSocketServer\s*\(/.test(read(file)));
  assert.deepEqual(socketServers, ["routes/kioskLiveTranscribe.ts"], "a new WebSocketServer needs checking here");
  const live = read("routes/kioskLiveTranscribe.ts");
  assert.match(live, /new\s+WebSocketServer\(\{\s*noServer:\s*true/, "upgrades come only through the checked handler");
  assert.match(live, /LIVE_PATH = "\/api\/kiosk\/voice\/live"/);
  assert.match(live, /kioskScopeFor\([^)]*,\s*HOME_SCREEN_ONLY\)/, "the live stream is for the home screen only");
  // The role check comes before the socket is accepted.
  assert.ok(live.indexOf("kioskScopeFor(") < live.indexOf("handleUpgrade("), "checked before the upgrade");
}

// No router mounts a whole /kiosk prefix without a gate.
for (const file of readdirSync(routesDir).filter(name => name.endsWith(".ts"))) {
  assert.ok(!/router\.use\(\s*"\/kiosk/.test(readFileSync(path.join(routesDir, file), "utf8")), file);
}

// An old cookie's derived screen id is stable, fits the table's id rule, and
// differs per cookie and per key.
{
  const a = legacyScreenId("k".repeat(20), "123.abc");
  assert.equal(a, legacyScreenId("k".repeat(20), "123.abc"));
  assert.match(a, /^[A-Za-z0-9_-]{16,64}$/);
  assert.notEqual(a, legacyScreenId("k".repeat(20), "124.abc"));
  assert.notEqual(a, legacyScreenId("j".repeat(20), "123.abc"));
}

console.log("kiosk screens tests passed");

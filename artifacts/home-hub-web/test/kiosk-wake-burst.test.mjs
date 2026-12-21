// The "woke too often" pause counts only false wakes (src/lib/kioskWakeBurst.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ANY_WAKE_BURST, VOICE_WAKES_OFF_MS, VOICE_WAKE_BURST, keepWakePause, onFalseWake, pauseLeftMs, resetWakeBurst, voicesOffDue, wakeHeard, wakePauseDue, wakePausedUntil, wakeTurnWas } from "../src/lib/kioskWakeBurst.ts";

const MIN = 60_000;
const WINDOW = 10 * MIN;
// Run wakes through the same steps KioskWake and KioskVoice take; return when (if) it paused.
function run(turns, limit) {
  resetWakeBurst();
  let pausedAt = null;
  let now = 0;
  const stop = onFalseWake(() => { if (pausedAt === null && wakePauseDue(limit, WINDOW, now)) pausedAt = now; });
  for (const [gapMs, outcome] of turns) {
    now += gapMs;
    if (pausedAt !== null) break;
    wakeHeard(now);
    // The backstop, checked on every wake (KioskWake).
    if (wakePauseDue(Number.POSITIVE_INFINITY, WINDOW, now)) { pausedAt = now; break; }
    if (outcome) wakeTurnWas(outcome);
  }
  stop();
  return pausedAt;
}

// A family really talking to Homie: a wake a minute for an hour, all real. Never paused (before, the 4th or 6th did it).
assert.equal(run(Array.from({ length: 60 }, () => [MIN, "real"]), 4), null);
assert.equal(run(Array.from({ length: 60 }, () => [MIN, "real"]), 6), null);
// Real use with the odd false wake (a kid says the name and wanders off): still never.
assert.equal(run(Array.from({ length: 60 }, (_, i) => [MIN, i % 5 === 0 ? "false" : "real"]), 4), null);

// A TV: false wakes a minute apart. Sensitivity 10 pauses on the 6th, Eager on the 4th.
assert.equal(run(Array.from({ length: 10 }, () => [MIN, "false"]), 6), 6 * MIN);
assert.equal(run(Array.from({ length: 10 }, () => [MIN, "false"]), 4), 4 * MIN);

// A TV whose words sometimes get answered still trips it: answered wakes don't wipe the false ones.
const mixed = [[MIN, "false"], [MIN, "false"], [MIN, "real"], [MIN, "false"], [MIN, "real"], [MIN, "false"]];
assert.equal(run(mixed, 4), 6 * MIN, "four false wakes among answered ones: paused");
// The backstop: wakes every 15 s, all answered, pause on the 20th.
assert.equal(run(Array.from({ length: 40 }, () => [15_000, "real"]), 4), ANY_WAKE_BURST * 15_000);

// False wakes spread out more than the window apart never add up.
assert.equal(run(Array.from({ length: 10 }, () => [4 * MIN, "false"]), 4), null);

// A wake whose turn never reported (a request that failed) counts as neither.
assert.equal(run([[MIN, "false"], [MIN, null], [MIN, "false"], [MIN, null], [MIN, "false"]], 4), null);

// Only the latest wake's first report counts; follow-up turns can't flip it.
resetWakeBurst();
wakeHeard(0);
assert.equal(wakeTurnWas("real"), true);
assert.equal(wakeTurnWas("false"), false);

// ---- 2026-12-21, 14:32-14:46 UTC: 14 wakes in 13 minutes (13 by taught voices) and no pause ----
// Four reached the server and weren't understood; the rest were closed by hand, which used to report nothing.
const clock = text => { const [h, m, s] = text.split(":").map(Number); return ((h * 60 + m) * 60 + s) * 1000; };
const MORNING = [
  ["14:32:26", "false"], ["14:34:26", "closed"], ["14:35:33", "closed"], ["14:35:54", "closed"], ["14:36:12", "closed"], ["14:42:41", "false"], ["14:43:42", "closed"],
  ["14:44:06", "closed"], ["14:44:16", "closed"], ["14:44:42", "closed"], ["14:45:06", "false"], ["14:45:16", "closed"], ["14:45:19", "closed"], ["14:45:45", "false"],
];
/** When listening paused and when the taught voices stopped waking it, with a closed turn counted as given. */
function replay(closed, { voices }) {
  resetWakeBurst();
  let now = 0, pausedAt = null, voicesOffAt = null;
  const stop = onFalseWake(() => {
    if (voicesOffAt === null && voicesOffDue(WINDOW, now)) voicesOffAt = now;
    if (pausedAt === null && wakePauseDue(6, WINDOW, now)) pausedAt = now;
  });
  for (const [at, how] of MORNING) {
    now = clock(at);
    if (pausedAt !== null || voicesOffAt !== null) break;
    wakeHeard(now, voices);
    const outcome = how === "closed" ? closed : how;
    if (outcome) wakeTurnWas(outcome);
  }
  stop();
  return { pausedAt, voicesOffAt };
}
assert.deepEqual(replay(null, { voices: false }), { pausedAt: null, voicesOffAt: null }, "as it was: never paused");
assert.equal(replay("false", { voices: false }).pausedAt, clock("14:43:42"), "closed by hand counts: the ordinary pause comes at the 6th in 10 minutes");
assert.deepEqual(replay("false", { voices: true }), { pausedAt: null, voicesOffAt: clock("14:35:33") }, "and taught voices are off at the 3rd");

// A family really using taught voices, one wake in five coming to nothing: neither ever trips.
{
  resetWakeBurst();
  let tripped = false, now = 0;
  const stop = onFalseWake(() => { tripped ||= voicesOffDue(WINDOW, now) || wakePauseDue(4, WINDOW, now); });
  for (let i = 1; i <= 60; i++) { now = i * MIN; wakeHeard(now, true); wakeTurnWas(i % 5 === 0 ? "false" : "real"); }
  stop();
  assert.equal(tripped, false);
}
// Only the taught voices' own false wakes turn them off; the keyword listener's don't.
resetWakeBurst();
for (let i = 1; i <= VOICE_WAKE_BURST; i++) { wakeHeard(i * MIN, i !== 2); wakeTurnWas("false"); }
assert.equal(voicesOffDue(WINDOW, VOICE_WAKE_BURST * MIN), false);
wakeHeard(4 * MIN, true); wakeTurnWas("false");
assert.equal(voicesOffDue(WINDOW, 4 * MIN), true);

// ---- A reload forgets neither the wakes nor a pause ----
const store = new Map();
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, String(value)); }, removeItem: key => { store.delete(key); } };
const T = 1_800_000_000_000;
resetWakeBurst();
for (let i = 0; i < 3; i++) { wakeHeard(T + i * MIN, true); wakeTurnWas("false"); }
resetWakeBurst("reload");
for (let i = 3; i < 5; i++) { wakeHeard(T + i * MIN); wakeTurnWas("false"); }
assert.equal(wakePauseDue(6, WINDOW, T + 4 * MIN), false);
wakeHeard(T + 5 * MIN); wakeTurnWas("false");
assert.equal(wakePauseDue(6, WINDOW, T + 5 * MIN), true, "three before the reload and three after");
keepWakePause("all", T + 20 * MIN, T + 5 * MIN);
keepWakePause("voices", T + 5 * MIN + VOICE_WAKES_OFF_MS, T + 5 * MIN);
resetWakeBurst("reload");
assert.equal(wakePausedUntil("all", T + 6 * MIN), T + 20 * MIN, "still paused after the reload");
assert.equal(wakePausedUntil("voices", T + 6 * MIN), T + 5 * MIN + VOICE_WAKES_OFF_MS);
assert.equal(wakePausedUntil("all", T + 20 * MIN), 0, "and over on time");
// Nothing but times and fixed words is kept.
const [[key, text]] = [...store];
assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["pausedUntil", "voicesOffUntil", "wakes"]);
wakeHeard(T + 21 * MIN, true);
assert.deepEqual(Object.keys(JSON.parse(store.get(key)).wakes[0]).sort(), ["at", "outcome", "voice"]);

// Times are checked when read: a clock that was wrong, an old visit, or something else's text.
const reread = (value, now) => { store.set(key, typeof value === "string" ? value : JSON.stringify(value)); resetWakeBurst("reload"); return { all: wakePausedUntil("all", now), voices: wakePausedUntil("voices", now), due: wakePauseDue(1, WINDOW, now) }; };
const nothing = { all: 0, voices: 0, due: false };
assert.deepEqual(reread({ wakes: [], pausedUntil: T + 48 * 60 * MIN, voicesOffUntil: T + 61 * MIN }, T), nothing, "a pause longer than any it gives");
assert.deepEqual(reread({ wakes: [], pausedUntil: T - 1, voicesOffUntil: 5 }, T), nothing, "already over");
assert.deepEqual(reread({ wakes: [{ at: T + MIN, outcome: "false" }, { at: T - 2 * 60 * MIN, outcome: "false" }, { at: "soon", outcome: "false" }, { at: T, outcome: "x" }, null, 7], pausedUntil: "x" }, T), nothing, "wakes in the future, long past, or not wakes");
for (const junk of ["", "{", "null", "7", "[]", '{"wakes":{}}']) assert.deepEqual(reread(junk, T), nothing);
assert.equal(reread({ wakes: [{ at: T - MIN, outcome: "false" }] }, T).due, true, "and a good one counts");
globalThis.localStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
resetWakeBurst();
wakeHeard(T); wakeTurnWas("false");
assert.equal(wakePauseDue(1, WINDOW, T), true, "storage blocked: this page's memory still works");
delete globalThis.localStorage;

// The clock is set back a day while a page is open: neither its pauses nor its wakes last until it catches up.
resetWakeBurst();
for (let i = 0; i < 3; i++) { wakeHeard(T + i * MIN, true); wakeTurnWas("false"); }
keepWakePause("all", T + 17 * MIN, T + 2 * MIN);
keepWakePause("voices", T + 62 * MIN, T + 2 * MIN);
assert.equal(wakePausedUntil("all", T + 3 * MIN), T + 17 * MIN);
assert.equal(wakePausedUntil("voices", T + 3 * MIN), T + 62 * MIN);
const dayBack = T - 24 * 60 * MIN;
assert.equal(wakePausedUntil("all", dayBack), 0);
assert.equal(wakePausedUntil("voices", dayBack), 0);
assert.equal(voicesOffDue(WINDOW, dayBack), false);
assert.equal(wakePauseDue(1, WINDOW, dayBack), false);

// A pause kept over a reload that runs out before the page starts waiting for it is still lifted (at once), not forgotten.
assert.equal(pauseLeftMs(0, T), null, "no pause: nothing to wait for");
assert.equal(pauseLeftMs(T + 5 * MIN, T), 5 * MIN);
assert.equal(pauseLeftMs(T, T), 0);
assert.equal(pauseLeftMs(T - 1, T), 0, "over already: lift it now");

// ---- Every quiet end of a wake turn reports, closing by hand included ----
const voice = readFileSync(new URL("../src/components/kiosk/KioskVoice.tsx", import.meta.url), "utf8");
const close = voice.slice(voice.indexOf("const close = useCallback("), voice.indexOf("closeRef.current = close;"));
assert.ok(/if \(fromWake\.current && followUps\.current === 0 && open\) wakeTurnWas\("false"\);[\s\S]*cancelled\.current = true/.test(close), "closing Talk by hand reports the wake");
for (const [, before] of voice.matchAll(/([\s\S]{0,160})closeRef\.current\(\);/g)) assert.ok(/wakeTurn\(/.test(before), "a turn that ends quietly says how its wake went");
const hook = readFileSync(new URL("../src/components/kiosk/KioskWake.tsx", import.meta.url), "utf8");
assert.ok(/useState\(\(\) => wakePausedUntil\("all"\)\)/.test(hook) && /useState\(\(\) => wakePausedUntil\("voices"\)\)/.test(hook), "a pause is picked up again after a reload");
for (const [until, lift] of [["pausedUntil", "setPausedUntil(0)"], ["voicesOffUntil", "setVoicesOffUntil(0)"]]) {
  const effect = hook.slice(hook.indexOf(`const left = pauseLeftMs(${until});`));
  assert.ok(effect.startsWith("const left") && new RegExp(`^[^\\n]*\\n\\s*if \\(left === null\\) return;\\n[^\\n]*setTimeout\\(\\(\\) => ${lift.replace(/[()]/g, "\\$&")}, left\\)`).test(effect), `${until} is always lifted`);
}
console.log("kiosk wake burst checks passed");

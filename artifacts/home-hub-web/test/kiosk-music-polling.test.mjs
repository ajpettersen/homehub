// When the wall screens ask what's playing (src/components/kiosk/musicPolling.ts). The bug
// this guards (Dec 29, 2026): every 4 s, day and night, whoever was there, until Spotify
// asked HomeHub to slow down.
import assert from "node:assert/strict";
import { mock } from "node:test";

const listeners = new Map();
globalThis.document = {
  visibilityState: "visible",
  addEventListener: (type, fn) => listeners.set(type, fn),
};
const fire = type => listeners.get(type)?.();
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000_000 });
const { CHANGED_FOR_MS, musicPollDelay, musicPollQuery, noteMusicCommand, resetMusicPolling, startMusicPoll } = await import("../src/components/kiosk/musicPolling.ts");

let looks = 0;
let playing = true;
const load = async () => { looks++; };
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
/** Lets `ms` go by a second at a time; how many looks there were. */
async function during(ms) {
  const before = looks;
  for (let at = 0; at < ms; at += 500) { mock.timers.tick(500); await settle(); }
  return looks - before;
}

resetMusicPolling();
const stop = startMusicPoll(load, () => playing);
await settle();
assert.equal(looks, 1, "looks at once");
assert.equal(await during(60_000), 12, "in use, playing: every 5 s");
playing = false;
await during(5_000);
resetMusicPolling();
assert.equal(await during(60_000), 6, "nothing on: every 10 s");
assert.equal(musicPollQuery(), "");
assert.equal(musicPollQuery(true), "?choosing=1");

// Nobody has touched it: slower, and the server is told.
await during(3 * 60_000);
assert.equal(musicPollQuery(), "?idle=1");
assert.equal(await during(60_000), 4);
await during(20 * 60_000);
assert.equal(await during(10 * 60_000), 20, "at rest: every 30 s");

// A tap wakes it at once; more taps don't add looks.
let before = looks;
fire("pointerdown"); await settle();
assert.equal(looks - before, 1);
fire("pointerdown"); fire("pointerdown"); await settle();
assert.equal(looks - before, 1);

// A button or voice: looked at again within a second, then every 3 s for a while.
before = looks;
noteMusicCommand();
await during(1_000);
assert.equal(looks - before, 1);
assert.equal(musicPollDelay(false), 3_000);
await during(CHANGED_FOR_MS);
assert.equal(musicPollDelay(false), 10_000);

// Hidden: nothing at all. Shown again: at once.
document.visibilityState = "hidden"; fire("visibilitychange");
assert.ok(await during(60 * 60_000) === 0, "a hidden page never asks");
noteMusicCommand(); fire("pointerdown");
assert.equal(await during(5_000), 0);
document.visibilityState = "visible";
before = looks;
fire("visibilitychange"); await settle();
assert.equal(looks - before, 1);
assert.ok(await during(30_000) > 0, "and goes on");

// A change while a look is on its way (that one may be from before it): one more follows.
stop();
assert.equal(await during(60_000), 0, "stopped");
let answer;
let started = 0;
const stopSlow = startMusicPoll(() => { started++; return new Promise(done => { answer = done; }); }, () => true);
noteMusicCommand();
await during(2_000);
assert.equal(started, 1, "one look at a time");
answer(); await settle();
await during(1_000);
assert.equal(started, 2);
stopSlow(); answer(); await settle();
assert.equal(await during(60_000), 0);

mock.timers.reset();
console.log("kiosk music polling: all checks passed");

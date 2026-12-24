// Every PIN pad on the wall screen pauses the wake listener while it's open
// (src/lib/kioskPinPads.ts, components/kiosk/useKioskPinPad.ts): no wake name,
// no "stop" for a ringing timer, and the worker told to pause, so digit taps
// can't set it off. It resumes however the pad closes.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { kioskPinPadOpen, openPinPad, resetPinPads, subscribePinPads } from "../src/lib/kioskPinPads.ts";

// --- The store.
resetPinPads();
let changes = 0;
const unsubscribe = subscribePinPads(() => { changes += 1; });
assert.equal(kioskPinPadOpen(), false, "nothing open at start");

// One pad: paused while open, resumed on close (Enter, Cancel, idle, unmount all release).
const exitPad = openPinPad();
assert.equal(kioskPinPadOpen(), true);
assert.equal(changes, 1);
exitPad();
assert.equal(kioskPinPadOpen(), false);
assert.equal(changes, 2);
// Releasing twice (React strict mode, a close and an unmount) is harmless.
exitPad();
assert.equal(kioskPinPadOpen(), false);
assert.equal(changes, 2);

// Two at once (a thermostat pad over Give stars' keypad): paused until the last one closes.
const stars = openPinPad();
const thermostat = openPinPad();
assert.equal(changes, 3, "a second pad isn't a change");
stars();
assert.equal(kioskPinPadOpen(), true, "still paused while the other is open");
stars();
assert.equal(kioskPinPadOpen(), true, "a double release of one pad can't close another");
thermostat();
assert.equal(kioskPinPadOpen(), false);
assert.equal(changes, 4);
unsubscribe();
const again = openPinPad();
assert.equal(changes, 4, "unsubscribed listeners aren't called");
again();

// --- The listener's three gates read it at the moment the message or sound arrives.
// Mirrors KioskWake's handlers: wake, "stop" while ringing, and the pause sent to the worker.
function listener({ busy = false, ringing = false } = {}) {
  const paused = () => busy || kioskPinPadOpen();
  return {
    wake: () => !paused(),
    stop: () => ringing && !paused(),
    workerPaused: () => paused(),
  };
}
for (const ringing of [false, true]) {
  const l = listener({ ringing });
  assert.equal(l.wake(), true);
  assert.equal(l.stop(), ringing);
  assert.equal(l.workerPaused(), false);
  const pad = openPinPad();
  assert.equal(l.wake(), false, "the name doesn't wake it while a pad is open");
  assert.equal(l.stop(), false, "\"stop\" doesn't end a ringing timer while a pad is open");
  assert.equal(l.workerPaused(), true, "the worker hears nothing while a pad is open");
  pad();
  assert.equal(l.wake(), true, "listening resumes when the pad closes");
  assert.equal(l.stop(), ringing);
  assert.equal(l.workerPaused(), false);
}

// --- The source: KioskWake uses that gate in all three places, and every keypad registers.
const root = new URL("..", import.meta.url).pathname;
const wake = readFileSync(join(root, "src/components/kiosk/KioskWake.tsx"), "utf8");
// (assert.ok, not assert.match: a failure would print the whole file.)
assert.ok(/const pausedForPage = \(\) => busyRef\.current \|\| kioskPinPadOpen\(\);/.test(wake), "KioskWake's gate reads the PIN pads");
// The handler's first statement (a comment line or two may come first) bails out while paused.
assert.ok(/type === "stop"\) \{\s*\n(?:\s*\/\/[^\n]*\n){0,3}[^\n]*pausedForPage\(\)/.test(wake), "the stop handler checks it");
assert.ok(/type === "wake"\) \{\s*\n(?:\s*\/\/[^\n]*\n){0,3}[^\n]*pausedForPage\(\)/.test(wake), "the wake handler checks it");
assert.ok(/const paused = pausedForPage\(\)/.test(wake), "the worker's pause checks it");
assert.ok(!/busyRef\.current \|\|(?! kioskPinPadOpen)/.test(wake), "no gate reads busy alone");

const page = readFileSync(join(root, "src/pages/Kiosk.tsx"), "utf8");
assert.ok(/useAnyKioskPinPad\(\)/.test(page), "the page knows when any pad is open (the Talk dot shows paused)");
assert.ok(/busy: voiceBusy \|\| pinUp,/.test(page), "the wake listener's busy includes every pad");

// A keypad is a run of digit buttons. Any wall-screen file that draws one must call useKioskPinPad().
const kioskDir = join(root, "src/components/kiosk");
const files = readdirSync(kioskDir).filter(name => /\.tsx$/.test(name));
const keypads = files.filter(name => /\[\s*"1",\s*"2",\s*"3"/.test(readFileSync(join(kioskDir, name), "utf8")));
assert.ok(keypads.length >= 3, `found the exit, Give stars and thermostat keypads (${keypads.join(", ")})`);
for (const name of keypads) {
  const source = readFileSync(join(kioskDir, name), "utf8");
  const pads = source.match(/\[\s*"1",\s*"2",\s*"3"/g).length;
  const calls = (source.match(/^\s*useKioskPinPad\(\);/gm) ?? []).length;
  assert.ok(calls >= pads, `${name} draws ${pads} keypad(s) but calls useKioskPinPad() ${calls} time(s)`);
}
for (const expected of ["KioskExitPinPad.tsx", "GiveStars.tsx", "KioskThermostatPin.tsx", "KioskGymLock.tsx"]) {
  assert.ok(keypads.includes(expected), `${expected} is checked`);
}

console.log("kiosk-pin-pads: ok");

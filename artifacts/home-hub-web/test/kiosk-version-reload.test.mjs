// New version pickup (src/lib/kioskVersionReload.ts).
import assert from "node:assert/strict";
import { READY_IDLE_MS, RELOAD_COOLDOWN_MS, newBuildOut, runningBuild, shouldReloadForBuild } from "../src/lib/kioskVersionReload.ts";

assert.equal(runningBuild(null, "abc"), "abc", "the first build seen is the one running");
assert.equal(runningBuild("abc", "def"), "abc", "never replaced by a later one");
assert.equal(runningBuild(null, null), null);
assert.equal(newBuildOut("abc", "abc"), false);
assert.equal(newBuildOut("abc", "def"), true);
assert.equal(newBuildOut(null, "def"), false, "development (no id): never");
assert.equal(newBuildOut("abc", null), false, "a server that doesn't say: never");

const idle = { timerRinging: false, talking: false, cameraOpen: false, pinPadOpen: false, cooking: false, popupUp: false };
const now = 10_000_000;
const ask = (over = {}) => shouldReloadForBuild({ running: "abc", latest: "def", busy: idle, lastTouch: now - READY_IDLE_MS, now, lastReloadAt: null, ...over });
assert.equal(ask(), true);
assert.equal(ask({ latest: "abc" }), false);
assert.equal(ask({ lastTouch: now - READY_IDLE_MS + 1 }), false, "touched in the last 2 minutes");
for (const key of Object.keys(idle)) assert.equal(ask({ busy: { ...idle, [key]: true } }), false, `not while ${key}`);
assert.equal(ask({ lastReloadAt: now - RELOAD_COOLDOWN_MS + 1 }), false, "no reload loop");
assert.equal(ask({ lastReloadAt: now - RELOAD_COOLDOWN_MS }), true);
console.log("kiosk version reload tests passed");

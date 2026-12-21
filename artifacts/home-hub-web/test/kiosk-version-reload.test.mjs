// New version pickup (src/lib/kioskVersionReload.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { kioskDrawing, startKioskDrawing } from "../src/lib/kioskDrawing.ts";
import { LONG_WAIT_IDLE_MS, LONG_WAIT_MS, READY_IDLE_MS, RELOAD_COOLDOWN_MS, newBuildOut, runningBuild, shouldReloadForBuild, talkWasUsed } from "../src/lib/kioskVersionReload.ts";

assert.equal(runningBuild(null, "abc"), "abc", "the first build seen is the one running");
assert.equal(runningBuild("abc", "def"), "abc", "never replaced by a later one");
assert.equal(runningBuild(null, null), null);
assert.equal(newBuildOut("abc", "abc"), false);
assert.equal(newBuildOut("abc", "def"), true);
assert.equal(newBuildOut(null, "def"), false, "development (no id): never");
assert.equal(newBuildOut("abc", null), false, "a server that doesn't say: never");

const idle = { timerRinging: false, talking: false, cameraOpen: false, pinPadOpen: false, cooking: false, drawing: false, popupUp: false };
const now = 10_000_000;
const ask = (over = {}) => shouldReloadForBuild({ running: "abc", latest: "def", busy: idle, lastUsed: now - READY_IDLE_MS, outSince: now, now, lastReloadAt: null, ...over });
assert.equal(ask(), true);
assert.equal(ask({ latest: "abc" }), false);
assert.equal(ask({ lastUsed: now - READY_IDLE_MS + 1 }), false, "used in the last 2 minutes");
for (const key of Object.keys(idle)) assert.equal(ask({ busy: { ...idle, [key]: true } }), false, `not while ${key}`);
assert.equal(ask({ lastReloadAt: now - RELOAD_COOLDOWN_MS + 1 }), false, "no reload loop");
assert.equal(ask({ lastReloadAt: now - RELOAD_COOLDOWN_MS }), true);

// A version that has waited half an hour needs only a short quiet moment, and still nothing open.
const waited = { outSince: now - LONG_WAIT_MS, lastUsed: now - LONG_WAIT_IDLE_MS };
assert.equal(ask(waited), true);
assert.equal(ask({ ...waited, outSince: now - LONG_WAIT_MS + 1 }), false, "not before that");
assert.equal(ask({ ...waited, lastUsed: now - LONG_WAIT_IDLE_MS + 1 }), false, "not under a finger");
for (const key of Object.keys(idle)) assert.equal(ask({ ...waited, busy: { ...idle, [key]: true } }), false, `never while ${key}, however long it waited`);
assert.equal(ask({ ...waited, lastReloadAt: now - RELOAD_COOLDOWN_MS + 1 }), false, "the cooldown holds however long it waited");
assert.equal(ask({ ...waited, latest: "abc" }), false);

// What counts as use: an answer or something done, never a wake nothing came of.
assert.equal(talkWasUsed({ kind: "result", ok: true }), true);
assert.equal(talkWasUsed({ kind: "result", ok: false }), false, "didn't catch that");
for (const kind of ["idle", "starting", "listening", "thinking", "error"]) assert.equal(talkWasUsed({ kind }), false);

// 2026-12-21: a wake every minute, open for 5 s, closed with the X each time. The page may reload between turns.
// (Before, the tap on the X was a touch, so 2 quiet minutes never came.)
{
  let usedAt = 0, reloadedAt = null;
  for (let at = 0; at < 20 * 60_000 && reloadedAt === null; at += 1_000) {
    const talking = at % 60_000 < 5_000;
    if (shouldReloadForBuild({ running: "abc", latest: "def", busy: { ...idle, talking }, lastUsed: usedAt, outSince: 0, now: at, lastReloadAt: null })) reloadedAt = at;
  }
  assert.equal(reloadedAt, READY_IDLE_MS + 5_000, "after 2 minutes unused, as soon as that turn is over");
  // Every wake answered (a TV): in the half hour's quiet moment instead of never.
  usedAt = 0; reloadedAt = null;
  for (let at = 0; at < 60 * 60_000 && reloadedAt === null; at += 1_000) {
    const talking = at % 60_000 < 10_000;
    if (at % 60_000 === 8_000) usedAt = at;
    if (shouldReloadForBuild({ running: "abc", latest: "def", busy: { ...idle, talking }, lastUsed: usedAt, outSince: 0, now: at, lastReloadAt: null })) reloadedAt = at;
  }
  assert.ok(reloadedAt !== null && reloadedAt >= LONG_WAIT_MS && reloadedAt < LONG_WAIT_MS + 60_000);
}

// The page: a tap on an open Talk isn't use, and the reload asks with `lastUsed`, not the last touch.
const page = readFileSync(new URL("../src/pages/Kiosk.tsx", import.meta.url), "utf8");
assert.ok(/if \(!onTalk\) lastUsed\.current = /.test(page));
assert.ok(/lastUsed: lastUsed\.current, outSince: newBuildSince\.current/.test(page));
// A coloring page being drawn (up to a minute, and one of the day's pages) keeps the page where it is.
assert.equal(kioskDrawing(), false);
const first = startKioskDrawing();
assert.equal(kioskDrawing(), true);
first();
assert.equal(kioskDrawing(), false);
const second = startKioskDrawing();
first();
assert.equal(kioskDrawing(), true, "an old drawing's end never ends a newer one");
second(); second();
assert.equal(kioskDrawing(), false);
assert.ok(/drawing: kioskDrawing\(\)/.test(page));
assert.ok(/if \(kioskDrawing\(\)\) lastUsed\.current = Date\.now\(\);/.test(page), "waiting for one is use, so the finished page isn't whisked away");
const coloring = readFileSync(new URL("../src/components/kiosk/KioskColoring.tsx", import.meta.url), "utf8");
const draw = coloring.slice(coloring.indexOf("const draw = useCallback("), coloring.indexOf("useEffect("));
assert.ok(draw.indexOf("const over = startKioskDrawing();") > 0 && draw.indexOf("const over = startKioskDrawing();") < draw.indexOf('fetch("/api/kiosk/coloring"'), "from before it's asked for");
assert.ok(/finally \{[^}]*over\(\);/.test(draw), "until it worked or didn't");
assert.ok(/return \(\) => \{[^}]*drawingOver\.current\(\);/.test(coloring), "or the section is left");
console.log("kiosk version reload tests passed");

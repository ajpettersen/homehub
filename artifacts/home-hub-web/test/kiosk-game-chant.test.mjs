// The game-time chant on the wall screen (src/lib/kioskGameChant.ts): when it
// comes up, once per game, what it says and what the pop-up shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHANT_KEEP_MS, CHANT_LEAD_MS, CHANT_LINES, chantGame, chantKey, chantLine, chantMemoryAfter, chantSaid, chantWindow,
  gamePopup, gamePopupTitle, readChantMemory, soonWords,
} from "../src/lib/kioskGameChant.ts";

const local = (hh, mm) => { const d = new Date(2026, 11, 23); d.setHours(hh, mm, 0, 0); return d; };
const wolves = chantGame({ teamShort: "Wolves", sport: "basketball", startsAt: local(19, 0).toISOString() });
const at = wolves.at;

// summary.game, checked.
assert.equal(chantGame(null), null);
assert.equal(chantGame({}), null);
assert.equal(chantGame({ teamShort: "", sport: "hockey", startsAt: local(19, 0).toISOString() }), null);
assert.equal(chantGame({ teamShort: "Wild", sport: "hockey", startsAt: "soon" }), null);
assert.equal(chantGame({ teamShort: "x".repeat(41), sport: "hockey", startsAt: local(19, 0).toISOString() }), null);
assert.equal(chantGame({ teamShort: "Gophers", sport: "curling", startsAt: local(19, 0).toISOString() }).sport, "other");
assert.equal(chantGame({ teamShort: "  Golden   Knights ", sport: "hockey", startsAt: local(19, 0).toISOString() }).teamShort, "Golden Knights");

// The five minutes before the start; nothing before, nothing once it's started.
assert.equal(CHANT_LEAD_MS, 5 * 60_000);
assert.equal(chantWindow(wolves, at - CHANT_LEAD_MS - 1), "before");
assert.equal(chantWindow(wolves, at - CHANT_LEAD_MS), "open");
assert.equal(chantWindow(wolves, at - 1), "open");
assert.equal(chantWindow(wolves, at), "over");
assert.equal(chantWindow(wolves, at + 60_000), "over");

// Once per game: remembered by team and start, kept two days, the next line's turn goes up.
{
  let memory = readChantMemory(null);
  assert.deepEqual(memory, { said: {}, turn: 0 });
  assert.equal(chantSaid(memory, wolves), false);
  memory = chantMemoryAfter(memory, wolves, at - CHANT_LEAD_MS);
  assert.equal(chantSaid(memory, wolves), true);
  assert.equal(memory.turn, 1);
  // A reload reads the same thing back.
  assert.deepEqual(readChantMemory(JSON.stringify(memory)), memory);
  // Another game (or the same team at another time) is its own.
  const wild = chantGame({ teamShort: "Wild", sport: "hockey", startsAt: local(20, 0).toISOString() });
  const moved = chantGame({ teamShort: "Wolves", sport: "basketball", startsAt: local(19, 30).toISOString() });
  assert.equal(chantSaid(memory, wild), false);
  assert.equal(chantSaid(memory, moved), false);
  assert.notEqual(chantKey(wolves), chantKey(moved));
  // Old games are dropped.
  const later = chantMemoryAfter(memory, wild, at - CHANT_LEAD_MS + CHANT_KEEP_MS);
  assert.equal(chantSaid(later, wolves), false);
  assert.equal(chantSaid(later, wild), true);
  assert.equal(later.turn, 2);
  // Anything odd in storage is no memory, never a crash.
  for (const bad of ["", "nope", "[]", "{\"said\":[1]}", "{\"said\":{\"x\":\"y\"},\"turn\":-3}", "null"]) {
    const read = readChantMemory(bad);
    assert.deepEqual(Object.keys(read.said).length, 0, bad);
    assert.ok(read.turn >= 0, bad);
  }
}

// How soon, said.
assert.equal(soonWords(5 * 60_000), "in five");
assert.equal(soonWords(4 * 60_000 + 20_000), "in four");
assert.equal(soonWords(2 * 60_000), "in two");
assert.equal(soonWords(61_000), "in a minute");
assert.equal(soonWords(20_000), "any second now");
assert.equal(soonWords(-5_000), "any second now");
assert.equal(soonWords(9 * 60_000), "in five");

// The lines: the sport's word, the team, how soon; they take turns.
assert.equal(chantLine(wolves, at - 5 * 60_000, 0), "Let's go Wolves! Tip-off in five!");
const turns = [0, 1, 2].map(turn => chantLine(wolves, at - 3 * 60_000, turn));
assert.equal(new Set(turns).size, 3, "three different basketball lines");
assert.equal(chantLine(wolves, at - 3 * 60_000, 3), turns[0], "then round again");
const word = { basketball: /tip-off/i, football: /kickoff/i, hockey: /puck drop/i, baseball: /first pitch/i, soccer: /kickoff/i, other: /game time|starts/i };
for (const [sport, lines] of Object.entries(CHANT_LINES)) {
  assert.ok(lines.length >= 2, `${sport}: a few lines`);
  for (const line of lines) {
    assert.equal(line.match(/\{team\}/g)?.length, 1, line);
    assert.equal(line.match(/\{soon\}/g)?.length, 1, line);
    assert.match(line, word[sport], line);
    assert.ok(line.length <= 60, `short enough to say in a breath: ${line}`);
  }
  const game = chantGame({ teamShort: "Twins", sport, startsAt: local(19, 0).toISOString() });
  for (let turn = 0; turn < lines.length; turn++) {
    const said = chantLine(game, at - 60_000, turn);
    assert.ok(said.includes("Twins") && !said.includes("{"), said);
  }
}

// The pop-up: "Wolves · tip-off at 7:00" on the screen's own clock, silent (the chant is its sound).
assert.equal(gamePopupTitle(wolves), "Wolves · tip-off at 7:00");
assert.equal(gamePopupTitle(chantGame({ teamShort: "Wild", sport: "hockey", startsAt: local(12, 5).toISOString() })), "Wild · puck drop at 12:05");
assert.equal(gamePopupTitle(chantGame({ teamShort: "Twins", sport: "baseball", startsAt: local(13, 10).toISOString() })), "Twins · first pitch at 1:10");
assert.equal(gamePopupTitle(chantGame({ teamShort: "Vikings", sport: "football", startsAt: local(12, 0).toISOString() })), "Vikings · kickoff at 12:00");
assert.equal(gamePopupTitle(chantGame({ teamShort: "Gophers", sport: "other", startsAt: local(18, 30).toISOString() })), "Gophers · game at 6:30");
const popup = gamePopup(wolves);
assert.deepEqual(popup, { key: chantKey(wolves), kind: "game", tone: "primary", title: "Wolves · tip-off at 7:00", detail: "Let's go Wolves!", silent: true });
assert.equal(popup.speak, undefined, "no line of its own: the chant says it");

// The wall screen's wiring: the hook waits for everything the spec names, and the pop-up stops it when closed.
{
  const hook = readFileSync(new URL("../src/components/kiosk/useKioskGameChant.ts", import.meta.url), "utf8");
  for (const check of ["overlayUp()", "kioskCameraOpen()", "kioskMakingSound()", "isQuietHour(", "kioskAudioLocked()", "busyRef.current"]) {
    assert.ok(hook.includes(check), `waits on ${check}`);
  }
  assert.match(hook, /speak\(line, OWNER/, "said through the normal speech path (the server clears it)");
  assert.ok(!/isOwnLine/.test(hook), "never added to the screen's own fixed lines");
  const kiosk = readFileSync(new URL("../src/pages/Kiosk.tsx", import.meta.url), "utf8");
  assert.match(kiosk, /useKioskGameChant\(readySummary\?\.game, !!readySummary, voice\.phase\.kind !== "idle" \|\| ringing \|\| !!cooking \|\| pinUp\)/);
  assert.match(kiosk, /gameChant\.stop\(\)/);
  const popups = readFileSync(new URL("../src/components/kiosk/KioskPopups.tsx", import.meta.url), "utf8");
  assert.match(popups, /const loud = toSay\.filter\(item => !item\.silent\)/, "a silent pop-up never chimes or speaks");
}

console.log("kiosk game chant tests passed");

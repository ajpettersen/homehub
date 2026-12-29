// The game-time chant on the wall screen (src/lib/kioskGameChant.ts): when it
// comes up, once per game, what it says and what the pop-up shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHANTS_PER_DAY, CHANT_KEEP_MS, CHANT_LEAD_MS, CHANT_LINES, CHANT_TEAM_GAP_MS, chantGame, chantKey, chantLine, chantMemoryAfter, chantSaid,
  chantWindow, chantedLately, gamePopup, gamePopupTitle, readChantMemory, showEnd, soonWords, startWhen,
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
assert.equal(chantGame({ teamShort: "Wolves:x", sport: "basketball", startsAt: local(19, 0).toISOString() }), null, "no \":\" (the memory's keys use it)");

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

// Once per game is once per team every two hours, and three a day at most (security review of #295:
// a game's key is its team and start, so a copy at another time was a new game).
{
  const min = 60_000;
  const hour = 60 * min;
  assert.equal(CHANT_TEAM_GAP_MS, 2 * hour);
  assert.equal(CHANTS_PER_DAY, 3);
  const game = (team, hh, mm, sport = "basketball") => chantGame({ teamShort: team, sport, startsAt: local(hh, mm).toISOString() });
  let memory = readChantMemory(null);
  const first = game("Wolves", 19, 0);
  assert.equal(chantedLately(memory, first, first.at - 5 * min), false, "nothing chanted yet");
  memory = chantMemoryAfter(memory, first, first.at - 5 * min); // 6:55
  // The watch party at 7:30 and the TV's 7:10 are copies of the same game: no second chant.
  assert.equal(chantedLately(memory, game("Wolves", 19, 30), local(19, 25).getTime()), true, "watch party at 7:30");
  assert.equal(chantedLately(memory, game("Wolves", 19, 10), local(19, 5).getTime()), true, "the TV's 7:10");
  assert.equal(chantedLately(memory, game("Wolves", 20, 50), local(20, 45).getTime()), true, "still within two hours");
  assert.equal(chantedLately(memory, game("Wolves", 21, 0), local(20, 55).getTime()), false, "two hours on, a new game (a doubleheader)");
  // Another team is its own, and a name that only starts the same is another team.
  assert.equal(chantedLately(memory, game("Wild", 19, 30, "hockey"), local(19, 25).getTime()), false);
  assert.equal(chantedLately(memory, game("Wolverines", 19, 30), local(19, 25).getTime()), false);
  // Three a day, whichever teams; the oldest falls out after 24 hours.
  memory = chantMemoryAfter(memory, game("Wild", 19, 30, "hockey"), local(19, 25).getTime());
  memory = chantMemoryAfter(memory, game("Twins", 20, 0, "baseball"), local(19, 55).getTime());
  assert.equal(chantedLately(memory, game("Vikings", 21, 0, "football"), local(20, 55).getTime()), true, "a fourth today");
  assert.equal(chantedLately(memory, game("Vikings", 21, 0, "football"), local(18, 56).getTime() + 24 * hour), false, "a day after the first");
}

// A run of game-shaped events (anyone's "Wolves vs Lakers" invitations, or a published feed), with a
// server that names a new game each time (the worst case): one chant per team every two hours, three a day.
{
  const min = 60_000;
  const hour = 60 * min;
  const dayStart = local(0, 0).getTime();
  // The hook's own order: the five minutes, said already, chanted lately, then it chants.
  function screen(gameAt, from, to) {
    let memory = readChantMemory(null);
    const chants = [];
    for (let now = from; now < to; now += min) {
      const game = chantGame(gameAt(now));
      if (!game || chantWindow(game, now) !== "open" || chantSaid(memory, game) || chantedLately(memory, game, now)) continue;
      memory = chantMemoryAfter(memory, game, now);
      chants.push({ team: game.teamShort, at: now });
    }
    return chants;
  }
  // Events every 10 minutes for two days; the server sends the next one still ahead.
  const teams = [["Wolves", "basketball"], ["Wild", "hockey"], ["Twins", "baseball"], ["Vikings", "football"]];
  for (const mixed of [false, true]) {
    const starts = [];
    for (let t = dayStart + 5 * min, i = 0; t < dayStart + 48 * hour; t += 10 * min, i++) starts.push({ at: t, team: mixed ? teams[i % teams.length] : teams[0] });
    const chants = screen(now => {
      const next = starts.find(start => start.at > now);
      return next ? { teamShort: next.team[0], sport: next.team[1], startsAt: new Date(next.at).toISOString() } : null;
    }, dayStart, dayStart + 48 * hour);
    assert.ok(chants.length > 0, "it still chants");
    for (const chant of chants) {
      const day = chants.filter(other => other.at <= chant.at && chant.at - other.at < 24 * hour);
      assert.ok(day.length <= CHANTS_PER_DAY, `at most three in any 24 hours (${mixed ? "mixed" : "one team"})`);
      const before = chants.filter(other => other.team === chant.team && other.at < chant.at).at(-1);
      assert.ok(!before || chant.at - before.at >= 2 * hour, `one per team every two hours (${mixed ? "mixed" : "one team"})`);
    }
    assert.equal(chants.length, 6, "three a day over two days");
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

// A game whose show opens early (the owner, 2026-12-29): the real time in the title, and never a chant.
{
  const early = (start, from, until) => chantGame({ teamShort: "Wolves", sport: "basketball", startsAt: start.toISOString(), showAt: from.toISOString(), showUntil: until.toISOString() });
  const late = early(local(21, 30), local(18, 45), local(19, 30));
  assert.deepEqual(late.early, { from: local(18, 45).getTime(), until: local(19, 30).getTime() });
  assert.equal(late.at, local(21, 30).getTime(), "the start stays the real one");
  assert.equal(chantKey(late), `game:Wolves:${local(21, 30).toISOString()}`, "remembered by the real start, so a changed show time is no new game");
  assert.equal(showEnd(late), local(19, 30).getTime());
  assert.equal(showEnd(wolves), wolves.at);
  for (let t = local(17, 0).getTime(); t < local(22, 0).getTime(); t += 60_000) assert.equal(chantWindow(late, t), "over", "no claps or chant at any time, the real start included");
  assert.equal(gamePopupTitle(late), "Wolves · tonight at 9:30");
  assert.equal(startWhen(early(local(15, 0), local(13, 0), local(13, 45))), "today at 3:00");
  // An odd one is no early show, never a broken screen.
  for (const [showAt, showUntil] of [["soon", "later"], [local(18, 45).toISOString(), undefined], [undefined, local(19, 0).toISOString()], [local(19, 0).toISOString(), local(18, 0).toISOString()], [local(21, 0).toISOString(), local(22, 0).toISOString()]]) {
    assert.ok(!("early" in chantGame({ teamShort: "Wolves", sport: "basketball", startsAt: local(21, 30).toISOString(), showAt, showUntil })));
  }
}

// The wall screen's wiring: the hook waits for everything the spec names, and the pop-up stops it when closed.
{
  const hook = readFileSync(new URL("../src/components/kiosk/useKioskGameChant.ts", import.meta.url), "utf8");
  for (const check of ["overlayUp()", "kioskCameraOpen()", "kioskMakingSound()", "isQuietHour(", "kioskAudioLocked()", "busyRef.current"]) {
    assert.ok(hook.includes(check), `waits on ${check}`);
  }
  assert.match(hook, /speak\(line, OWNER/, "said through the normal speech path (the server clears it)");
  // Each guard sits after its window's check and before anything waits or is remembered: the pop-up's
  // arrival fifteen minutes before (lib/kioskGameHype.ts), then the chant five minutes before, which also
  // gives way to a hype.
  const inOrder = (label, texts) => {
    const order = texts.map(text => hook.indexOf(text));
    assert.ok(order.every(index => index > 0) && order.every((index, i) => i === 0 || index > order[i - 1]), `${label} guard order: ${order}`);
    return order;
  };
  const arrival = inOrder("arrival", [
    'if (hypeWindow(parsed!, now) === "before")',
    "if (arrivedLately(hypeMemory, parsed!, now)) { later(end - now + 50); return; }",
    "if (somethingElse()) { later(RETRY_MS); return; }",
    "writeHypeMemory(hypeMemoryAfterArrival(hypeMemory, parsed!, now));",
    "setArrived(chantKey(parsed!));",
  ]);
  const chanting = inOrder("chant", [
    'if (chantWindow(parsed!, now) === "over") { later(end - now + 50); return; }',
    'if (chantWindow(parsed!, now) === "before")',
    "if (chantedLately(memory, parsed!, now)) { later(parsed!.at - now + 50); return; }",
    "if (hypeQuietsChant(hyped, parsed!, now))",
    "if (somethingElse() || kioskAudioLocked()) { later(RETRY_MS); return; }",
    "writeMemory(chantMemoryAfter(memory, parsed!, now));",
  ]);
  assert.ok(arrival.at(-1) < chanting[0], "the chant only comes once the pop-up has arrived");
  // While it runs, a camera or a full-screen overlay (the bus countdown) stops it, not only Talk, a timer, cooking or a PIN pad.
  assert.match(hook, /setInterval\(\(\) => \{\s*if \(run\.current !== token\) window\.clearInterval\(watch\);\s*else if \(overlayUp\(\) \|\| kioskCameraOpen\(\)\) stop\(\);/);
  assert.match(hook, /useEffect\(\(\) => \{ if \(busy\) stop\(\); \}, \[busy, stop\]\);/);
  assert.ok(!/isOwnLine/.test(hook), "never added to the screen's own fixed lines");
  const kiosk = readFileSync(new URL("../src/pages/Kiosk.tsx", import.meta.url), "utf8");
  assert.match(kiosk, /useKioskGameChant\(readySummary\?\.game, !!readySummary, voice\.phase\.kind !== "idle" \|\| ringing \|\| !!cooking \|\| pinUp, news\)/);
  assert.match(kiosk, /gameChant\.stop\(item\.key\)/);
  const popups = readFileSync(new URL("../src/components/kiosk/KioskPopups.tsx", import.meta.url), "utf8");
  assert.match(popups, /const loud = toSay\.filter\(item => !item\.silent\)/, "a silent pop-up never chimes or speaks");
}

console.log("kiosk game chant tests passed");

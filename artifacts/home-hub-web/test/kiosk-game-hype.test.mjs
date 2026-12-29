// The game hype on the wall screen (src/lib/kioskGameHype.ts, components/kiosk/kioskGameHypePlayer.ts):
// when its pop-up arrives, what the scripts say, how many plays, and what stops it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// "@/lib/x" → src/lib/x.ts, as Vite resolves it (kioskAudio.ts imports that way).
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

const {
  CHANTS_PER_DAY, CHANT_KEEP_MS, CHANT_LEAD_MS, chantGame, chantKey, chantMemoryAfter, chantSaid, chantWindow, chantedLately, readChantMemory, showEnd,
} = await import("../src/lib/kioskGameChant.ts");
const {
  GAME_HYPE_KEY, HYPE_LEAD_MS, HYPE_LINE_MAX, HYPE_PLAYS_PER_GAME, HYPE_POPUP_SHOW_MS, HYPE_QUIETS_CHANT_MS, HYPE_SCRIPTS,
  arrivedLately, gamePill, hypeArrived, hypeCardHidden, hypeCovered, hypeLines, hypeLostItsGame, hypeMemoryAfterArrival,
  hypeMemoryAfterPlay, hypePlaysLeft, hypePopup, hypeQuietsChant, hypeScript, hypeSentences, hypeWindow, hypeWords, hypedLately,
  hypedThisGame, readHypeMemory, LINEUP_CLOSERS, LINEUP_KIDS_MAX, LINEUP_OPENERS, LINEUP_POSITIONS, hypeFamily, hypeLineup, GAME_SPEECHES, SKOL_ROUNDS, gameSpeech, skolRounds,
  CLAPS_MS, CLOSING_CLAPS_MS, SKOL_SAY_AT_MS, TALK_OVER_MS, closingMs, hypeLineMs, hypeOpens, hypeShowLines, networkLine, hypeSounds, hypeStepMs, nextShowLine, openingMs,
} = await import("../src/lib/kioskGameHype.ts");
const { POPUP_SHOW_MS, isQuietHour, popupMemoryAfter, popupMemoryReopened, popupShowing } = await import("../src/lib/kioskPopups.ts");
const { NIGHT_CLOCK, inNightClockHours } = await import("../src/lib/kioskFrame.ts");
const { GAME_SOUND_MS, SKOL_CLAP_AT_MS } = await import("../src/lib/kioskGameSounds.ts");
const { speechParts } = await import("../src/lib/kioskAudio.ts");

/** All the words of a show without supplied lines. */
const hypeShow = (game, family) => [hypeLineup(family), gameSpeech(game) ?? hypeScript(game)].filter(Boolean).join(" ");
const min = 60_000;
const hour = 60 * min;
const local = (dd, hh, mm = 0) => new Date(2026, 11, dd, hh, mm, 0, 0);
const gameOn = (teamShort, sport, start, extra = {}) => chantGame({ teamShort, sport, startsAt: start.toISOString(), ...extra });
const wolves = gameOn("Wolves", "basketball", local(23, 19));
const at = wolves.at;

// ── The fifteen minutes: from 15 minutes before the start until the start ──
assert.equal(HYPE_LEAD_MS, 15 * min);
assert.equal(hypeWindow(wolves, at - HYPE_LEAD_MS - 1), "before");
assert.equal(hypeWindow(wolves, at - HYPE_LEAD_MS), "open");
assert.equal(hypeWindow(wolves, at - 1), "open");
assert.equal(hypeWindow(wolves, at), "over");
assert.equal(hypeWindow(wolves, at + hour), "over");
assert.ok(HYPE_LEAD_MS > CHANT_LEAD_MS + HYPE_QUIETS_CHANT_MS - 1, "a hype at the very start of the window still quiets the chant five minutes before");

// ── The scripts ──
const SPORTS = Object.keys(HYPE_SCRIPTS);
for (const sport of ["basketball", "football", "hockey", "baseball"]) {
  assert.ok(HYPE_SCRIPTS[sport].length >= 2, `${sport}: at least two scripts`);
}
assert.deepEqual(SPORTS.sort(), ["baseball", "basketball", "football", "hockey", "other", "soccer"], "every sport the summary can send has scripts");

/** Every script of a sport, by picking games on consecutive days (the script is picked by date). */
function everyScript(sport, team = "Wolves", extra = {}) {
  return HYPE_SCRIPTS[sport].map((_, i) => hypeScript(gameOn(team, sport, local(23 + i, 19), extra)));
}

const NOT_SAID = [
  // Words the wake listener acts on, or could take for them, while the hype plays (it hears the room).
  [/\bstop/i, "stop"], [/\bspot/i, "spot"], [/\btop\b/i, "top"], [/\bdrop/i, "drop"], [/\bshop/i, "shop"], [/\bstomp/i, "stomp"],
  [/\bturn/i, "turn"], [/\bhom(e|ie|ey|y)\b/i, "home"],
  // Kid-friendly: nothing about hurting or putting anyone down.
  [/\b(kill\w*|destroy\w*|crush\w*|smash\w*|wars?|fight\w*|hate\w*|dead|die|blood\w*|attack\w*|enem(y|ies)|stupid|dumb|losers?|sucks?|beat (them|'em))\b/i, "unkind"],
  // Only the team's short name: no league, broadcaster or other team.
  [/\b(NBA|NFL|NHL|MLB|MLS|WNBA|ESPN|Lakers|Packers|Bears|Lions|Celtics|Yankees)\b/, "another name"],
  // Said plainly: numbers as words, no shouting in capitals, no markup or placeholders left.
  [/\d/, "a digit"], [/\b[A-Z]{2,}\b/, "capitals"], [/[<>{}[\]#*_~|\\/]/, "markup"],
];

for (const sport of SPORTS) {
  const scripts = everyScript(sport);
  assert.equal(new Set(scripts).size, scripts.length, `${sport}: the scripts differ`);
  for (const script of scripts) {
    const words = hypeWords(script);
    assert.ok(words >= 150 && words <= 180, `${sport}: about a minute (150 to 180 words), not ${words}`);
    for (const [pattern, what] of NOT_SAID) assert.ok(!pattern.test(script), `${sport}: never says ${what}: ${script.match(pattern)?.[0]}`);
    assert.ok(!/skol/i.test(script), `${sport}: no "Skol!" unless the server said so`);
    assert.ok(script.includes("Wolves") && script.split("Wolves").length >= 3, `${sport}: the team's name, more than once`);
    // No other names: a capital letter inside a sentence is only the team's name or "I".
    for (const sentence of hypeSentences(script)) {
      for (const word of sentence.split(/\s+/).slice(1)) {
        if (/^[A-Z]/.test(word)) assert.ok(/^(Wolves|I|I'm|I've)\b/.test(word), `${sport}: only the team is named (${word})`);
      }
    }
    // Lines of whole sentences, short enough to be asked for one at a time, all of the script in order.
    const lines = hypeLines(script);
    assert.equal(lines.join(" "), script, `${sport}: the lines are the script`);
    for (const line of lines) {
      assert.ok(line.length <= HYPE_LINE_MAX, `${sport}: a line of ${line.length} characters`);
      assert.match(line, /[.!?]$/, "each line ends a sentence");
    }
    // What the speech path will ask for: each part short (the first comes quickly), about ten in all.
    const parts = lines.flatMap(line => speechParts(line));
    assert.ok(parts.length >= 8 && parts.length <= 14, `${sport}: ${parts.length} parts`);
    for (const part of parts) assert.ok(part.length <= 200, `${sport}: a part of ${part.length} characters`);
  }
  // A two-word team ("Golden Knights", the longest the server makes) and a 24-character one still fit.
  for (const script of everyScript(sport, "Golden Knights")) {
    assert.ok(hypeWords(script) <= 180, `${sport}: ${hypeWords(script)} words with a two-word team`);
  }
  for (const script of everyScript(sport, "Wisconsin-Milwaukee Pan")) {
    for (const line of hypeLines(script)) assert.ok(line.length <= 260, `${sport}: a line of ${line.length} with a long team`);
    for (const part of hypeLines(script).flatMap(line => speechParts(line))) assert.ok(part.length <= 260, `${sport}: a part of ${part.length}`);
  }
}

// Picked by the game's local date: the same game always gets the same script, back-to-back days differ.
for (const sport of SPORTS) {
  const tonight = gameOn("Wild", sport, local(23, 19));
  const tomorrow = gameOn("Wild", sport, local(24, 19));
  const lateTonight = gameOn("Wild", sport, local(23, 23, 30));
  assert.equal(hypeScript(tonight), hypeScript(gameOn("Wild", sport, local(23, 19))), `${sport}: the same game, the same script`);
  assert.notEqual(hypeScript(tonight), hypeScript(tomorrow), `${sport}: back-to-back days differ`);
  assert.equal(hypeScript(lateTonight), hypeScript(tonight), `${sport}: by the local date, not UTC's`);
}

// Only the team's short name goes in: whatever else summary.game carries (it never does) is dropped first.
{
  const odd = chantGame({ teamShort: "Wolves", sport: "basketball", startsAt: local(23, 19).toISOString(), title: "Wolves vs Lakers at Target Center", opponent: "Lakers", players: ["Somebody"] });
  assert.deepEqual(Object.keys(odd).sort(), ["at", "sport", "startsAt", "teamShort"]);
  const script = hypeScript(odd);
  assert.ok(!/Lakers|Target|Somebody/.test(script));
}

// "Skol!" only when the server says the Vikings rule holds, and only in football.
{
  const vikings = gameOn("Vikings", "football", local(27, 12), { skol: true });
  assert.equal(vikings.skol, true);
  for (const script of everyScript("football", "Vikings", { skol: true })) {
    assert.match(script, /let's go, Vikings! Skol!$/i, "football ends with it");
    assert.equal(script.match(/Skol/g).length, 1, "once");
    assert.ok(hypeWords(script) <= 180);
  }
  for (const script of everyScript("football", "Vikings")) assert.ok(!/skol/i.test(script), "not without the server's word");
  for (const script of everyScript("basketball", "Wolves", { skol: true })) assert.ok(!/skol/i.test(script), "never outside football");
  assert.equal(gameOn("Wolves", "basketball", local(23, 19), { skol: true }).skol, undefined, "the screen drops it outside football");
  assert.equal(gameOn("Vikings", "football", local(27, 12), { skol: "yes" }).skol, undefined, "only true counts");
}

// ── The family's starting lineup, before the script ──
{
  const kids = [{ id: "1", name: "Holden" }, { id: "2", name: "Brody" }, { id: "3", name: "Daphne" }];
  const people = [{ id: "8", name: "AJ" }, { id: "9", name: "AJ Pettersen" }, { id: "7", name: "Emily" }, ...kids];
  const family = hypeFamily(kids, people);
  assert.deepEqual(family, { kids: ["Holden", "Brody", "Daphne"], parents: ["AJ", "Emily"] }, "first names, each once");
  const vikings = gameOn("Vikings", "football", local(27, 12), { skol: true });
  const show = hypeShow(vikings, family);
  assert.match(show, /At left couch, Holden! At right couch, Brody! At popcorn patrol, Daphne! And your coaches, AJ and Emily!/);
  assert.ok(show.endsWith(hypeScript(vikings)), "then the script, unchanged");
  assert.equal(hypeShow(vikings, hypeFamily()), hypeScript(vikings), "no kids known, just the script");
  assert.match(hypeLineup({ kids: ["Holden"], parents: ["Emily"] }), /your coach, Emily!/);
  const many = hypeLineup(hypeFamily("ABCDEFGH".split("").map((c, i) => ({ id: String(i), name: `${c}lex` }))));
  for (const [pattern, what] of NOT_SAID) assert.ok(!pattern.test(many), `the lineup never says ${what}`);
  assert.equal(many.match(/At /g).length, LINEUP_KIDS_MAX);
  for (const text of [...LINEUP_POSITIONS.map(position => `At ${position}, Holden!`), ...LINEUP_OPENERS, ...LINEUP_CLOSERS]) {
    for (const [pattern, what] of NOT_SAID) assert.ok(!pattern.test(text), `the lineup never says ${what}: ${text}`);
    assert.ok(!/tonight|evening|morning|afternoon|today/i.test(text), `right at any time of day: ${text}`);
  }
  // Every show begins with the network's name, from the summary, never written here; without a safe one it's left out.
  for (const game of [vikings, wolves]) {
    const first = hypeShowLines(game, { ...family, name: "Example" });
    assert.equal(first[0].text, "Live from the Example Sports Network!");
    assert.deepEqual(first.slice(1).map(line => line.text), hypeShowLines(game, family).map(line => line.text));
    for (const [pattern, what] of NOT_SAID) assert.ok(!pattern.test(first[0].text), `never says ${what}`);
  }
  for (const bad of [undefined, "", "Stopford", "Homer", "<b>", "Two Words", "http://x.co"]) assert.equal(networkLine(bad), null, String(bad));
  assert.equal(hypeFamily(kids, people, " Example ").name, "Example");
  assert.ok(!("name" in hypeFamily(kids, people, null)));
  for (const like of [/\bsocks?\b/i, /\bfoam\b/i]) assert.ok(!LINEUP_POSITIONS.some(position => like.test(position)), "nor what sounds like stop or Homie");
  assert.deepEqual(hypeFamily([{ id: "1", name: "<b>x</b>" }, { id: "2", name: "http://x.co" }, { id: "3", name: "" }]).kids, [], "only plain names");
  for (const line of hypeLines(show)) assert.ok(line.length <= HYPE_LINE_MAX);
  // Mixed up on each play: everyone is still called once, each with their own position.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const mixed = Array.from({ length: 400 }, () => hypeLineup(family, random));
  for (const lineup of mixed) {
    const called = [...lineup.matchAll(/At ([a-z ]+), (\w+)!/g)];
    assert.deepEqual(called.map(call => call[2]).sort(), ["Brody", "Daphne", "Holden"]);
    assert.equal(new Set(called.map(call => call[1])).size, 3);
    assert.match(lineup, /your coaches, (AJ and Emily|Emily and AJ)!/);
  }
  for (const name of family.kids) assert.ok(mixed.some(lineup => new RegExp(`^[^,]*(,[^,]*)?At [a-z ]+, ${name}!`).test(lineup)), `${name} is called first sometimes`);
  for (const text of [...LINEUP_OPENERS, ...LINEUP_CLOSERS, ...LINEUP_POSITIONS]) assert.ok(mixed.some(lineup => lineup.includes(text)), `heard sometimes: ${text}`);
  assert.ok(new Set(mixed).size > 390, "hardly ever the same twice");
  assert.deepEqual(family, { kids: ["Holden", "Brody", "Daphne"], parents: ["AJ", "Emily"] }, "the family itself isn't reordered");
  assert.ok(hypeLines(show).flatMap(line => speechParts(line)).length <= 20, "three fresh shows fit the hype's 60 parts a day");
}

// ── A speech for one real game, and the Skol chant ──
{
  const tonight = gameOn("Vikings", "football", local(26, 19), { skol: true });
  const speech = gameSpeech(tonight);
  assert.ok(speech && hypeShow(tonight, { kids: ["Holden"], parents: [] }).endsWith(speech), "tonight's own speech, after the lineup");
  assert.equal(gameSpeech(gameOn("Vikings", "football", local(27, 12))), null, "only on its date");
  assert.equal(gameSpeech(gameOn("Wolves", "basketball", local(26, 19))), null, "only its team");
  for (const text of Object.values(GAME_SPEECHES)) {
    for (const [pattern, what] of NOT_SAID) assert.ok(!pattern.test(text), `a game's speech never says ${what}: ${text.match(pattern)?.[0]}`);
    const lines = hypeLines(text);
    assert.equal(lines.join(" "), text);
    for (const line of lines) assert.ok(line.length <= HYPE_LINE_MAX);
  }
  const parts = hypeLines(hypeShow(tonight, { kids: ["Alex", "Blake", "Casey", "Drew", "Eli", "Finn"], parents: ["Gale", "Harper"] })).flatMap(line => speechParts(line));
  assert.ok(parts.length + 1 <= 20, `three fresh shows fit 60 parts a day ("Skol!" is one, then cached): ${parts.length + 1}`);
  assert.equal(skolRounds(tonight), SKOL_ROUNDS);
  assert.equal(skolRounds(gameOn("Vikings", "football", local(26, 19))), 0, "not without the server's word");
  assert.equal(skolRounds(wolves), 0);
  console.log(`tonight: ${hypeWords(hypeShow(tonight, { kids: ["A", "B", "C"], parents: ["D", "E"] }))} words, ${parts.length} parts`);
}

// ── A pregame show supplied for the game (two hosts) ──
{
  const show = [
    { role: "host", text: "Welcome to the pregame show, everybody!" },
    { role: "cohost", text: "I've got my popcorn. Tell me something good!" },
    ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "cohost" : "host", text: `Line number ${"a".repeat(i + 1)}. ${"And more to say here. ".repeat(3)}`.trim() })),
    { role: "host", text: "Let's go, Vikings!" },
  ];
  const vikings = gameOn("Vikings", "football", local(27, 12), { skol: true, show });
  assert.deepEqual(vikings.show, show);
  assert.equal(chantKey(vikings), chantKey(gameOn("Vikings", "football", local(27, 12))), "a show never makes it another game");
  const family = { kids: ["Holden", "Daphne"], parents: ["Emily", "AJ"] };
  const lines = hypeShowLines(vikings, family);
  const lineup = hypeLines(hypeLineup(family));
  const words = all => all.map(({ cue, lineup: _, ...line }) => line);
  assert.deepEqual(words(lines.slice(0, lineup.length)), lineup.map(text => ({ text, role: "host" })), "the lineup first, called by the show's host");
  assert.deepEqual(words(lines.slice(lineup.length)), show, "then the show, every line as it was written");
  assert.deepEqual(lines.map(line => line.lineup === true), lines.map((_, i) => i < lineup.length), "only the lineup is marked as one (everybody jumps)");
  assert.deepEqual(words(hypeShowLines(wolves, family)), [...lineup, ...hypeLines(hypeScript(wolves))].map(text => ({ text })), "no show: today's usual script, in no announcer's voice");
  // Mixed up on each play, only the lineup's lines change: everything after it is asked for word for word again, so it comes from the cache.
  for (const game of [vikings, wolves, gameOn("Vikings", "football", local(26, 19), { skol: true })]) {
    const after = new Set(Array.from({ length: 200 }, () => JSON.stringify(words(hypeShowLines(game, family, Math.random).filter(line => !line.lineup)))));
    assert.equal(after.size, 1, "a replay pays for the lineup only");
  }

  // The sounds: an arena for basketball, horn and drums only where the server allows "Skol!", claps for the rest.
  const wolvesShow = gameOn("Wolves", "basketball", local(27, 19), { show });
  assert.equal(hypeSounds(vikings).set, "viking");
  assert.equal(hypeSounds(wolvesShow).set, "basketball");
  assert.equal(hypeSounds(gameOn("Vikings", "football", local(27, 12), { show })), null, "football without the server's skol: claps");
  assert.equal(hypeSounds(gameOn("Vikings", "basketball", local(27, 12), { skol: true })).set, "basketball", "Skol is football's");
  for (const sport of ["football", "hockey", "baseball", "soccer"]) {
    const other = gameOn("Wild", sport, local(27, 19), { show });
    assert.equal(hypeSounds(other), null);
    assert.ok(hypeShowLines(other, family).every(line => !line.cue));
    assert.equal(openingMs(other), CLAPS_MS);
    assert.equal(closingMs(other), CLOSING_CLAPS_MS);
  }
  const cued = all => all.flatMap((line, i) => (line.cue ? [[i, line.cue]] : []));
  assert.deepEqual(cued(lines), [[lineup.length, "viking-skol-beat"]]);
  const arena = hypeShowLines(wolvesShow, family);
  const stings = cued(arena);
  assert.equal(stings.length, 2);
  assert.deepEqual(stings[0], [lineup.length, "basketball-sting"], "between the lineup and the show");
  assert.ok(stings[1][0] > lineup.length + show.length / 2 && stings[1][0] < arena.length - 1 && arena[stings[1][0]].role === "host", "past the middle, as the host picks it up");
  for (const game of [vikings, wolvesShow, wolves]) for (const people of [family, { kids: [], parents: [] }]) {
    const all = hypeShowLines(game, people);
    assert.ok(cued(all).length >= 1 && cued(all).length <= 2 && !all[0].cue, "one or two, never on top of the opener");
  }
  assert.equal(openingMs(wolvesShow), GAME_SOUND_MS["basketball-open"]);
  assert.equal(closingMs(wolvesShow), GAME_SOUND_MS["basketball-close"]);
  assert.equal(closingMs(vikings), SKOL_ROUNDS * GAME_SOUND_MS["viking-skol-beat"] + GAME_SOUND_MS["viking-close"]);
  assert.ok(SKOL_SAY_AT_MS > 0 && SKOL_SAY_AT_MS < SKOL_CLAP_AT_MS && SKOL_CLAP_AT_MS - SKOL_SAY_AT_MS < 400, "said just before the clap, so its vowel lands on it");
  assert.ok(TALK_OVER_MS < Math.min(...Object.values(GAME_SOUND_MS)));
  // The rookie: a third voice in the same show.
  const interview = [show[0], { role: "rookie", text: "I brought a cookie!" }, show[1]];
  assert.deepEqual(gameOn("Wolves", "basketball", local(23, 19), { show: interview }).show, interview);
  // Anything not quite right is no show at all, and the script plays.
  for (const bad of [
    "text", [], [show[0]], Array.from({ length: 25 }, () => show[0]), [show[0], { role: "marin", text: "Hi." }], [show[0], { text: "Hi." }],
    [show[0], { role: "host", text: "" }], [show[0], { role: "host", text: "a".repeat(201) }], [show[0], null],
  ]) assert.equal("show" in gameOn("Wolves", "basketball", local(23, 19), { show: bad }), false, JSON.stringify(bad)?.slice(0, 60));

  // Played from each second of the last five minutes before the start, by the player's own rule: it's always over by
  // the start (with a voice as slow as the estimate), the last line is said whenever anything is, in order, once.
  const play = (all, leftAtTap, game) => {
    const said = [];
    let over = openingMs(game); // when everything queued so far is over, from the tap
    const begins = [];
    let next = 0;
    let now = 0;
    while (next < all.length) {
      // Two lines are asked for ahead: at the tap, then as each line begins.
      if (said.length >= 2) now = begins[said.length - 2];
      const index = nextShowLine(all, next, leftAtTap - now, closingMs(game), over - now);
      if (index === null) break;
      said.push(index);
      begins.push(over);
      over += hypeStepMs(all[index]);
      next = index + 1;
    }
    return { said, endsAt: over };
  };
  for (const [game, all] of [[vikings, lines], [wolvesShow, arena]]) {
    const last = all.length - 1;
    const full = play(all, 15 * min, game);
    assert.deepEqual(full.said, all.map((_, i) => i), "with time to spare, all of it");
    assert.ok(full.endsAt < 4.5 * min, `${full.endsAt}`);
    for (let left = 0; left <= 5 * min; left += 1_000) {
      const { said, endsAt } = play(all, left, game);
      if (said.length === 0) { assert.ok(left < openingMs(game) + hypeStepMs(all[last])); continue; }
      assert.equal(said.at(-1), last, `tapped ${left / 1000} s before: the ending is always said`);
      assert.deepEqual(said.slice(0, -1), said.slice(0, -1).map((_, i) => i), "what's left out comes from the middle");
      assert.ok(endsAt <= left, `tapped ${left / 1000} s before the start, done ${Math.round(endsAt / 1000)} s after the tap`);
      if (said.length > 1) assert.ok(endsAt + closingMs(game) <= left, "with room for the big finish");
    }
  }
}

// ── The pop-up and the pill ──
{
  const popup = hypePopup(wolves);
  assert.equal(popup.key, chantKey(wolves));
  assert.equal(popup.kind, "game");
  assert.equal(popup.silent, true, "it arrives without a chime");
  assert.equal(popup.showMs, HYPE_POPUP_SHOW_MS);
  assert.ok(HYPE_POPUP_SHOW_MS >= HYPE_LEAD_MS + 2 * min, "up until the start, with room for a hype started at the last moment");
  assert.equal(popup.title, "Wolves · tip-off at 7:00");
  const pill = gamePill(wolves);
  assert.deepEqual(
    { key: pill.key, kind: pill.kind, text: pill.text, popupKey: pill.popupKey },
    { key: "game", kind: "game", text: "Wolves 7:00", popupKey: chantKey(wolves) },
  );
  assert.match(pill.label, /^Wolves, tip-off at 7:00\./);
}

// The pop-up's memory: its own time up (until the start), closed by the X, brought back by the pill.
{
  const item = hypePopup(wolves);
  const arrival = at - HYPE_LEAD_MS;
  let memory = popupMemoryAfter({}, [item], arrival);
  assert.deepEqual(memory[item.key], { seen: arrival, last: arrival, said: false, closed: false, showMs: HYPE_POPUP_SHOW_MS });
  // Past the usual five minutes, it's still up (any refresh along the way saves `last`).
  for (let now = arrival + min; now < at; now += min) memory = popupMemoryAfter(memory, [item], now) ?? memory;
  assert.equal(memory[item.key].closed, false, "still up at the start");
  assert.ok(popupShowing(memory[item.key], at - 1));
  assert.ok(!popupShowing({ ...memory[item.key], showMs: undefined }, at - 1), "an ordinary pop-up would have gone after five minutes");
  // An ordinary pop-up's memory is unchanged (no showMs).
  const rain = popupMemoryAfter({}, [{ key: "rain:1" }], arrival);
  assert.deepEqual(rain["rain:1"], { seen: arrival, last: arrival, said: false, closed: false });
  assert.ok(!popupShowing(rain["rain:1"], arrival + POPUP_SHOW_MS + 1));
  // Closed by the X; the pill brings it back, already said, up for its full time again.
  const closed = { ...memory, [item.key]: { ...memory[item.key], closed: true } };
  assert.ok(!popupShowing(closed[item.key], at - 5 * min));
  const back = popupMemoryReopened(closed, item.key, at - 5 * min);
  assert.ok(back && popupShowing(back[item.key], at - 5 * min));
  assert.deepEqual(back[item.key], { seen: at - 5 * min, last: at - 5 * min, said: true, closed: false, showMs: HYPE_POPUP_SHOW_MS });
  assert.equal(popupMemoryReopened(back, item.key, at - 4 * min), null, "nothing to do while it's up");
  assert.equal(popupMemoryReopened({}, item.key, at - 4 * min), null, "nor for one that never came");
}

// ── A show that opens early (the owner, 2026-12-29: 6:45 PM for a game at 7 PM or later) ──
{
  const early = (teamShort, sport, start, from = local(23, 18, 45), until = local(23, 19, 30), extra = {}) =>
    gameOn(teamShort, sport, start, { showAt: from.toISOString(), showUntil: until.toISOString(), ...extra });
  const late = early("Wolves", "basketball", local(23, 21, 30));
  assert.equal(hypeOpens(late), local(23, 18, 45).getTime());
  assert.equal(hypeOpens(wolves), at - HYPE_LEAD_MS);
  assert.equal(hypeWindow(late, local(23, 18, 45).getTime() - 1), "before");
  assert.equal(hypeWindow(late, local(23, 18, 45).getTime()), "open");
  assert.equal(hypeWindow(late, local(23, 19, 30).getTime() - 1), "open");
  for (const when of [local(23, 19, 30), local(23, 21, 15), local(23, 21, 25), local(23, 21, 30), local(23, 22)]) assert.equal(hypeWindow(late, when.getTime()), "over", "nothing at the real start");

  // Through the evening, minute by minute, in the hook's own order, with a reload (memory read back) each minute: one
  // pop-up at 6:45, no chant, whether or not it was played.
  for (const played of [false, true]) {
    let hypeMemory = JSON.stringify(null);
    const arrivals = [];
    const chants = [];
    for (let now = local(23, 17).getTime(); now < local(23, 23).getTime(); now += min) {
      const memory = readHypeMemory(hypeMemory);
      if (now >= showEnd(late) || hypeWindow(late, now) !== "open") continue;
      if (!hypeArrived(memory, late)) {
        if (arrivedLately(memory, late, now)) continue;
        arrivals.push(now);
        hypeMemory = JSON.stringify(hypeMemoryAfterArrival(memory, late, now));
      }
      if (played && now === local(23, 18, 50).getTime()) hypeMemory = JSON.stringify(hypeMemoryAfterPlay(readHypeMemory(hypeMemory), late, now));
      if (chantWindow(late, now) === "open") chants.push(now);
    }
    assert.deepEqual(arrivals, [local(23, 18, 45).getTime()]);
    assert.deepEqual(chants, []);
  }

  const popup = hypePopup(late);
  assert.equal(popup.title, "Wolves · tonight at 9:30");
  assert.equal(popup.showMs, 48 * min, "up for all of its time, with the usual room to spare");
  assert.equal(gamePill(late).text, "Wolves 9:30");
  assert.match(gamePill(late).label, /^Wolves, tip-off tonight at 9:30\./);

  // The usual scripts never say it's about to start: the real time instead, in every sport and script.
  for (const sport of Object.keys(HYPE_SCRIPTS)) {
    for (const [i] of HYPE_SCRIPTS[sport].entries()) {
      const day = [local(23 + i, 18, 45), local(23 + i, 19, 30)];
      const game = early("Wolves", sport, local(23 + i, 21, 30), ...day);
      const script = hypeScript(game);
      assert.doesNotMatch(script, /\bsoon\b|moments|minutes away|almost|coming up|right around|about to|game time, and|are (?:stretching|lacing|warming up, and)/i, `${sport} ${i}: ${script}`);
      assert.ok(script.split("tonight at 9:30").length >= 3, `${sport} ${i}: says when, near both ends`);
      assert.ok(!/[{}]/.test(script));
      const words = hypeWords(script);
      assert.ok(words >= 150 && words <= 190, `${sport} ${i}: ${words} words`);
      for (const [pattern, what] of NOT_SAID) if (what !== "a digit") assert.ok(!pattern.test(script), `${sport} ${i} never says ${what}`);
      for (const line of hypeLines(script)) assert.ok(line.length <= HYPE_LINE_MAX && /[.!?]$/.test(line), line);
      assert.match(hypeScript(early("Wolves", sport, local(23 + i, 15), local(23 + i, 13), local(23 + i, 13, 45))), /today at 3:00/);
      assert.doesNotMatch(hypeScript(gameOn("Wolves", sport, local(23 + i, 21, 30))), /tonight at/, "a usual one is as before");
    }
  }
  assert.match(hypeScript(early("Vikings", "football", local(23, 19, 15), undefined, local(23, 19, 15), { skol: true })), /Skol!$/);
}

// ── What stops a hype by itself: whenever its Stop would go (security review of #301) ──
// Its game leaving the summary (the pop-up, Stop, the X and Home's pill go with it).
{
  const key = chantKey(wolves);
  assert.equal(hypeLostItsGame(null, key, true), false, "nothing playing, nothing to stop");
  assert.equal(hypeLostItsGame(key, key, true), false, "its game still in the summary: it plays on");
  assert.equal(hypeLostItsGame(key, null, true), true, "no game in the summary (it started: the server sends only games ahead; or the Sports switch went off): it stops");
  assert.equal(hypeLostItsGame(key, chantKey(gameOn("Wolves", "basketball", local(23, 19, 30))), true), true, "the game moved: it stops");
  assert.equal(hypeLostItsGame(key, chantKey(gameOn("Wild", "hockey", local(23, 19))), true), true, "another game took its place: it stops");
  assert.equal(hypeLostItsGame(key, key, false), true, "no summary at all: it stops");

  // A tap 30 seconds before tip-off: the screen reads the summary every minute, and the server stops sending a game
  // once it has started. The first summary after the start has no game, so the hype stops then, at most a minute in.
  const summaryGame = now => (now < at ? key : null); // api-server lib/gameChant.ts: `game.at > nowMs`
  const tapped = at - 30_000;
  let stoppedAt = null;
  for (let read = tapped + 20_000; read < tapped + 2 * min && stoppedAt === null; read += min) {
    if (hypeLostItsGame(key, summaryGame(read), true)) stoppedAt = read;
  }
  assert.ok(stoppedAt !== null && stoppedAt >= at && stoppedAt - at <= min, `stopped ${(stoppedAt - at) / 1000} s after the start`);
}
// Its card pushed out: at most two pop-ups show, and someone at the door, a thermostat alert and "leave by" go first.
{
  const key = chantKey(wolves);
  assert.equal(hypeCardHidden(null, []), false, "nothing playing");
  assert.equal(hypeCardHidden(key, [key]), false);
  assert.equal(hypeCardHidden(key, ["doorbell:1", key]), false, "second of two: Stop still shows");
  assert.equal(hypeCardHidden(key, ["doorbell:1", "thermostat:1"]), true, "two ahead of it: no Stop, so it stops");
  assert.equal(hypeCardHidden(key, []), true, "no pop-ups at all");
}
// Something over its Stop: an overlay, a camera, or the night clock from 10 PM.
{
  assert.equal(hypeCovered(local(23, 21, 59), false, false), false, "9:59 PM, nothing over it: it plays on");
  assert.equal(hypeCovered(local(23, 22, 0), false, false), true, "10 PM: the night clock covers Stop, so it stops");
  assert.equal(hypeCovered(local(24, 5, 59), false, false), true, "still night");
  assert.equal(hypeCovered(local(24, 6, 0), false, false), false, "morning");
  assert.equal(hypeCovered(local(23, 19), true, false), true, "a full-screen overlay (a ringing timer, the bus countdown, a PIN pad)");
  assert.equal(hypeCovered(local(23, 19), false, true), true, "a camera view");
  // The night clock's hours (lib/kioskFrame.ts) are all quiet hours, so the quiet-hours stop always comes with it.
  assert.equal(NIGHT_CLOCK.startHour, 22);
  for (let hour = 0; hour < 24; hour++) {
    if (inNightClockHours(hour)) assert.ok(isQuietHour(local(23, hour)), `the night clock's ${hour}:00 is a quiet hour`);
  }
}

// ── What the screen remembers ──
{
  assert.equal(GAME_HYPE_KEY, "homehub.kiosk.gameHype");
  const empty = { arrived: {}, plays: {} };
  for (const raw of [null, undefined, "", "nonsense", "[]", "5", "{\"arrived\":5}", "{\"plays\":[1,2]}"]) assert.deepEqual(readHypeMemory(raw), empty, String(raw));
  const key = chantKey(wolves);
  const read = readHypeMemory(JSON.stringify({
    arrived: { [key]: at - 15 * min, "other": 5, "game:Wild:x": "soon", "game:Twins:y": -4 },
    plays: { [key]: [1, "two", at - 14 * min, at - 12 * min, at - 10 * min], "game:Wild:z": "nope", "nothing": [1] },
  }));
  assert.deepEqual(read, { arrived: { [key]: at - 15 * min }, plays: { [key]: [at - 14 * min, at - 12 * min, at - 10 * min] } }, "only games' keys and real times, three plays at most");
  assert.deepEqual(readHypeMemory(JSON.stringify(read)), read, "a round trip keeps it");

  // Arrival: remembered, so a reload shows it again without counting it anew; old games dropped.
  const old = gameOn("Wild", "hockey", local(20, 19));
  let memory = hypeMemoryAfterArrival(empty, old, old.at - 15 * min);
  memory = hypeMemoryAfterPlay(memory, old, old.at - 14 * min);
  assert.ok(hypeArrived(memory, old) && !hypeArrived(memory, wolves));
  memory = hypeMemoryAfterArrival(memory, wolves, at - 15 * min);
  assert.ok(hypeArrived(memory, wolves));
  assert.ok(!hypeArrived(memory, old) && !(chantKey(old) in memory.plays), `games older than ${CHANT_KEEP_MS / hour} hours are dropped`);

  // Plays: at most three per game on this screen, counted at the start.
  assert.equal(HYPE_PLAYS_PER_GAME, 3);
  assert.equal(hypePlaysLeft(memory, wolves), 3);
  for (const [i, when] of [at - 14 * min, at - 12 * min, at - 9 * min].entries()) {
    memory = hypeMemoryAfterPlay(memory, wolves, when);
    assert.equal(hypePlaysLeft(memory, wolves), 2 - i);
  }
  assert.equal(hypePlaysLeft(memory, wolves), 0, "none left after three");
  memory = hypeMemoryAfterPlay(memory, wolves, at - 2 * min);
  assert.equal(memory.plays[chantKey(wolves)].length, 3, "never more than three kept");
  const twins = gameOn("Twins", "baseball", local(23, 20));
  assert.equal(hypePlaysLeft(memory, twins), 3, "another game has its own three");

  // The chant gives way: none for a game that was hyped; another game's hype holds it for ten minutes.
  assert.ok(hypedThisGame(memory, wolves) && hypeQuietsChant(memory, wolves, at + 5 * hour));
  const hypedOnce = hypeMemoryAfterPlay(empty, wolves, at - 12 * min);
  assert.ok(hypedLately(hypedOnce, at - 12 * min + HYPE_QUIETS_CHANT_MS - 1));
  assert.ok(!hypedLately(hypedOnce, at - 12 * min + HYPE_QUIETS_CHANT_MS));
  assert.ok(!hypedLately(hypedOnce, at - 13 * min), "a play in the future (a clock set back) doesn't count");
  // The Twins at 6:58: their chant (6:53) comes five minutes after the Wolves' hype (6:48).
  const lateTwins = gameOn("Twins", "baseball", local(23, 18, 58));
  assert.ok(hypeQuietsChant(hypedOnce, lateTwins, lateTwins.at - 5 * min), "another game, within ten minutes of a hype");
  assert.ok(!hypeQuietsChant(hypedOnce, twins, twins.at - 5 * min), "another game, long after");
  assert.ok(!hypeQuietsChant(empty, wolves, at - 5 * min), "no hype, the chant as before");
}

// ── The arrival guard: strangers' calendar events can't make it pop up more than the chant ──
// A run of game-shaped events every 10 minutes for two days (anyone's invitations, or a published feed),
// with a server that names a new game each time (the worst case). The hook's order: the fifteen minutes,
// arrived already, the guard, then it arrives; the chant five minutes before, only for a game that arrived,
// and not for one that was hyped.
{
  const dayStart = local(23, 0).getTime();
  function screen(gameAt, from, to, tapAt = () => false) {
    let hypeMemory = readHypeMemory(null);
    let chantMemory = readChantMemory(null);
    const arrivals = [];
    const chants = [];
    const plays = [];
    for (let now = from; now < to; now += min) {
      const game = chantGame(gameAt(now));
      if (!game || hypeWindow(game, now) !== "open") continue;
      if (!hypeArrived(hypeMemory, game)) {
        if (arrivedLately(hypeMemory, game, now)) continue;
        hypeMemory = hypeMemoryAfterArrival(hypeMemory, game, now);
        arrivals.push({ team: game.teamShort, at: now });
      }
      // Someone taps "Hype us up!" (only while the pop-up is up, with plays left).
      if (tapAt(game, now) && hypePlaysLeft(hypeMemory, game) > 0) {
        hypeMemory = hypeMemoryAfterPlay(hypeMemory, game, now);
        plays.push({ key: chantKey(game), at: now });
      }
      if (chantSaid(chantMemory, game) || chantWindow(game, now) !== "open" || chantedLately(chantMemory, game, now)) continue;
      if (hypeQuietsChant(hypeMemory, game, now)) continue;
      chantMemory = chantMemoryAfter(chantMemory, game, now);
      chants.push({ team: game.teamShort, at: now });
    }
    return { arrivals, chants, plays };
  }
  const teams = [["Wolves", "basketball"], ["Wild", "hockey"], ["Twins", "baseball"], ["Vikings", "football"]];
  for (const mixed of [false, true]) {
    const starts = [];
    for (let t = dayStart + 5 * min, i = 0; t < dayStart + 48 * hour; t += 10 * min, i++) starts.push({ at: t, team: mixed ? teams[i % teams.length] : teams[0] });
    const nextGame = now => {
      const next = starts.find(start => start.at > now);
      return next ? { teamShort: next.team[0], sport: next.team[1], startsAt: new Date(next.at).toISOString() } : null;
    };
    // Someone taps the button every minute the pop-up is up: still three plays a game at most.
    const { arrivals, chants, plays } = screen(nextGame, dayStart, dayStart + 48 * hour, () => true);
    const label = mixed ? "mixed" : "one team";
    assert.ok(arrivals.length > 0, "it still pops up");
    for (const arrival of arrivals) {
      const day = arrivals.filter(other => other.at <= arrival.at && arrival.at - other.at < 24 * hour);
      assert.ok(day.length <= CHANTS_PER_DAY, `at most three pop-ups in any 24 hours (${label})`);
      const before = arrivals.filter(other => other.team === arrival.team && other.at < arrival.at).at(-1);
      assert.ok(!before || arrival.at - before.at >= 2 * hour, `one per team every two hours (${label})`);
    }
    assert.equal(arrivals.length, 6, `three a day over two days (${label})`);
    const perGame = new Map();
    for (const play of plays) perGame.set(play.key, (perGame.get(play.key) ?? 0) + 1);
    assert.ok([...perGame.values()].every(count => count <= HYPE_PLAYS_PER_GAME), "three plays a game at most");
    assert.ok(plays.length <= arrivals.length * HYPE_PLAYS_PER_GAME, `at most nine plays a day (${label})`);
    assert.equal(chants.length, 0, "every game was hyped, so no chant");
    // Without taps, the chant comes for games that arrived, and only those.
    const quiet = screen(nextGame, dayStart, dayStart + 48 * hour);
    assert.equal(quiet.chants.length, quiet.arrivals.length, `a chant per pop-up (${label})`);
    for (const chant of quiet.chants) assert.ok(quiet.arrivals.some(arrival => arrival.team === chant.team && chant.at - arrival.at <= HYPE_LEAD_MS), "only after its pop-up");
  }
  // One real game: the pop-up at fifteen minutes, a hype at twelve, no chant at five.
  const one = screen(() => ({ teamShort: "Wolves", sport: "basketball", startsAt: new Date(at).toISOString() }), at - hour, at + hour, (game, now) => now === at - 12 * min);
  assert.deepEqual(one.arrivals.map(arrival => at - arrival.at), [15 * min]);
  assert.deepEqual(one.plays.map(play => at - play.at), [12 * min]);
  assert.equal(one.chants.length, 0);
  // Not tapped: the chant at five minutes, as before.
  const untapped = screen(() => ({ teamShort: "Wolves", sport: "basketball", startsAt: new Date(at).toISOString() }), at - hour, at + hour);
  assert.deepEqual(untapped.chants.map(chant => at - chant.at), [5 * min]);
}

// ── The wiring: what starts it, what stops it, and that it counts as the screen's own sound ──
{
  const read = path => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const player = read("components/kiosk/kioskGameHypePlayer.ts");
  const hook = read("components/kiosk/useKioskGameChant.ts");
  const wake = read("components/kiosk/KioskWake.tsx");
  const popups = read("components/kiosk/KioskPopups.tsx");
  const button = read("components/kiosk/KioskGameHype.tsx");
  const audio = read("lib/kioskAudio.ts");
  const home = read("components/kiosk/KioskHomeTab.tsx");
  const body = (source, start) => {
    const from = source.indexOf(start);
    assert.ok(from >= 0, `found ${start}`);
    const next = source.indexOf("\nexport ", from + 1);
    return source.slice(from, next < 0 ? undefined : next);
  };

  // Starting: none while busy, outside the fifteen minutes, in quiet hours or with no plays left; sound unlocked
  // in the tap; the play counted before any sound; the screen counts as making sound until it ends.
  const start = body(player, "export async function startGameHype");
  const order = [
    "state.busy", 'other ? other.open(Date.now()) : hypeWindow(game, Date.now()) === "open"', "isQuietHour(new Date())", "hypePlaysLeftNow(game) <= 0",
    "await kioskAudioReady()", "countPlay(game)", 'stopSpeaking("chant")', "release = holdKioskSound()", "await playHype(",
  ].map(text => start.indexOf(text));
  assert.ok(order.every(index => index > 0) && order.every((index, i) => i === 0 || index > order[i - 1]), `start order: ${order}`);
  assert.match(player, /const other = otherShow\(game\);\s*if \(!other\) return writeHypeMemory\(hypeMemoryAfterPlay\(readHypeMemoryNow\(\), game, Date\.now\(\)\)\);/, "a real game's play is counted; the sample's and the news's never among them");
  assert.match(player, /return other \? other\.left\(stored\(other\.key\)\) : hypePlaysLeft\(readHypeMemoryNow\(\), game\);/);
  assert.match(player, /if \(game\.sample\) \{\s*return \{ key: SAMPLE_PLAYS_KEY, open: hypeSampleOpen, left: raw => samplePlaysLeft\(readSamplePlays\(raw\)\)/);
  assert.match(player, /if \(day\) return \{ key: NEWS_PLAYS_KEY, open: now => now < game\.at - NEWS_NEEDS_MS, left: raw => newsPlaysLeft\(raw, day\)/);
  // A camera view, any data-kiosk-overlay (the bus countdown, a ringing timer's overlay) or the night clock (10 PM)
  // stops it, looked at every half second while it plays.
  assert.match(start, /setInterval\(\(\) => \{\s*if \(stopped\(\)\) window\.clearInterval\(watch\);\s*(?:\/\/[^\n]*\n\s*)*else if \(Date\.now\(\) >= showEnd\(game\) \|\| hypeCovered\(new Date\(\), overlayOverShow\(\), kioskCameraOpen\(\)\)\) stopGameHype\(\);\s*\}, WATCH_MS\);/);
  assert.match(player, /const WATCH_MS = 500;/);
  // Talk starting stops every line at once: that ends the hype too.
  assert.match(start, /const stopped = \(\) => run !== token \|\| kioskSpeechStoppedAll\(\) !== allStops;/);
  assert.match(start, /onKioskSpeechStoppedAll\(\(\) => \{ if \(run === token\) stopGameHype\(\); \}\)/, "at once, drums and crowd too");
  assert.match(player, /speak\(line\.text, HYPE_OWNER, heardAt => \{\s*entry\.beganAt \?\?= Date\.now\(\);\s*if \(!stopped\(\)\) \{\s*shown = stageLine\([^\n]*\);[^}]*\}\s*showing = \{ line, at: Date\.now\(\) \};\s*fill\(\);\s*\}, \{ prefetch: true, purpose: game\.news \? "news" : "hype", role: line\.role, after, before, keep: isShowFixedLine\(line\.text, family\.name\), names \}\)/, "each line asked for ahead, marked as hype or news");
  // Nothing the hype waits for can hold it (or the speech queue) up: a cue gives way to Stop and to a longest time.
  assert.match(player, /Promise\.race\(\[played, halted, sleep\(GAME_SOUND_MS\[name\] \+ 3_000\)\]\)/);
  const stop = body(player, "export function stopGameHype");
  for (const text of ["run++", "halt()", "stopSpeaking(HYPE_OWNER)", "stopClaps()", "stopGameSounds()", "release?.()", "stageDown()", "set({ playing: null })"]) assert.ok(stop.includes(text), `Stop does ${text}`);

  // The hook: the X (onClose), Talk, a ringing timer, cooking or a PIN pad (busy) stop the hype with the chant.
  const stopFn = hook.slice(hook.indexOf("const stop = useCallback("), hook.indexOf("}, []);", hook.indexOf("const stop = useCallback(")));
  assert.ok(stopFn.includes("stopGameHype()"), "stop() stops the hype");
  assert.match(hook, /useEffect\(\(\) => \{ if \(busy\) stop\(\); \}, \[busy, stop\]\);/);
  assert.match(hook, /useEffect\(\(\) => \{ publishGameHype\(offered, busy, also\); \}, \[offered, busy, also\]\);/);
  assert.match(hook, /gameHypePlaying\(\)\)\s*\n?\s*\.finally/, "a hype started meanwhile stops the chant");
  assert.match(hook, /useEffect\(\(\) => \(\) => \{ stop\(\); publishGameHype\(null, false\); \}, \[stop\]\);/, "leaving the wall screen stops it");
  // Its game leaving the summary (started, moved, Sports off, no summary) stops it, from the same item the pop-up is.
  assert.match(
    hook,
    /useEffect\(\(\) => \{ if \(hypeLostItsGame\(hype\.playing, playingFor, enabled\)\) stopGameHype\(\); \}, \[hype\.playing, playingFor, enabled\]\);/,
    "its game leaving the summary stops it",
  );
  assert.match(hook, /const item = useMemo\(\(\) => \(parsed \? hypePopup\(parsed\) : null\), \[parsed\]\);/);
  assert.match(hook, /const popups = useMemo\(\(\) => \(upNow && item \? \[item\] : \[/);
  // Its card pushed out of the two pop-ups shown stops it, from the same `shown` the cards are drawn from.
  assert.match(popups, /const shown = open\.slice\(0, 2\);\s*\n(?:\s*\/\/[^\n]*\n)*\s*const hype = useGameHype\(\);\s*const hypeHidden = hypeCardHidden\(hype\.playing, shown\.map\(item => item\.key\)\);\s*useEffect\(\(\) => \{ if \(hypeHidden\) stopGameHype\(\); \}, \[hypeHidden\]\);/);
  assert.ok(popups.indexOf("const hypeHidden") < popups.indexOf("if (open.length === 0) return null;"), "above the early return");
  assert.match(popups, /\{shown\.map\(item => \{/);

  // Saying "stop": the wake listener ends the hype (after its PIN pad and cooldown checks), not only a ringing timer.
  const stopHandler = wake.slice(wake.indexOf('message.type === "stop"'), wake.indexOf('message.type === "stop"') + 900);
  const heard = ["pausedForPage()", "ringingRef.current", "gameHypePlaying()", "stopGameHype()"].map(text => stopHandler.indexOf(text));
  assert.ok(heard.every(index => index > 0) && heard.every((index, i) => i === 0 || index > heard[i - 1]), `stop handler: ${heard}`);

  // A drum or a horn isn't its name: no wake (or false-wake count) from a cue, while "stop" still works through it.
  const wakeHandler = wake.slice(wake.indexOf('message.type === "wake"'));
  const wakeOrder = ["pausedForPage()", "if (gameCuePlaying()) return;", "wakeHeard("].map(text => wakeHandler.indexOf(text));
  assert.ok(wakeOrder.every((index, i) => index > 0 && (i === 0 || index > wakeOrder[i - 1])), `wake handler: ${wakeOrder}`);
  assert.ok(!stopHandler.slice(0, stopHandler.indexOf("stopGameHype()")).includes("gameCuePlaying"));

  // The pop-up: only the X closes the game's (its button sits in it); the X stops the hype (onClose).
  assert.match(popups, /item\.kind === "game" \? \(/);
  assert.match(popups, /<KioskGameHypeButton popupKey=\{item\.key\} now=\{now\} news=\{item\.news\} \/>/);
  assert.match(popups, /game: Megaphone/, "the pill has its picture");
  assert.match(popups, /export function reopenPopup\(key: string\)/);
  assert.match(home, /gamePillItem && !gameUp && <HomePillButton key="game" pill=\{gamePillItem\}[^\n]*reopenPopup\(gamePillItem\.popupKey!\)/);

  // The button: at least 48 px tall, words wrap (nothing cut off), one size whether it says "Hype us up!" or Stop.
  assert.match(button, /min-h-14/);
  assert.ok(!/truncate|line-clamp|text-ellipsis|whitespace-nowrap/.test(button), "nothing cut off");
  assert.equal((button.match(/break-words/g) ?? []).length, 2, "both labels wrap between words");
  assert.ok((button.match(/col-start-1 row-start-1/g) ?? []).length >= 4, "both labels (and icons) share one spot");
  assert.match(button, /isQuietHour\(now\)/, "no button 10 PM–6 AM");
  assert.match(button, /\(hypeOffered\(hype, popupKey\)\?\.left \?\? 0\) <= 0/, "none once the plays are used");

  // The screen's own sound while it plays (no cheer, chant or follow-up listen starts in a gap), but the wake
  // listener keeps hearing the room (only chimes and alarms pause it), so "stop" and the name still work.
  assert.match(body(audio, "export function kioskMakingSound"), /soundHolds > 0/);
  assert.ok(!/soundHolds/.test(body(audio, "export function kioskChiming")), "the listener isn't paused by it");
  assert.ok(!/soundHolds/.test(body(audio, "export function kioskRingingOrChiming")));
  // Its parts are marked for the server's hype cap.
  assert.match(audio, /JSON\.stringify\(line\?\.hype \? \{ text, \[line\.news \? "news" : "hype"\]: true, role: line\.role \} : \{ text \}\)/);
  // Both announcers have their own voices: never kept, looked up, or allowed to drop the household's kept lines.
  assert.match(audio, /const announcer = line\?\.role !== undefined;\s*const kept = announcer \? null : rememberedSpeech\(text\);/);
  assert.match(audio, /if \(!announcer\) noteSpeechVoice\(voice\);/);
  assert.match(audio, /if \(whole && !announcer && /);
  // "Tablet's own voice": both are still the server's, so the two sound different.
  assert.equal((audio.match(/tabletVoiceInUse\(\) && !line\.role/g) ?? []).length, 2);
}

console.log("kiosk game hype tests passed");

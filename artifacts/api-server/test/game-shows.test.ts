// Pregame shows supplied for a game (lib/gameShowRules.ts; "Hype us up!" with two hosts): what a show may hold,
// what the wall screen gets and when, a supplied game as today's game, the co-host's voice, and the caps.
import assert from "node:assert/strict";
import { gameToday, householdTeam, type FamilyEventLike } from "../src/lib/gameChant";
import {
  SHOW_LINES_MAX, SHOW_LINE_CHARS, SHOW_SEND_MS, SHOW_TOTAL_CHARS, checkShowText, cleanShowId, gameWithShow, listenedForWord, parseGameShow, sameShow,
} from "../src/lib/gameShowRules";
import { DEFAULT_TEAMS } from "../src/lib/kioskTicker";
import { HYPE_SPEECH_RULES, NEWS_SPEECH_RULES, takeVoiceSlot } from "../src/lib/voiceLimits";
import { SPEECH_STYLES, SPEECH_VOICES, isShowVoiceRole, isSpeechStyle, readAloudRules, showSound, speechParts, speechSoundId } from "../src/lib/voiceSpeech";
import { chantGame } from "../../home-hub-web/src/lib/kioskGameChant.ts";
import { SAMPLE_SHOW } from "../../home-hub-web/src/lib/kioskHypeSample.ts";
import { NEWS_SIZE } from "../../home-hub-web/src/lib/kioskNewsShow.ts";
import { HYPE_LEAD_MS, hypeFamily, hypeLineMs, hypeLineup, hypeLines, hypeShowLines, networkLine } from "../../home-hub-web/src/lib/kioskGameHype.ts";

const MINUTE = 60_000;
const NOW = new Date("2027-01-03T15:00:00Z");
const START = "2027-01-03T12:00:00-06:00";
const LINES = [
  { role: "host", text: "Welcome to the pregame show! Kickoff is almost here." },
  { role: "cohost", text: "I can't wait! It's a big one: ten wins, and one more gets them in." },
  { role: "host", text: "Let's go, Vikings!" },
];
const body = (extra: Record<string, unknown> = {}) => ({ team: "Vikings", startsAt: START, lines: LINES, ...extra });
const parse = (value: unknown, teams = DEFAULT_TEAMS) => parseGameShow(value, teams, NOW);
const error = (value: unknown, teams = DEFAULT_TEAMS) => {
  const result = parse(value, teams);
  assert.ok(!result.ok, `refused: ${JSON.stringify(value).slice(0, 120)}`);
  return result.error;
};

// ── A good one, and what it's stored as ──
{
  const result = parse(body());
  assert.ok(result.ok);
  assert.deepEqual(result.value, { team: "Vikings", sport: "football", startsAt: "2027-01-03T18:00:00.000Z", lines: LINES });
  const again = parse(body({ team: "minnesota vikings", startsAt: "2027-01-03T18:00:00Z", lines: LINES.map(line => ({ ...line, text: ` ${line.text.replace("'", "’")}  `, extra: 1 })) }));
  assert.ok(again.ok && sameShow(result.value, again.value), "the full name, another zone, curly quotes and spaces: the same show");
  assert.ok(!sameShow(result.value, { ...result.value, lines: [...LINES].reverse() as never }));
}

// ── Refused, with words that say what to change ──
assert.match(error(body({ team: "Packers" })), /one of the household's Sports teams.*Vikings/);
assert.match(error(body(), []), /none are set/);
assert.match(error(body({ sport: "hockey" })), /sport must be what the Vikings play: football/);
assert.match(error(body({ startsAt: "2027-01-03 12:00" })), /with its zone/);
assert.match(error(body({ startsAt: "2027-01-03T08:59:00-06:00" })), /has passed/);
assert.match(error(body({ startsAt: "2027-02-03T12:00:00-06:00" })), /14 days/);
for (const lines of [undefined, "x", [], [LINES[0]], Array.from({ length: SHOW_LINES_MAX + 1 }, () => LINES[0])]) assert.match(error(body({ lines })), /lines must be 2 to 24/);
assert.match(error(body({ lines: [LINES[0], { role: "marin", text: "Hi there." }] })), /Line 2: role must be "host", "cohost" or "rookie"/);
{
  const long = Array.from({ length: 14 }, () => ({ role: "host", text: `${"word ".repeat(34)}end.` }));
  assert.match(error(body({ lines: long })), new RegExp(`${SHOW_TOTAL_CHARS} is the most`));
  // Every problem at once, each with its line.
  const both = error(body({ lines: [{ role: "host", text: "They can't be stopped!" }, LINES[1], { role: "cohost", text: "x".repeat(SHOW_LINE_CHARS + 1) }] }));
  assert.match(both, /Line 1 says "stopped".*Line 3 is 181 characters; 180 is the most/);
}
for (const team of ["Golden Gophers", "Minnesota Golden Gophers"]) {
  const gophers = householdTeam([{ league: "college-football", name: team }, { league: "mens-college-basketball", name: team }], team);
  if (gophers && gophers.sports.length > 1) assert.match(error(body({ team }), [{ league: "college-football", name: team }, { league: "mens-college-basketball", name: team }] as never), /add sport/);
}

// ── Words the wake listener hears ──
for (const text of ["Stop!", "unstoppable", "a nonstop drive", "the spotlight", "top seed", "on tops", "dropped", "shopping", "stomping", "turnover", "it turns", "home field", "hometown", "Homie", "Hey, homey", "STÓP", "ＳＴＯＰ"]) {
  assert.ok(listenedForWord(text), `caught: ${text}`);
}
for (const text of ["He stands tall", "They return the kick", "a home-less word".replace("home-less", "harmless"), "a three-run homer", "Autopilot", "Christopher", "atop"]) {
  assert.equal(listenedForWord(text), null, `fine: ${text}`);
}

// ── Plain words only ──
for (const text of [
  "Go to www.example.com now.", "See example.com today.", "Hi <b>there</b>.", "Hi {there}.", "Skol \u{1F3C8}!", "Hidden\u200b words.", "Gо Vikings!" /* a Cyrillic о */, "a@b.co says hi.",
  "No ending", "...", "", "   ", 5, null, "Paused.", "Volume 5.",
]) assert.equal(checkShowText(text).ok, false, `refused: ${String(text)}`);
for (const text of ["It's 7:15, and he's thrown for 3,412 yards!", "José said, \"Let's go!\"", "St. Paul's own - ready?", "The U.S. is watching (really)."]) assert.equal(checkShowText(text).ok, true, `fine: ${text}`);

// Look-alikes and invisible characters that could hide a word from moderation or the wake words.
for (const text of [
  "Please \uA731\u1D1B\u1D0F\u1D18 now.", "We will \u1D0B\u026A\u029F\u029F them all today.", "We will \u0251tt\u0251ck them.", "Hey hom\u0131e, hello there.",
  "We ki\u034Fll it.", "We ki\uFE0Fll it.", "We ki\uFEFFll it.", "We ki\u200Dll it.", "We ki\u00ADll it.", "We \u0138ill it.", "We \u0199ill it.", "We k\u0196ll it.", "Wow\u01C3 Great.",
  "We \u01A8ing.", "Three \u00D7 two.", "Six \u00F7 two.", "x\u0302 marks it.",
]) assert.equal(checkShowText(text).ok, false, `refused: ${JSON.stringify(text)}`);
// Of the whole range, only letters that are A to Z under their accents, or on the short list.
{
  const extra: string[] = [];
  for (let code = 0xC0; code <= 0x24F; code++) {
    const char = String.fromCharCode(code);
    if (checkShowText(`Go ${char} go.`).ok && !/^[A-Za-z]+\p{M}*$/u.test(char.normalize("NFKD"))) extra.push(char);
  }
  assert.deepEqual(extra.sort(), [..."ßæœøłđðþÆŒØŁĐÐÞ"].sort());
}
// A stroke through a letter doesn't hide a word either.
for (const text of ["st\u00F8p", "\u0111rop", "h\u00F8me", "\u00D0rop"]) assert.ok(listenedForWord(text), text);
// Ordinary accented names, typed either way, are the same line.
for (const name of ["José Ramírez", "Nikola Jokić", "Luka Dončić", "Kirill Kaprizov", "Mikko Rantanen", "Peyton Müller", "Søren Łukasz", "Joel Eriksson Ek", "Dāvis Bertāns", "Şengün", "Åke Nuñez", "Weiß", "Þór"]) {
  const line = `Watch ${name} tonight!`;
  const composed = checkShowText(line.normalize("NFC"));
  assert.deepEqual(composed, { ok: true, text: line.normalize("NFC") }, name);
  assert.deepEqual(checkShowText(line.normalize("NFD")), composed, `${name}, decomposed`);
}

for (const id of ["game-2027-01-03", "a", "A.b_c-9"]) assert.equal(cleanShowId(id), id);
for (const id of ["", "-a", "a b", "a/b", "x".repeat(81), 5, "é"]) assert.equal(cleanShowId(id), null);

// ── The rookie, and the one-day sample's lines (home-hub-web lib/kioskHypeSample.ts) keep a supplied show's rules ──
{
  const interview = parse(body({ lines: [LINES[0], { role: "rookie", text: "I brought a cookie!" }, LINES[2]] }));
  assert.ok(interview.ok && interview.value.lines[1].role === "rookie");
  const sample = parse(body({ lines: SAMPLE_SHOW }));
  assert.ok(sample.ok, sample.ok ? "" : sample.error);
}

// ── A supplied game is today's game, calendar or not ──
{
  const ZONE = "America/Chicago";
  const supplied = { team: "Vikings", sport: "football" as const, startsAt: "2027-01-03T18:00:00.000Z" };
  const event = (title: string, start: string, end: string | null = null): FamilyEventLike => ({ title, start, end, allDay: false, kind: "family" });
  const today = (family: FamilyEventLike[], schedules: FamilyEventLike[] = [], shows = [supplied], now = NOW, teams = DEFAULT_TEAMS) =>
    gameToday({ teams, family, schedules, supplied: shows, now, timeZone: ZONE });
  assert.deepEqual(today([]), { teamShort: "Vikings", sport: "football", startsAt: supplied.startsAt, skol: true }, "no calendar has it");
  const copies = today([event("Vikings game", "2027-01-03T17:30:00.000Z")], [event("Minnesota Vikings vs Chicago Bears", "2027-01-03T18:05:00.000Z")]);
  assert.equal(copies?.startsAt, supplied.startsAt, "one game, at the supplied time");
  assert.equal(today([], [event("Minnesota Vikings vs Chicago Bears", "2027-01-03T17:30:00.000Z")], [supplied], new Date("2027-01-03T18:01:00Z")), null, "once it starts, no copy brings it back");
  assert.equal(today([event("Hockey practice", "2027-01-03T17:30:00.000Z", "2027-01-03T19:00:00.000Z")]), null, "still only when the family is in");
  assert.equal(today([], [], [{ ...supplied, startsAt: "2027-01-04T18:00:00.000Z" }]), null, "tomorrow's isn't today's");
  assert.equal(today([], [], [supplied], NOW, DEFAULT_TEAMS.filter(team => !/Vikings/.test(team.name))), null, "a team taken out of Settings takes its games along");

  // ── What the screen gets, and when ──
  const game = today([])!;
  const start = Date.parse(supplied.startsAt);
  const shows = [{ ...supplied, lines: LINES, id: "secret-id", updatedAt: "x" }];
  assert.equal(gameWithShow(null, shows, NOW), null);
  assert.deepEqual(gameWithShow(game, shows, new Date(start - SHOW_SEND_MS - 1)), game, "no lines until shortly before");
  const sent = gameWithShow(game, shows, new Date(start - SHOW_SEND_MS));
  assert.deepEqual(sent, { ...game, show: LINES }, "then the lines, and nothing else of the show");
  assert.ok(SHOW_SEND_MS >= HYPE_LEAD_MS + MINUTE, "there when the button comes, with the screen reading once a minute");
  assert.deepEqual(gameWithShow({ ...game, teamShort: "Wild" }, shows, new Date(start - MINUTE)), { ...game, teamShort: "Wild" }, "never another team's");
  const tampered = [{ ...supplied, lines: [LINES[0], { role: "host", text: "Read this: evil.example.com." }] }];
  assert.deepEqual(gameWithShow(game, tampered, new Date(start - MINUTE)), game, "a stored show that doesn't pass is left out whole");
  assert.deepEqual(chantGame(sent)?.show, LINES, "and the screen takes it as sent");
}

// ── The two announcers: always two different voices, each with its own delivery, whatever the household picked ──
{
  const host = showSound("host");
  const cohost = showSound("cohost");
  const rookie = showSound("rookie");
  assert.deepEqual([host.voice, cohost.voice, rookie.voice], ["coral", "cedar", "verse"], "one bright, one deep, one bouncy");
  const household = new Set(SPEECH_VOICES.flatMap(voice => SPEECH_STYLES.map(style => speechSoundId({ voice, style }))));
  for (const sound of [host, cohost, rookie]) {
    assert.ok(SPEECH_VOICES.includes(sound.voice));
    assert.ok(!household.has(speechSoundId(sound)), "never the same sound as a household's, so no cache mixes them");
    assert.ok(!isSpeechStyle(sound.style), "not something Settings can pick");
    // The read-exactly rules are the same bytes; only the last line, how it's said, differs.
    const rules = readAloudRules(sound.style).split("\n");
    assert.deepEqual(rules.slice(0, -1), readAloudRules("calm").split("\n").slice(0, -1));
    const delivery = rules.at(-1)!;
    for (const words of [/TV pregame booth/, /original character: never imitate or impersonate any real person/, /words stay exactly the same: add no words, sounds, laughs or catchphrases/, /never shouting, mocking or scary/]) assert.match(delivery, words);
  }
  assert.equal(new Set([host, cohost, rookie].map(speechSoundId)).size, 3);
  assert.equal(new Set([host, cohost, rookie].map(sound => readAloudRules(sound.style))).size, 3);
  assert.match(readAloudRules(rookie.style), /made-up cartoon rookie/, "a character, never a real player");
  assert.ok(isShowVoiceRole("rookie"));
  for (const bad of ["marin", "Host", "Rookie", "player", "", null, undefined, ["host"], "constructor"]) assert.ok(!isShowVoiceRole(bad), String(bad));
}

// ── The longest show against the caps ──
{
  const kids = ["Alexandria", "Bartholomew", "Christiana", "Dominique", "Evangeline", "Ferdinand"].map((name, i) => ({ id: String(i), name }));
  const family = hypeFamily(kids, [{ id: "p1", name: "Gwendolyn" }, { id: "p2", name: "Harrison" }], "Example");
  const per = Math.floor(SHOW_TOTAL_CHARS / SHOW_LINES_MAX);
  const longest = parse(body({ lines: Array.from({ length: SHOW_LINES_MAX }, (_, i) => ({ role: i % 2 ? "cohost" : "host", text: `${String.fromCharCode(65 + i)}${"a ".repeat(per)}`.slice(0, per - 1) + "." })) }));
  assert.ok(longest.ok);
  // The lineup is mixed up on each play: the longest of many.
  const lineup = Math.max(...Array.from({ length: 5_000 }, () => hypeLines(hypeLineup(family, Math.random)).length));
  const network = networkLine(family.name)!;
  const parts = 1 + lineup + SHOW_LINES_MAX + 2; // the network's name first, and "Skol!" by each of the two
  assert.ok(parts <= 34, `${parts} parts at most, as lib/voiceLimits.ts says`);
  const game = chantGame({ teamShort: "Vikings", sport: "football", startsAt: START, skol: true, show: longest.value.lines })!;
  // Asked for as the screen does: the first two at once, then each as the one two before it begins. Three different
  // games in a day, each played three times: the show comes from the cache after the first play, the mixed-up lineup
  // is made afresh each time.
  let now = NOW.getTime();
  let refused = 0;
  // The same morning's family news first, on its worst day: as long as it can be, then lines whose facts changed, up to
  // its own cap, a line every few seconds.
  const news = 75;
  assert.ok(NEWS_SIZE.dayOff.lines + 15 <= news && NEWS_SIZE.school.lines <= NEWS_SIZE.dayOff.lines, "a whole show and some changes fit the cap");
  for (let line = 0; line < news; line++, now += 2_500) if (!takeVoiceSlot(NEWS_SPEECH_RULES, 77_001, now)) refused++;
  let fresh = 0;
  const cache = new Set<string>();
  const ask = (key: string) => {
    if (cache.has(key)) return;
    cache.add(key);
    fresh++;
    if (!takeVoiceSlot(HYPE_SPEECH_RULES, 77_001, now)) refused++;
  };
  for (let show = 0; show < 3; show++, now += 3 * 60 * MINUTE) {
    const tonight = { ...game, show: game.show!.map(line => ({ ...line, text: `${show}${line.text}` })) };
    for (let play = 0; play < 3; play++, now += MINUTE / 2) {
      // No lineup ever comes twice here, though a real one sometimes does.
      for (const line of hypeShowLines(tonight, family, Math.random)) {
        assert.ok(line.role, "every line of a supplied show is one whole part");
        ask(line.lineup && line.text !== network ? `${show}:${play}:${line.text}` : `${line.role}:${line.text}`);
        now += hypeLineMs(line.text) / 2; // even at twice the usual pace
      }
      ask("host:Skol!");
      ask("cohost:Skol!");
    }
  }
  assert.equal(refused, 0, "the news and three plays of each of three full shows a day are never cut by a cap");
  assert.ok(news + fresh <= 200 - 30, `${news + fresh} of the household's 200 a day leaves Homie at least 30`);
  assert.ok(fresh <= 3 * (SHOW_LINES_MAX + 3 * lineup) + 3 && fresh <= 100, `${fresh} fresh parts`);
  assert.ok(lineup <= 2, `the lineup is ${lineup} parts at most, as lib/voiceLimits.ts says`);
  console.log(`longest show: ${lineup} lineup parts, ${parts} in all, ${fresh} made for nine plays, about ${Math.round(hypeShowLines(game, family).reduce((sum, line) => sum + line.text.length, 0) / 15)} s of talk`);
}

console.log("game show tests passed");

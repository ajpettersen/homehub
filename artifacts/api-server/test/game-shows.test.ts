// Pregame shows supplied for a game (lib/gameShowRules.ts; "Hype us up!" with two hosts): what a show may hold,
// what the wall screen gets and when, a supplied game as today's game, the co-host's voice, and the caps.
import assert from "node:assert/strict";
import { EARLY_SHOW_MS, USUAL_LEAD_MS, earlyShowAt, gameToday, householdTeam, type FamilyEventLike } from "../src/lib/gameChant";
import {
  SHOW_LINES_MAX, SHOW_LINE_CHARS, SHOW_SEND_MS, SHOW_TOTAL_CHARS, checkShowText, cleanShowId, gameWithShow, listenedForWord, parseGameShow, sameShow,
} from "../src/lib/gameShowRules";
import { DEFAULT_TEAMS } from "../src/lib/kioskTicker";
import { HYPE_SPEECH_RULES, NEWS_SPEECH_RULES, takeVoiceSlot } from "../src/lib/voiceLimits";
import { SPEECH_STYLES, SPEECH_VOICES, isShowVoiceRole, isSpeechStyle, readAloudRules, showSound, speechParts, speechSoundId } from "../src/lib/voiceSpeech";
import { parsePlayedShow } from "../src/lib/savedShowRules";
import { chantGame, chantWindow, showEnd } from "../../home-hub-web/src/lib/kioskGameChant.ts";
import { SAMPLE_SHOW } from "../../home-hub-web/src/lib/kioskHypeSample.ts";
import { NEWS_SIZE } from "../../home-hub-web/src/lib/kioskNewsShow.ts";
import { HYPE_LEAD_MS, hypeFamily, hypeWindow, hypeLineMs, hypeLineup, hypeLines, hypeShowLines, networkLine } from "../../home-hub-web/src/lib/kioskGameHype.ts";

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
  assert.deepEqual(result.value, { team: "Vikings", sport: "football", startsAt: "2027-01-03T18:00:00.000Z", showAt: null, lines: LINES });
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

// ── When a show opens (the owner, 2026-12-29): 6:45 PM for a game at 7 PM or later, or the time sent with it ──
{
  const CENTRAL = "America/Chicago";
  assert.equal(USUAL_LEAD_MS, HYPE_LEAD_MS, "one usual opening on both sides");
  const jan4 = (time: string) => `2027-01-04T${time}:00-06:00`;
  const iso = (value: string) => new Date(value).toISOString();
  type Show = { team: string; sport: "basketball" | "hockey" | "football"; startsAt: string; showAt?: string | null };
  const game = (startsAt: string, showAt: string | null = null, team = "Wolves"): Show => ({ team, sport: team === "Wild" ? "hockey" : "basketball", startsAt, showAt });
  const at = (now: string, supplied: Show[], family: FamilyEventLike[] = [], timeZone = CENTRAL) =>
    gameToday({ teams: DEFAULT_TEAMS, family, schedules: [], supplied, now: new Date(now), timeZone });
  const early = (sent: ReturnType<typeof at>) => sent && [sent.teamShort, sent.startsAt, sent.showAt ?? null, sent.showUntil ?? null];

  // By the start: 6:59, 7:00, 7:05, 7:20, 9:30 and 10:30.
  for (const [start, from, until] of [
    ["18:59", null, null], ["19:00", null, null], ["19:05", "18:45", "19:05"], ["19:20", "18:45", "19:20"], ["21:30", "18:45", "19:30"], ["22:30", "18:45", "19:30"],
  ] as const) {
    assert.deepEqual(early(at(jan4("09:00"), [game(jan4(start))])), ["Wolves", iso(jan4(start)), from && iso(jan4(from)), until && iso(jan4(until))], start);
    // The same for a calendar's game with no show sent.
    const event = { title: "Wolves vs Lakers", start: jan4(start), end: null, allDay: false, kind: "family" as const };
    assert.deepEqual(early(at(jan4("09:00"), [], [event])), ["Wolves", iso(jan4(start)), from && iso(jan4(from)), until && iso(jan4(until))], `${start}, from a calendar`);
  }

  // The showAt sent with it wins, whatever the hour; one for another day or after the start is as if none was sent.
  assert.deepEqual(early(at(jan4("09:00"), [game(jan4("21:30"), jan4("18:00"))])), ["Wolves", iso(jan4("21:30")), iso(jan4("18:00")), iso(jan4("18:45"))]);
  assert.deepEqual(early(at(jan4("09:00"), [game(jan4("15:00"), jan4("14:00"))])), ["Wolves", iso(jan4("15:00")), iso(jan4("14:00")), iso(jan4("14:45"))]);
  assert.deepEqual(early(at(jan4("09:00"), [game(jan4("21:30"), jan4("21:15"))])), ["Wolves", iso(jan4("21:30")), null, null], "fifteen minutes before: the usual, so 6:45 is off");
  assert.deepEqual(early(at(jan4("09:00"), [game(jan4("21:30"), jan4("21:30"))])), ["Wolves", iso(jan4("21:30")), null, null]);
  for (const odd of ["2027-01-03T18:45:00-06:00", jan4("22:00"), "nonsense"]) assert.equal(at(jan4("09:00"), [game(jan4("21:30"), odd)])?.showAt, iso(jan4("18:45")), odd);

  // Dec 28: a show for a 9:30 game the calendar has too. One game all evening, by the real start; nothing at 9:15 to 9:30.
  const copy = { title: "Timberwolves at Lakers", start: jan4("21:00"), end: null, allDay: false, kind: "family" as const };
  const seen = new Set<string>();
  const opened: string[] = [];
  for (let now = Date.parse(jan4("16:00")); now < Date.parse(jan4("23:30")); now += MINUTE) {
    const sent = chantGame(at(new Date(now).toISOString(), [game(jan4("21:30"))], [copy]));
    if (!sent) { assert.ok(now >= Date.parse(jan4("21:30"))); continue; }
    seen.add(sent.startsAt);
    if (hypeWindow(sent, now) === "open") opened.push(new Date(now).toISOString());
    assert.equal(chantWindow(sent, now), "over");
  }
  assert.deepEqual([...seen], [iso(jan4("21:30"))], "one game");
  assert.deepEqual([opened[0], opened.at(-1), opened.length], [iso(jan4("18:45")), iso(jan4("19:29")), EARLY_SHOW_MS / MINUTE], "open once, for its 45 minutes");
  // One already sent the old way (startsAt moved to 7:00, the calendar's 9:30 more than two hours off): as before at 6:45, and
  // the calendar's copy is never open near the real start.
  for (let now = Date.parse(jan4("19:30")); now < Date.parse(jan4("21:31")); now += MINUTE) {
    const sent = chantGame(at(new Date(now).toISOString(), [game(jan4("19:00"))], [{ ...copy, start: jan4("21:30") }]));
    assert.ok(!sent || (hypeWindow(sent, now) !== "open" && chantWindow(sent, now) !== "open"), "no second pop-up or chant");
  }
  assert.equal(early(at(jan4("18:50"), [game(jan4("19:00"))], [{ ...copy, start: jan4("21:30") }]))?.[1], iso(jan4("19:00")));

  // Two games in one evening: which one the screen has, minute by minute, and when each is open.
  const evening = (games: Show[]) => {
    const spans: Record<string, [string, string]> = {};
    for (let now = Date.parse(jan4("12:00")); now < Date.parse(jan4("23:59")); now += MINUTE) {
      const sent = chantGame(at(new Date(now).toISOString(), games));
      if (!sent || hypeWindow(sent, now) !== "open") continue;
      const clock = new Date(now - 6 * 60 * MINUTE).toISOString().slice(11, 16);
      spans[sent.teamShort] = [spans[sent.teamShort]?.[0] ?? clock, clock];
    }
    return spans;
  };
  const wild = (start: string, showAt: string | null = null) => game(jan4(start), showAt && jan4(showAt), "Wild");
  assert.deepEqual(evening([game(jan4("21:30")), wild("18:00")]), { Wild: ["17:45", "17:59"], Wolves: ["18:45", "19:29"] }, "one early, one late");
  assert.deepEqual(evening([game(jan4("21:30")), wild("18:50")]), { Wild: ["18:35", "18:49"], Wolves: ["18:50", "19:29"] }, "the usual one first, it has less time");
  assert.deepEqual(evening([game(jan4("21:30")), wild("19:00")]), { Wild: ["18:45", "18:59"], Wolves: ["19:00", "19:29"] });
  assert.deepEqual(evening([game(jan4("21:30")), wild("19:30")]), { Wild: ["18:45", "19:29"], Wolves: ["19:30", "20:14"] }, "two late ones take turns");
  assert.deepEqual(evening([game(jan4("21:30")), wild("20:00")]), { Wild: ["18:45", "19:29"], Wolves: ["19:30", "20:14"] });

  // The household's clock decides, not UTC or the writer's offset; and it's 6:45 there on both sides of a clock change.
  assert.equal(earlyShowAt(Date.parse("2027-01-04T18:30:00-06:00"), null, "America/New_York"), Date.parse("2027-01-04T18:45:00-05:00"), "7:30 PM Eastern");
  assert.equal(earlyShowAt(Date.parse("2027-01-04T19:30:00-06:00"), null, "America/Los_Angeles"), null, "5:30 PM Pacific");
  for (const [start, opens] of [
    ["2027-03-13T21:30:00-06:00", "2027-03-13T18:45:00-06:00"], ["2027-03-14T21:30:00-05:00", "2027-03-14T18:45:00-05:00"],
    ["2026-10-31T21:30:00-05:00", "2026-10-31T18:45:00-05:00"], ["2026-11-01T21:30:00-06:00", "2026-11-01T18:45:00-06:00"],
  ]) assert.equal(earlyShowAt(Date.parse(start), null, CENTRAL), Date.parse(opens), start);
  assert.equal(earlyShowAt(Date.parse("2026-11-01T18:59:00-06:00"), null, CENTRAL), null, "6:59 the day the clocks change");
  assert.equal(earlyShowAt(Date.parse("2027-01-05T00:30:00-06:00"), null, CENTRAL), null, "half past midnight is no evening game");

  // Still by the real start: out then, no game; out at 6:45 only, it's still on.
  const outing = (start: string, end: string) => ({ title: "Dinner out", start: jan4(start), end: jan4(end), allDay: false, kind: "family" as const });
  assert.equal(at(jan4("09:00"), [game(jan4("21:30"))], [outing("21:00", "23:00")]), null);
  assert.ok(at(jan4("09:00"), [game(jan4("21:30"))], [outing("18:00", "20:00")]));

  // The lines go out two minutes before the button, not seventeen before the start.
  const shows = [{ ...game(jan4("21:30")), lines: LINES }];
  const sentAt = (now: string) => gameWithShow(at(jan4(now), shows), shows, new Date(jan4(now)));
  assert.ok(!("show" in sentAt("18:42")!));
  assert.deepEqual(chantGame(sentAt("18:43"))?.show, LINES);
  assert.deepEqual(chantGame(sentAt("18:43"))?.early, { from: Date.parse(jan4("18:45")), until: Date.parse(jan4("19:30")) }, "the screen reads it as sent");
  assert.equal(showEnd(chantGame(sentAt("18:43"))!), Date.parse(jan4("19:30")));

  // A saved show played hours before its game is still kept, under the real start.
  const played = { kind: "game", team: "Wolves", startsAt: iso(jan4("21:30")), ms: 60_000, lines: [0, 1].map(i => ({ ids: ["a".repeat(32)], who: "host", at: i * 5_000, ms: 4_000 })), cues: [], jumps: [] };
  assert.equal(parsePlayedShow(played, Date.parse(jan4("18:50")))?.startsAt?.toISOString(), iso(jan4("21:30")));
  assert.equal(parsePlayedShow(played, Date.parse("2027-01-03T18:50:00-06:00")), null, "never tomorrow's");

  // What may be sent.
  const NOW4 = new Date(jan4("09:00"));
  const put = (showAt: unknown, startsAt = jan4("21:30"), zone: string | null = CENTRAL) => parseGameShow({ team: "Wolves", startsAt, showAt, lines: LINES }, DEFAULT_TEAMS, NOW4, zone);
  for (const none of [undefined, null]) { const result = put(none); assert.ok(result.ok && result.value.showAt === null); }
  for (const good of [jan4("18:45"), "2027-01-05T00:45:00Z", jan4("21:30"), jan4("06:00")]) assert.ok(put(good).ok, good);
  const a = put(jan4("18:45")), b = put("2027-01-05T00:45:00Z"), c = put(jan4("18:00"));
  assert.ok(a.ok && b.ok && c.ok && sameShow(a.value, b.value) && !sameShow(a.value, c.value), "the same moment is the same show; another is a change");
  for (const [bad, why] of [["18:45", /with its zone/], [5, /with its zone/], ["", /with its zone/], [jan4("21:31"), /can't be after startsAt/], ["2027-01-03T18:45:00-06:00", /day of the game/], [jan4("05:59"), /10 PM and 6 AM/]] as const) {
    const result = put(bad);
    assert.ok(!result.ok && why.test(result.error), String(bad));
  }
  const night = put(jan4("22:00"), jan4("22:30"));
  assert.ok(!night.ok && /10 PM and 6 AM/.test(night.error));
  assert.ok(put(jan4("18:45"), jan4("21:30"), null).ok, "no known clock: only the order and the day's length are checked");
  assert.ok(!put("2027-01-03T18:45:00-06:00", jan4("21:30"), null).ok);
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

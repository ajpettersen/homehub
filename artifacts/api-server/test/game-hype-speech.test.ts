// The game hype's speech (the wall screen's "Hype us up!" button, home-hub-web lib/kioskGameHype.ts): every
// part is checked like any line the server didn't write, a part made fresh counts against a hype cap on top
// of the usual speech caps, and the route logs only that a line was hype.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { HYPE_SPEECH_LIMITS, HYPE_SPEECH_RULES, NEWS_SPEECH_LIMITS, NEWS_SPEECH_RULES, SPEECH_LIMITS, takeVoiceSlot, voiceSlotFree, type LimitRule } from "../src/lib/voiceLimits";
import { SPEECH_MAX_CHARS, showSoundIds, speechParts } from "../src/lib/voiceSpeech";
import { isOwnLine } from "../src/lib/voiceOwnLines";
import { isCheerLine } from "../src/lib/voiceCheers";
// The wall screen's own scripts and how it cuts them into lines (pure).
import { chantGame } from "../../home-hub-web/src/lib/kioskGameChant.ts";
import { HYPE_PLAYS_PER_GAME, HYPE_SCRIPTS, hypeLines, hypeScript } from "../../home-hub-web/src/lib/kioskGameHype.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// ---------------------------------------------------------------------------
// The parts the screen asks for: short, never the server's own wording or a cheer, so each is moderated.
const CHILDREN = ["Holden", "Daphne", "Brody"];
let mostParts = 0;
let allParts = 0;
let longest = 0;
for (const sport of Object.keys(HYPE_SCRIPTS) as Array<keyof typeof HYPE_SCRIPTS>) {
  for (const [i] of HYPE_SCRIPTS[sport].entries()) {
    for (const team of ["Wolves", "Golden Knights"]) {
      const game = chantGame({ teamShort: team, sport, startsAt: new Date(2026, 11, 23 + i, 19).toISOString(), skol: sport === "football" })!;
      // As the screen sends them: its lines, each line's parts (the screen's copy of speechParts matches this
      // one). /speak-stream makes each part in one call, as it arrives.
      const parts = hypeLines(hypeScript(game)).flatMap(line => speechParts(line));
      mostParts = Math.max(mostParts, parts.length);
      if (team === "Wolves") allParts += parts.length;
      for (const part of parts) {
        longest = Math.max(longest, part.length);
        assert.ok(part.length <= 200 && part.length <= SPEECH_MAX_CHARS, `${sport}: a part of ${part.length} characters`);
        assert.equal(isOwnLine(part), false, `${sport}: never the server's own fixed wording (so it's moderated): ${part}`);
        assert.equal(isCheerLine(part, [...CHILDREN, team]), false, `${sport}: never cheer-shaped (so it's moderated): ${part}`);
      }
    }
  }
}
assert.ok(mostParts <= 14, `${mostParts} parts at most in a script`);

// ---------------------------------------------------------------------------
// The caps: the usual speech caps still apply, plus the hype's own.
for (const rule of SPEECH_LIMITS) assert.ok(HYPE_SPEECH_RULES.includes(rule), "every usual speech cap still applies to hype");
for (const rule of HYPE_SPEECH_LIMITS) assert.ok(HYPE_SPEECH_RULES.includes(rule));
assert.equal(HYPE_SPEECH_RULES.length, SPEECH_LIMITS.length + HYPE_SPEECH_LIMITS.length);
// The family news the same way, with none of the hype's own caps.
assert.deepEqual(NEWS_SPEECH_RULES, [...SPEECH_LIMITS, ...NEWS_SPEECH_LIMITS]);
// Both sets are always checked, so a hype cap only takes effect below the usual cap with the same reach and window
// (security review of #301: a server-wide 90 a minute, over the usual 80, never did).
{
  const size = (rule: LimitRule) => rule.limiter as unknown as { limit: number; windowMs: number };
  for (const rule of [...HYPE_SPEECH_LIMITS, ...NEWS_SPEECH_LIMITS]) {
    const { limit, windowMs } = size(rule);
    const usual = SPEECH_LIMITS.find(other => other.perHousehold === rule.perHousehold && size(other).windowMs >= windowMs && size(other).windowMs <= 2 * windowMs);
    assert.ok(usual, `a usual speech cap over the same ${windowMs} ms or a little longer (${rule.perHousehold ? "per household" : "server-wide"})`);
    assert.ok(limit < size(usual).limit, `${limit} sits under the usual ${size(usual).limit} (${rule.perHousehold ? "per household" : "server-wide"}, ${windowMs} ms)`);
  }
}
// Room for what the screen allows: the pop-up comes for at most three games a day, each game's three plays say
// the same script (from the cache after the first), so three fresh scripts a day always fit.
assert.ok(3 * mostParts <= 100, "three scripts a day fit the household's daily cap");
assert.equal(HYPE_PLAYS_PER_GAME, 3);

{
  // A household asking for a whole script every two minutes: 100 fresh parts a day, then no more.
  const household = 9_001;
  let now = Date.UTC(2026, 11, 23, 18, 0, 0);
  let taken = 0;
  for (let round = 0; round < 12; round++, now += 2 * MINUTE) {
    for (let i = 0; i < 11; i++) if (takeVoiceSlot(HYPE_SPEECH_RULES, household, now + i * 1_000)) taken++;
  }
  assert.equal(taken, 100, "a hundred fresh hype parts a day per household");
  assert.equal(takeVoiceSlot(HYPE_SPEECH_RULES, household, now), false, "then none today");
  assert.equal(takeVoiceSlot(SPEECH_LIMITS, household, now), true, "Homie's other speech goes on (its own 200 a day include these)");
  assert.equal(takeVoiceSlot(HYPE_SPEECH_RULES, 9_002, now), true, "another household isn't held up");
  assert.equal(voiceSlotFree(HYPE_SPEECH_RULES, household, now + DAY), true, "a day later it's back");
}
{
  // 30 a minute per household.
  const household = 9_003;
  const now = Date.UTC(2026, 11, 25, 18, 0, 0);
  let taken = 0;
  for (let i = 0; i < 40; i++) if (takeVoiceSlot(HYPE_SPEECH_RULES, household, now + i * 100)) taken++;
  assert.equal(taken, 30, "thirty a minute per household");
  assert.equal(takeVoiceSlot(HYPE_SPEECH_RULES, household, now + MINUTE + 1), true, "the next minute, more");
}
{
  // 300 a day for the whole server, whichever households ask.
  const start = Date.UTC(2026, 11, 28, 0, 0, 0);
  let taken = 0;
  for (let minute = 0; minute < 40; minute++) {
    for (let household = 1; household <= 10; household++) {
      if (takeVoiceSlot(HYPE_SPEECH_RULES, 10_000 + household, start + minute * MINUTE + household)) taken++;
    }
  }
  assert.equal(taken, 300, "three hundred fresh hype parts a day server-wide");
  assert.equal(takeVoiceSlot(HYPE_SPEECH_RULES, 20_000, start + 41 * MINUTE), false, "then none for anyone today");
  assert.equal(takeVoiceSlot(SPEECH_LIMITS, 20_000, start + 41 * MINUTE), true, "ordinary speech goes on");
}
{
  // 60 a minute for the whole server, whichever households ask: three households in the same 25 seconds, each
  // well under its own 30 a minute (a later day than the blocks above, so their counts are out of the window).
  const start = Date.UTC(2026, 11, 31, 12, 0, 0);
  let taken = 0;
  for (let second = 0; second < 25; second++) {
    for (let household = 1; household <= 3; household++) {
      if (takeVoiceSlot(HYPE_SPEECH_RULES, 30_000 + household, start + second * 1_000 + household)) taken++;
    }
  }
  assert.equal(taken, 60, "sixty fresh hype parts a minute server-wide");
  assert.equal(takeVoiceSlot(HYPE_SPEECH_RULES, 30_009, start + 30_000), false, "the sixty-first in the minute waits, for a new household too");
  assert.equal(takeVoiceSlot(SPEECH_LIMITS, 30_009, start + 30_000), true, "ordinary speech goes on (61 of its own 80 a minute)");
  assert.equal(takeVoiceSlot(HYPE_SPEECH_RULES, 30_009, start + 2 * MINUTE), true, "a minute later, more");
}

{
  // The news stops at its own 75 a day, and leaves the hype's hundred alone.
  const household = 9_100;
  let now = Date.UTC(2027, 0, 11, 13, 0, 0);
  let taken = 0;
  for (let i = 0; i < 90; i++, now += 5_000) if (takeVoiceSlot(NEWS_SPEECH_RULES, household, now)) taken++;
  assert.equal(taken, 75, "seventy-five fresh news lines a day per household");
  let hype = 0;
  for (let i = 0; i < 120; i++, now += 5_000) if (takeVoiceSlot(HYPE_SPEECH_RULES, household, now)) hype++;
  assert.equal(hype, 100, "and the hype still has all of its own");
  // Two days off in a row, the second show two hours earlier: both whole (56 lines at most).
  const day = 1_900_000_000_000;
  let refusedLines = 0;
  for (const start of [day, day + 22 * 3_600_000]) for (let line = 0, at = start; line < 56; line++, at += 4_000) if (!takeVoiceSlot(NEWS_SPEECH_RULES, 88_123, at)) refusedLines++;
  assert.equal(refusedLines, 0, "yesterday's news never cuts today's short");
}

// ---------------------------------------------------------------------------
// The route: only a plain `hype: true` picks the hype cap; checked like any line; logs no words.
{
  const route = readFileSync(path.resolve("src/routes/kioskSpeech.ts"), "utf8");
  const from = route.indexOf('router.post("/kiosk/voice/speak-stream"');
  assert.ok(from > 0);
  const next = route.indexOf("\nrouter.", from + 1);
  const handler = route.slice(from, next > 0 ? next : undefined);
  assert.match(handler, /const hype = req\.body\?\.hype === true;/, "only a plain true counts");
  assert.match(handler, /limits: hype \? HYPE_SPEECH_RULES : news \? NEWS_SPEECH_RULES : SPEECH_LIMITS,/);
  assert.match(handler, /const news = !hype && req\.body\?\.news === true;/, "only a plain true, and never both");
  assert.match(handler, /checked: role \? false : await alreadyChecked\(scope\.householdId, text\),/, "moderated unless the server wrote the words; a supplied show's line always");
  // The screen may ask for a role, never a voice or how it's said; the server has one fixed sound per role.
  assert.match(handler, /const role = \(hype \|\| news\) && isShowVoiceRole\(req\.body\?\.role\) \? req\.body\.role : null;/, "only the fixed roles, only for the hype and the news");
  assert.match(handler, /const sound = role \? showSound\(role\) : speechSoundOf\(/);
  assert.ok(!/req\.body\??\.(voice|style|sound|delivery|instructions)/.test(route), "the screen never names a voice");
  // The log call, without its comments.
  const log = handler.slice(handler.indexOf("req.log.info("), handler.indexOf('"Wall screen speech"')).replace(/\/\/[^\n]*/g, "");
  assert.ok(log.length > 0 && !/\btext\b|teamShort|script|line\b/.test(log), "the log has numbers only, never the words");
  assert.equal((log.match(/\.\.\.\(hype \? \{ hype: true \} : \{\}\)/g) ?? []).length, 2, "and whether it was hype");
  assert.equal((log.match(/\.\.\.\(news \? \{ news: true \} : \{\}\)/g) ?? []).length, 2, "or the news");

  // After a show the screen asks for the finished copy of its fixed lines, to keep on the tablet: from the cache or not at all.
  const cached = handler.slice(handler.indexOf("if (req.body?.cached === true) {"), handler.indexOf("const cancel = new AbortController();"));
  assert.match(cached, /const copy = cachedSpeech\(words, sound\);\s*if \(!copy\) \{\s*res\.status\(204\)\.end\(\);\s*return;/);
  assert.ok(!/speakLine|takeVoiceSlot|synthesize|moderation|req\.log/.test(cached) && /return;\s*\}\s*$/.test(cached), "never made, counted or logged, and it ends there");
  // The server's own copy for a saved show (lib/savedShows.ts): only of what it made and sent, once it has all been sent;
  // and a show's line only.
  assert.match(handler, /const words = clipForSpeech\(text\);\s*if \(\(hype \|\| news\) && savingShows\(\)\) lineName = showLineName\(scope\.householdId, voiceName, words\);/);
  assert.match(handler, /res\.end\(\);\s*\/\/[^\n]*\s*if \(lineName && outcome\.ok\) rememberShowLine\(scope\.householdId, lineName, words, wavToPcm\(outcome\.audio\), false\);/);
  assert.ok(!/await rememberShowLine|await showLinesKept/.test(route), "nothing ever waits for it");

  // What tells the screen a kept line is out of date.
  const now = showSoundIds();
  assert.deepEqual([now.host, now.cohost, now.rookie], ["coral+booth-host", "cedar+booth-cohost", "verse+booth-rookie"]);
  assert.match(now.made, /^[0-9a-f]{12}$/);

  // Nothing else uses the hype cap, and nothing else reads the flag.
  const src = path.resolve("src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (/\.ts$/.test(entry.name)) files.push(path.join(dir, entry.name));
    }
  };
  walk(src);
  const users = files.filter(file => /(HYPE|NEWS)_SPEECH_(RULES|LIMITS)/.test(readFileSync(file, "utf8"))).map(file => path.relative(src, file)).sort();
  assert.deepEqual(users, ["lib/voiceLimits.ts", "routes/kioskSpeech.ts"]);
}

console.log(`game hype speech tests passed (${allParts} parts over ${Object.values(HYPE_SCRIPTS).flat().length} scripts, longest ${longest} characters)`);

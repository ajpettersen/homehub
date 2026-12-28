// The gym screen's voice (routes/kioskGymSpeech.ts, lib/gymVoice.ts): which
// voice and style it speaks in ("Same as the kitchen" follows the kitchen's),
// its caps on top of the usual speech caps, that every line the gym screen
// makes (home-hub-web lib/gymCheers.ts with lib/kioskCheers.ts) is a cheer
// the server accepts, and what the routes may and may not do. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SAME_AS_KITCHEN, gymSpeechFor } from "../src/lib/gymVoice";
import { GYM_SPEECH_CHECK_LIMITS, GYM_SPEECH_LIMITS, GYM_SPEECH_RULES, GYM_STREAM_ASK_LIMITS } from "../src/routes/kioskGymSpeech";
import { SPEECH_CHECK_LIMITS, SPEECH_LIMITS, takeVoiceSlot, voiceSlotFree, type LimitRule } from "../src/lib/voiceLimits";
import { ALL_DONE_LINES, CHARACTER_LINES, GYM_CHARACTERS, characterLine, characterSaying, mightBeCharacterLine } from "../src/lib/gymCharacterLines";
import { DEFAULT_SPEECH_VOICE, SHOW_VOICE_ROLES, clipForSpeech, showSound, speechParts, speechSoundId } from "../src/lib/voiceSpeech";
import { isCheerLine } from "../src/lib/voiceCheers";
import { HYPE_CHEER_SETS, cheerLine, cheerTurn } from "../../home-hub-web/src/lib/kioskCheers.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// ---------------------------------------------------------------------------
// Voice and style: the gym's own pick, else the kitchen's.
{
  const kitchen = { speechChoice: "cedar", speechStyle: "calm" } as const;
  let speech = gymSpeechFor(kitchen, SAME_AS_KITCHEN);
  assert.deepEqual(speech, { tablet: false, sound: { voice: "cedar", style: "calm" } }, "same as the kitchen");
  speech = gymSpeechFor({ speechChoice: "cedar", speechStyle: "hype" }, SAME_AS_KITCHEN);
  assert.equal(speechSoundId(speech.sound), "cedar+hype", "follows the kitchen's style");
  speech = gymSpeechFor(kitchen, { voice: "coral", style: null });
  assert.deepEqual(speech, { tablet: false, sound: { voice: "coral", style: "calm" } }, "its own voice, the kitchen's style");
  speech = gymSpeechFor(kitchen, { voice: null, style: "hype" });
  assert.deepEqual(speech, { tablet: false, sound: { voice: "cedar", style: "hype" } }, "the kitchen's voice, its own style");
  // The tablet's own voice: the gym's pick, or the kitchen's when it's the same.
  speech = gymSpeechFor(kitchen, { voice: "tablet", style: null });
  assert.deepEqual(speech, { tablet: true, sound: { voice: DEFAULT_SPEECH_VOICE, style: "calm" } }, "the OpenAI fallback is the default voice");
  speech = gymSpeechFor({ speechChoice: "tablet", speechStyle: "hype" }, SAME_AS_KITCHEN);
  assert.equal(speech.tablet, true);
  assert.equal(speech.sound.style, "hype");
  speech = gymSpeechFor({ speechChoice: "tablet", speechStyle: "calm" }, { voice: "sage", style: "hype" });
  assert.deepEqual(speech, { tablet: false, sound: { voice: "sage", style: "hype" } }, "the gym's OpenAI voice over the kitchen's tablet");
  assert.ok(Object.isFrozen(SAME_AS_KITCHEN));
}

// ---------------------------------------------------------------------------
// The caps: the usual speech caps still apply, plus the gym's own, each under the usual one it sits beside
// (both sets are always checked, so a gym cap at or over the usual cap would never take effect).
{
  for (const rule of SPEECH_LIMITS) assert.ok(GYM_SPEECH_RULES.includes(rule), "every usual speech cap applies to the gym");
  for (const rule of GYM_SPEECH_LIMITS) assert.ok(GYM_SPEECH_RULES.includes(rule));
  assert.equal(GYM_SPEECH_RULES.length, SPEECH_LIMITS.length + GYM_SPEECH_LIMITS.length);
  const size = (rule: LimitRule) => rule.limiter as unknown as { limit: number; windowMs: number };
  for (const rule of GYM_SPEECH_LIMITS) {
    const { limit, windowMs } = size(rule);
    const usual = SPEECH_LIMITS.find(other => other.perHousehold === rule.perHousehold && size(other).windowMs === windowMs);
    assert.ok(usual, `a usual speech cap over the same ${windowMs} ms`);
    assert.ok(limit < size(usual).limit, `the gym's ${limit} sits under the usual ${size(usual).limit}`);
  }
  // The gym's checks have their own buckets: never the kitchen's.
  for (const rule of GYM_SPEECH_CHECK_LIMITS) {
    assert.ok(!SPEECH_CHECK_LIMITS.some(other => other.limiter === rule.limiter));
    assert.ok(!SPEECH_LIMITS.some(other => other.limiter === rule.limiter));
  }
}
{
  // 12 fresh lines a minute per household; the kitchen keeps its voice.
  const household = 7_001;
  const now = Date.UTC(2026, 11, 24, 16, 0, 0);
  let taken = 0;
  for (let i = 0; i < 20; i++) if (takeVoiceSlot(GYM_SPEECH_RULES, household, now + i * 100)) taken++;
  assert.equal(taken, 12, "twelve a minute");
  assert.equal(takeVoiceSlot(SPEECH_LIMITS, household, now + 2_100), true, "the kitchen's speech goes on");
  assert.equal(takeVoiceSlot(GYM_SPEECH_RULES, 7_002, now + 2_100), true, "another household isn't held up");
  assert.equal(voiceSlotFree(GYM_SPEECH_RULES, household, now + MINUTE + 1), true, "a minute later, more");
}
{
  // 60 a day per household, then none today; the kitchen's 200 a day include them.
  const household = 7_003;
  let now = Date.UTC(2026, 11, 26, 6, 0, 0);
  let taken = 0;
  for (let round = 0; round < 10; round++, now += 2 * MINUTE) {
    for (let i = 0; i < 10; i++) if (takeVoiceSlot(GYM_SPEECH_RULES, household, now + i * 1_000)) taken++;
  }
  assert.equal(taken, 60, "sixty a day");
  assert.equal(takeVoiceSlot(GYM_SPEECH_RULES, household, now), false);
  assert.equal(takeVoiceSlot(SPEECH_LIMITS, household, now), true, "the kitchen still speaks");
  assert.equal(voiceSlotFree(GYM_SPEECH_RULES, household, now + DAY), true, "tomorrow it's back");
}
{
  // The gym's own check: 20 a minute per household.
  const household = 7_005;
  const now = Date.UTC(2026, 11, 28, 16, 0, 0);
  let taken = 0;
  for (let i = 0; i < 30; i++) if (takeVoiceSlot(GYM_SPEECH_CHECK_LIMITS, household, now + i * 100)) taken++;
  assert.equal(taken, 20);
  assert.equal(takeVoiceSlot(SPEECH_CHECK_LIMITS, household, now + 3_100), true, "the kitchen's checks go on");
}

{
  // Every /speak-stream request, refused lines too, has its own bucket: never the checks' or the speech caps'.
  for (const rule of GYM_STREAM_ASK_LIMITS) {
    assert.ok(rule.perHousehold);
    for (const other of [...GYM_SPEECH_CHECK_LIMITS, ...GYM_SPEECH_RULES]) assert.notEqual(rule.limiter, other.limiter);
  }
  const household = 7_007;
  const now = Date.UTC(2026, 11, 29, 16, 0, 0);
  let taken = 0;
  for (let i = 0; i < 40; i++) if (takeVoiceSlot(GYM_STREAM_ASK_LIMITS, household, now + i * 100)) taken++;
  assert.equal(taken, 30, "thirty requests a minute");
  assert.equal(takeVoiceSlot(GYM_SPEECH_CHECK_LIMITS, household, now + 4_100), true, "the tablet voice's checks are untouched");
  assert.equal(takeVoiceSlot(GYM_SPEECH_RULES, household, now + 4_100), true);
}

// ---------------------------------------------------------------------------
// Every line the gym screen makes is a cheer the server says, whole and in its parts, and only with
// the household's children's names.
{
  const children = ["Holden", "Daphne", "Brody", "Mae"];
  const sets = [[], ...Object.keys(HYPE_CHEER_SETS).map(set => [set])];
  let lines = 0;
  for (const style of ["calm", "hype"]) {
    for (const set of sets) {
      for (let turn = 0; turn < 12; turn++) {
        const { words, pick } = cheerTurn(style, set, turn);
        for (const who of [["Holden"], ["Holden", "Daphne"], ["Holden", "Daphne", "Brody"], children, [...children, "Holden"]]) {
          for (const stars of [0, 1, 2, 10, 23]) {
            const line = cheerLine(who.map(name => ({ name, stars })), pick, words);
            assert.ok(line);
            lines++;
            assert.equal(isCheerLine(line, children), true, `a gym line the server says: ${line}`);
            for (const part of speechParts(line)) assert.equal(isCheerLine(part, children), true, `each part too: ${part}`);
            if (style === "calm" && set.length === 0) assert.equal(isCheerLine(line, ["Someone"]), false, "never with another household's names");
          }
        }
      }
    }
  }
  assert.ok(lines > 1_000);
  // What isn't a cheer: a parent's name, other words, a cheer with more after it.
  assert.equal(isCheerLine("Nice job, Parent! One star.", ["Holden"]), false);
  assert.equal(isCheerLine("Nice job, Holden! One star. Now go to bed.", ["Holden"]), false);
  assert.equal(isCheerLine("The door code is 1234.", ["Holden"]), false);
  assert.equal(isCheerLine("Nice job, everyone!", []), true, "everyone needs no names");
}

// ---------------------------------------------------------------------------
// The cartoon characters' lines (lib/gymCharacterLines.ts): word for word, one child's first name in the gap.
{
  const children = ["Leo", "Mae", "D'Arcy"];
  assert.equal(readFileSync(path.resolve("src/lib/gymCharacterLines.ts"), "utf8"), readFileSync(path.resolve("../home-hub-web/src/lib/gymCharacterLines.ts"), "utf8"), "the screen's own lines");
  assert.deepEqual([...GYM_CHARACTERS], [...SHOW_VOICE_ROLES]);
  assert.equal(new Set(GYM_CHARACTERS.map(who => speechSoundId(showSound(who)))).size, 3, "three voices");
  for (const who of GYM_CHARACTERS) {
    for (const line of ALL_DONE_LINES[who]) assert.equal(characterSaying(line, []), who);
    for (const template of CHARACTER_LINES[who]) {
      for (const child of children) {
        const line = characterLine(template, child);
        assert.equal(characterSaying(line, children), who, line);
        assert.ok(mightBeCharacterLine(line));
        assert.equal(clipForSpeech(line), line, "said whole");
        assert.equal(isCheerLine(line, children), false, "never taken for a cheer in the gym's voice");
        for (const bad of [`${line} Bye.`, `Hi. ${line}`, line.toUpperCase(), line.replace(/[!?]$/, "."), line.replace(child, `${child} and Mom`), line.replace(child, `${child}, ${child}`)]) {
          assert.equal(characterSaying(bad, children), null, bad);
        }
      }
      for (const name of ["Parent", "everyone", "Leo Example", "leo", "", "{kid}", "the door code is 1234", "$&"]) {
        assert.equal(characterSaying(characterLine(template, name), children), null, `${template} with "${name}"`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The routes: workout screens only, never behind the PIN, never moderated, cheers only, never logging a line.
{
  // The code, without its comments (which name the kitchen's gate to say it isn't used).
  const route = readFileSync(path.resolve("src/routes/kioskGymSpeech.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const routes = [...route.matchAll(/router\.(get|post|put|patch|delete)\("([^"]+)",\s*([A-Za-z]+)/g)].map(match => ({ method: match[1], path: match[2], gate: match[3] }));
  assert.deepEqual(routes.map(item => `${item.method} ${item.path}`).sort(), [
    "get /kiosk/gym/voice/speech",
    "post /kiosk/gym/voice/speak-check",
    "post /kiosk/gym/voice/speak-stream",
  ]);
  assert.ok(routes.every(item => item.gate === "requireWorkoutScreen"));
  assert.doesNotMatch(route, /requireGymUnlocked|withGymSettings|requireKioskPairing|requireAnyKioskScreen/, "no PIN, and never another screen's gate");
  assert.doesNotMatch(route, /isFlagged|moderation|speechChecker|noteCheckedLine|noteIssuedLine|wasIssuedLine|isOwnLine/, "nothing is moderated or let through as the server's own");
  // Both routes that say something check the cheer first.
  assert.equal(route.split("await gymCheerOf(scope.householdId, line)").length - 1, 2);
  // A character's voice is the fixed table's, by the line's own words; the body is read for its text and nothing else.
  assert.match(route, /const sound = cheer\.character \? showSound\(cheer\.character\) : \(await speechOf\(scope\)\)\.sound;/);
  assert.deepEqual([...route.matchAll(/req\.body\??\.(\w+)/g)].map(match => match[1]), ["text"]);
  assert.match(route, /checked: true,\n\s*limits: GYM_SPEECH_RULES,/);
  // /speak-stream: its request limit comes before the cheer check, and a screen that left is noticed before any
  // await (the close listener) and again right before the paid call.
  const stream = route.slice(route.indexOf('"/kiosk/gym/voice/speak-stream"'));
  const at = (text: string) => { const i = stream.indexOf(text); assert.ok(i >= 0, text); return i; };
  assert.ok(at('res.on("close"') < at("await "), "the close listener is attached before the first await");
  assert.ok(at("takeVoiceSlot(GYM_STREAM_ASK_LIMITS, scope.householdId)") < at("await gymCheerOf"));
  assert.ok(at("if (cancel.signal.aborted || res.destroyed)") < at("await speakLineShared("));
  // Log lines: codes and numbers only.
  const logs = [...route.matchAll(/req\.log\.\w+\(([\s\S]*?),\s*"[^"]+"\s*,?\s*\)/g)].map(match => match[1]);
  assert.ok(logs.length >= 4);
  for (const fields of logs) {
    // No such key, written out or shorthand ({ line }).
    assert.doesNotMatch(fields, /[{,]\s*(line|text|name|names|voice|voiceName|sound|style|speech)\s*[:,}]/, `logs no words or voice: ${fields}`);
    assert.doesNotMatch(fields, /\b(line|voiceName|sound)\b(?!\w)/, `nothing said or spoken in: ${fields}`);
  }
  // The Settings route logs which part changed, never to what.
  const screens = readFileSync(path.resolve("src/routes/kioskScreens.ts"), "utf8");
  assert.match(screens, /req\.log\.info\(\{ event: "gym_voice", voice: "voice" in change, style: "style" in change \}/);
}

console.log("gym voice tests passed");

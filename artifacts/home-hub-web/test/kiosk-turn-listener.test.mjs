// When a Talk turn ends (src/lib/kioskTurnListener.ts), from made-up sound
// levels: a busy kitchen, a quiet one, and a follow-up with someone else
// talking across the room. dev/voice-turn-sim.mjs runs the same rules on
// real clips; these pin down the shapes.
import assert from "node:assert/strict";
import { FOLLOW_UP_SPEECH_MS, TURN_END, TURN_RULES, TurnListener, OVERLAP_MS } from "../src/lib/kioskTurnListener.ts";
import { LiveTurn, LIVE_COMMIT_QUIET_MS } from "../src/lib/kioskLiveTurn.ts";

const MS = 20;
/** Main's rules before this change: only wake turns followed the asker or had a busy cut. */
const OLD_RULES = { ...TURN_RULES, askerKinds: ["wake"], busyKinds: ["wake"], doneKinds: [], carryAsker: false };

/**
 * A script of sound: [level, ms] pieces. Talking gets a short dip every 400 ms
 * (speech has gaps between words), so the room's gate sees a quiet floor.
 */
function levels(script) {
  const out = [];
  for (const [level, ms] of script) {
    for (let t = 0; t < ms; t += MS) out.push(level > 0.01 && t % 400 === 380 ? 0.004 : level);
  }
  return out;
}

/**
 * Runs one turn. `texts(n)`: what segment n says; segments come back 600 ms
 * after their commit. Returns why and when it ended, and the words it ended with.
 */
function run({ kind = "tap", script, texts, rules, askerLevel = 0, live = true, onHeard = () => undefined }) {
  const commitsAt = new Map();
  let now = 0;
  const turn = live ? new LiveTurn(n => commitsAt.set(n, now)) : null;
  const listener = new TurnListener({ kind, startedAt: 0, noSpeechMs: 4_500, live: turn ?? undefined, liveWorks: () => live, askerLevel, rules });
  const readings = levels(script);
  for (const level of readings) {
    now += MS;
    for (const [n, at] of commitsAt) if (now - at >= 600) { turn.segment(n, texts(n)); commitsAt.delete(n); }
    const heard = listener.hear(level, MS, now, now);
    onHeard(heard);
    if (heard.end) {
      // Ended on quiet: the screen waits for the words still coming back (KioskVoice liveWords).
      if (turn && heard.end !== "askerDone" && heard.end !== "busy") {
        turn.finish();
        for (let n = 1; n <= turn.asked; n++) turn.segment(n, texts(n));
      }
      return { end: heard.end, at: now, words: listener.busyText ?? turn?.words() ?? null, speechSeen: listener.speechSeen, listener, turn };
    }
  }
  return { end: null, at: now, words: null, speechSeen: listener.speechSeen, listener, turn };
}

const ASKER = 0.2;
const OTHERS = 0.07; // over a quarter of the asker (so not filtered out), under half (so not surely them)

// A tap in a busy kitchen: the kids talk the whole time. Before, the turn
// never had its quiet and ran to the 10 s cap with everyone's words in it.
{
  const script = [
    [ASKER, 600], [OTHERS, 320], [ASKER, 600], // the request, talked over once (a 320 ms gap the kids filled)
    [OTHERS, 8_000], // the kids keep going
  ];
  const texts = n => (n === 1 ? "What's the weather tomorrow?" : "Mom, where are my shoes?");
  const now = run({ script, texts });
  assert.equal(now.end, "askerDone", "ends once the asker's words are in");
  assert.equal(now.words, "What's the weather tomorrow?", "with only their words");
  assert.ok(now.at < 1_520 + 1_200 + 200, `about 1.2 s after they stopped (${now.at})`);
  assert.equal(TURN_END[now.end], 9);
  const before = run({ script, texts, rules: OLD_RULES });
  assert.equal(before.end, null, "the old rules never ended it (the cap would)");
}

// The same with the kids only starting after the request: it waits longer
// (2 s, while they're still talking), since it can't tell them from the asker
// trailing off quieter.
{
  const script = [[ASKER, 1_200], [OTHERS, 8_000]];
  const texts = n => (n === 1 ? "Set a timer for ten minutes." : "Can I have a snack?");
  const now = run({ script, texts });
  assert.equal(now.end, "askerDone");
  assert.equal(now.words, "Set a timer for ten minutes.");
  assert.ok(now.at >= 1_200 + TURN_RULES.doneAfterMs - MS && now.at < 1_200 + TURN_RULES.doneAfterMs + 200, `2 s after they stopped (${now.at})`);
}

// A quiet kitchen, and the asker says the end of the request more quietly
// after a pause ("how many points… does Emma have"): never cut to the first half.
{
  const script = [[ASKER, 1_000], [0.004, 500], [OTHERS, 900], [0.004, 3_000]];
  const texts = n => (n === 1 ? "How many points" : "does Emma have?");
  const now = run({ script, texts });
  assert.notEqual(now.end, "askerDone");
  assert.notEqual(now.end, "busy");
  assert.equal(now.listener.busyText, null);
  assert.equal(now.turn.words(), "How many points does Emma have?", "both halves");
}

// A quiet kitchen, nobody else: finished words end it as before.
{
  const script = [[ASKER, 1_200], [0.004, 3_000]];
  const now = run({ script, texts: () => "What time is it?" });
  assert.equal(now.end, "words");
  assert.equal(now.words, "What time is it?");
  const before = run({ script, texts: () => "What time is it?", rules: OLD_RULES });
  assert.equal(before.end, "words");
  assert.equal(before.at, now.at, "same timing as before");
}

// Words that trail off keep waiting for the rest, even with the kids talking.
{
  const script = [[ASKER, 900], [OTHERS, 2_400], [ASKER, 900], [OTHERS, 6_000]];
  // No pause between the kids and the rest of the request: one segment holds both.
  const texts = n => (n === 1 ? "Remind me to" : n === 2 ? "Mom, look. Take out the trash at seven." : "Where's my ball?");
  const now = run({ script, texts });
  assert.equal(now.end, "askerDone");
  assert.equal(now.words, "Remind me to Mom, look. Take out the trash at seven.", "the first part alone isn't a request");
  assert.ok(!now.words.includes("ball"), "the kids' talk after it is left out");
}

// A follow-up starts from the asker's level the turn before learned: someone
// talking well under it across the room may open it (as before: short
// answers dip under the asker's level), but doesn't keep it going.
{
  const script = [[0.04, 9_000]];
  const carried = run({ kind: "followUp", script, texts: () => "Can I have a snack?", askerLevel: ASKER });
  assert.ok(carried.end === "quiet" || carried.end === "words", `ends on its own (${carried.end})`);
  assert.ok(carried.at < 2_500, `soon (${carried.at})`);
  const fresh = run({ kind: "followUp", script, texts: () => "Can I have a snack?" });
  assert.equal(fresh.end, null, "without it, their talk kept it going (to the cap)");
  // The asker answering does open it, and ends on a short answer.
  const answer = run({ kind: "followUp", script: [[0.004, 400], [ASKER, 700], [OTHERS, 6_000]], texts: n => (n === 1 ? "Holden." : "Where's my ball?"), askerLevel: ASKER });
  assert.equal(answer.speechSeen, true);
  assert.equal(answer.end, "askerDone");
  assert.equal(answer.words, "Holden.");
}

// The follow-up gate: 0.25 s of unbroken talking opens a follow-up (a door
// bang, a clatter or a word from the TV doesn't), whatever level the turn
// before left, so the carried level never loosens or tightens what opens it.
{
  assert.equal(FOLLOW_UP_SPEECH_MS, 250);
  for (const askerLevel of [0, 0.2, 0.01]) {
    const short = run({ kind: "followUp", script: [[0.004, 400], [ASKER, 200], [0.004, 5_000]], texts: () => "Okay.", askerLevel });
    assert.equal(short.speechSeen, false, `200 ms doesn't open it (carried ${askerLevel})`);
    assert.equal(short.end, "nobody", `and it ends quietly (carried ${askerLevel})`);
    const opened = [];
    const long = run({ kind: "followUp", script: [[0.004, 400], [ASKER, 260], [0.004, 5_000]], texts: () => "Okay.", askerLevel, onHeard: heard => opened.push(heard.started) });
    assert.equal(long.speechSeen, true, `260 ms opens it (carried ${askerLevel})`);
    assert.equal(opened.filter(Boolean).length, 1, `started once (carried ${askerLevel})`);
    assert.equal(opened.indexOf(true), (400 + 260) / MS - 1, `on the reading that makes 0.25 s (carried ${askerLevel})`);
    assert.notEqual(long.end, "nobody");
  }
}

// Pieces the rule leans on.
assert.ok(OVERLAP_MS < LIVE_COMMIT_QUIET_MS, "a gap the kids fill counts as talked over before it commits a segment");
assert.ok(TURN_RULES.doneOverMs <= TURN_RULES.doneAfterMs);
assert.deepEqual(new Set(Object.values(TURN_END)).size, Object.keys(TURN_END).length, "each reason its own number");
console.log("turn listener tests passed");

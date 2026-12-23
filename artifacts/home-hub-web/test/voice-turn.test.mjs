// End of turn for the wall screen's voice (src/lib/kioskTurn.ts).
import assert from "node:assert/strict";
import { turnEnd } from "../src/lib/kioskTurn.ts";

const finished = [
  "What time is it?", "Set a timer for ten minutes.", "turn the music on", "what time it is",
  "what's soccer at", "Remind me Friday at 3 to pick up the cake.", "What's the weather like?",
  "Stop.", "thanks", "Thank you.", "Pause", "Turn it up please.", "play some Taylor Swift",
];
const unfinished = [
  "Remind me to", "Set a timer for", "Play some music and", "What's the weather for the", "Add milk, eggs,",
  "Um", "Turn it up and uh", "Remind Emma to bring her", "What's on the calendar for...", "Can you tell me if",
];
const unsure = ["Homie", "Hey.", "", "   "];
for (const text of finished) assert.equal(turnEnd(text), "finished", text);
for (const text of unfinished) assert.equal(turnEnd(text), "unfinished", text);
for (const text of unsure) assert.equal(turnEnd(text), "unsure", JSON.stringify(text));
console.log("voice turn tests passed");

// Talking or quiet, against the room (speechGate).
{
  const { speechGate, FIXED_SPEECH_LEVEL } = await import("../src/lib/kioskTurn.ts");
  const run = (levels, ms = 20) => { const gate = speechGate(); let t = 0; return levels.map(level => gate.loud(level, ms, (t += ms))); };
  const repeat = (level, count) => Array(count).fill(level);
  // A quiet kitchen, then a voice from across the room (0.02): heard, though it's under the old fixed line.
  let heard = run([...repeat(0.004, 40), ...repeat(0.02, 30)]);
  assert.ok(0.02 < FIXED_SPEECH_LEVEL);
  assert.equal(heard.slice(40).filter(Boolean).length, 30, "a far voice in a quiet room is talking");
  assert.equal(heard.slice(0, 40).filter(Boolean).length, 0, "the room itself isn't");
  // A loud fan (0.05, above the old line): speech over it is heard, and when it stops the fan alone is quiet.
  heard = run([...repeat(0.05, 40), ...repeat(0.2, 40), ...repeat(0.05, 60)]);
  assert.ok(heard.slice(40, 80).every(Boolean), "a voice over the fan");
  assert.equal(heard.slice(100).filter(Boolean).length, 0, "the fan alone ends the turn (the old line called it talking forever)");
  // Gaps between words keep the line low through a whole sentence.
  const sentence = []; for (let i = 0; i < 6; i++) sentence.push(...repeat(0.1, 15), ...repeat(0.006, 5));
  heard = run([...repeat(0.006, 20), ...sentence]);
  assert.ok(heard.slice(20).filter(Boolean).length >= 6 * 15 - 2, "every word of a sentence");
  // Never below the floor: hiss in a silent room isn't talking.
  heard = run([...repeat(0.0005, 50), ...repeat(0.008, 20)]);
  assert.equal(heard.filter(Boolean).length, 0);
  // Before it knows the room: the old fixed line.
  assert.equal(speechGate().line(), FIXED_SPEECH_LEVEL);
  console.log("speech gate checks passed");
}

// Who keeps a wake turn going in a busy room (askerGate): the voice that said the name.
{
  const { askerGate, ASKER_LEARN_MS, ASKER_BELOW } = await import("../src/lib/kioskTurn.ts");
  const ms = 20;
  const learn = (gate, levels) => levels.map(level => gate.asker(level, ms));
  const asker = askerGate();
  assert.equal(asker.level(), 0, "nothing known before they talk");
  // Their first 0.6 s (one clatter in it doesn't set the level).
  const first = Array.from({ length: ASKER_LEARN_MS / ms }, (_, i) => (i === 3 ? 0.9 : 0.1 + (i % 5) * 0.01));
  assert.ok(learn(asker, first).every(Boolean), "while it learns, every reading counts");
  assert.ok(asker.level() > 0.1 && asker.level() < 0.2, `their level, not the clatter (${asker.level()})`);
  assert.equal(asker.asker(0.06, ms), true, "their quieter syllables still count");
  assert.equal(asker.asker(0.1 * ASKER_BELOW * 0.8, ms), false, "someone across the room doesn't");
  assert.equal(asker.asker(0.5, ms), true, "anyone louder does (it may be them, closer)");
  // Surely them: at least half their level (ASKER_SURE); between that and the gate could be anyone.
  const { ASKER_SURE } = await import("../src/lib/kioskTurn.ts");
  assert.equal(asker.sure(asker.level() * ASKER_SURE), true);
  assert.equal(asker.sure(asker.level() * ASKER_SURE * 0.9), false);
  assert.equal(asker.sure(asker.level() * 0.3, 0.25), true, "a lower share when asked");
  assert.equal(askerGate().sure(0.01), true, "anything while it's still learning");
  // A follow-up starts from the level the turn before learned: no learning, the line is there at once.
  const carried = askerGate(0.2);
  assert.equal(carried.level(), 0.2);
  assert.equal(carried.asker(0.2 * ASKER_BELOW * 0.8, ms), false, "someone across the room doesn't open it");
  assert.equal(carried.asker(0.12, ms), true);
  assert.equal(askerGate(0).level(), 0, "nothing carried: it learns as before");
  console.log("asker gate checks passed");
}

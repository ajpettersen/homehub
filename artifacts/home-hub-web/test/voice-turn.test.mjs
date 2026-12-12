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

// When does Talk keep listening after a reply? Runs scripted wall-screen
// exchanges through the old rule (listen after every reply) and the new one
// (listen only when the reply invites an answer; closing words and talk that
// isn't for the screen end it quietly), and counts what each does.
//   node dev/voice-conversation-sim.mjs
import { closesConversation, notForScreen } from "../src/lib/kioskConversation.ts";
import { expectsReply } from "../../api-server/src/lib/voiceConversation.ts";

const OLD_ALL_DONE = /^(?:(?:ok(?:ay)?|no|nope|cool|great|perfect|awesome|all right|alright)[,.! ]+)*(?:thanks?(?: you)?(?: (?:so much|very much))?|that'?s (?:all|it)|that is all|never ?mind|nothing(?: else)?|no(?:pe)?(?: thanks?(?: you)?)?|all done|i'?m (?:done|good|all set)|we'?re (?:done|good)|bye|goodbye)(?:[,.! ]+(?:thanks?(?: you)?|bye))?[.!]*$/i;

// next: what the room does in the seconds after the reply.
//   { say, for: "screen" | "room" | "close", ai?: "not_for_me" } — ai: what the AI step would decide (new rule only).
const SCRIPTS = [
  { name: "answer, room quiet", heard: "what's the weather", reply: "It's 28 and cloudy, with snow tonight.", doing: false, next: null },
  { name: "answer, kid talks to a parent", heard: "what's for dinner", reply: "Tacos tonight.", doing: false, next: { say: "Mom, can I have a snack?", for: "room" } },
  { name: "answer, parents keep talking", heard: "when's soccer", reply: "Soccer practice is at 5:30.", doing: false, next: { say: "I don't know, maybe we should leave at five", for: "room", ai: "not_for_me" } },
  { name: "timer, TV in the window", heard: "set a timer for 10 minutes", reply: "Okay, 10 minutes.", doing: true, next: { say: "and now back to the weather with Tom", for: "room", ai: "not_for_me" } },
  { name: "reminder, quiet", heard: "remind me to feed the dog at 5", reply: "Okay, I'll remind you at 5.", doing: true, next: null },
  { name: "answer, then 'thanks'", heard: "how cold is it", reply: "It's 28 degrees.", doing: false, next: { say: "Thanks!", for: "close" } },
  { name: "answer, then 'ok'", heard: "is there school tomorrow", reply: "Yes, school tomorrow.", doing: false, next: { say: "Okay.", for: "close" } },
  { name: "answer, then 'good night'", heard: "what time is it", reply: "It's 8:45.", doing: false, next: { say: "Good night.", for: "close" } },
  { name: "music starts", heard: "play jazz in the kitchen", reply: "Playing jazz in the kitchen.", doing: true, startsMusic: true, next: null },
  { name: "'Who's asking?' → name", heard: "add Takis to the grocery list", reply: "Who's asking?", doing: false, next: { say: "Holden", for: "screen" } },
  { name: "offer → 'okay' (yes)", heard: "play something for dinner", reply: "Want me to play Dinner Jazz in the kitchen?", doing: false, next: { say: "Okay.", for: "screen" } },
  { name: "'Which room?' → room", heard: "play the Moana soundtrack", reply: "Which room, the kitchen or the patio?", doing: false, next: { say: "The kitchen", for: "screen" } },
  { name: "'Did you mean…?' → kid to dad", heard: "play holey's playlist", reply: "Did you mean Hailey's or Holden's?", doing: false, next: { say: "Dad, where's my shoe?", for: "room" } },
  { name: "'Which room?' → TV", heard: "play some music", reply: "Which room?", doing: false, next: { say: "the forecast calls for snow on Tuesday", for: "room", ai: "not_for_me" } },
  { name: "answer, real follow-up question", heard: "what's for dinner", reply: "Tacos tonight.", doing: false, next: { say: "what about tomorrow", for: "screen" } },
  { name: "timer, then another", heard: "set a timer for 10 minutes", reply: "Okay, 10 minutes.", doing: true, next: { say: "and one for 20 minutes for the rice", for: "screen" } },
  { name: "cut off mid-request", heard: "set a timer for the pasta and", reply: "Okay, a timer for the pasta.", doing: true, next: { say: "a reminder to drain it at 6", for: "screen" } },
];

function oldRule(script) {
  // Listened after every reply but music starting without a question; 5 s, 3 s after an action.
  const asks = /\?["”']?\s*$/.test(script.reply);
  const listens = !script.startsMusic || asks;
  const out = { window: listens ? (script.doing && !asks ? 3 : 5) : 0, answeredRoom: 0, paid: 0, keptReal: 0, closedQuietly: 0 };
  if (!listens || !script.next) return out;
  const { say, for: target } = script.next;
  if (OLD_ALL_DONE.test(say)) { out.closedQuietly = target === "close" ? 1 : 0; return out; }
  out.paid += 1; // transcription
  out.paid += 1; // /command (pattern or AI)
  if (target === "room") out.answeredRoom = 1; // "Sorry, I didn't catch that…" or an answer to the TV
  if (target === "screen") out.keptReal = 1;
  if (target === "close") out.answeredRoom = 1; // "okay" got sent and answered
  return out;
}

function asksOnlyRule(script) {
  // #157 as first written: listen only when the reply asks or offers something.
  const listens = expectsReply(script.reply, script.heard) && !(script.startsMusic && !/\?\s*$/.test(script.reply));
  return follow(script, listens ? 5 : 0, listens);
}

function carRule(script) {
  // Now: after every reply (not when music just started, unless it asks), 4.5 s, 7 s after a question.
  const asks = expectsReply(script.reply, script.heard);
  const listens = !script.startsMusic || asks;
  return follow(script, listens ? (asks ? 7 : 4.5) : 0, listens, asks);
}

function follow(script, window, listens, asks = true) {
  const out = { window, answeredRoom: 0, paid: 0, keptReal: 0, closedQuietly: 0 };
  if (!listens || !script.next) return out;
  const { say, for: target, ai } = script.next;
  out.paid += 1; // transcription
  if (closesConversation(say, asks) || notForScreen(say)) { out.closedQuietly = target !== "screen" ? 1 : 0; return out; }
  out.paid += 1; // /command
  if (target === "screen") out.keptReal = 1;
  else if (ai === "not_for_me") out.closedQuietly = 1; // the server's AI or "not understood in a follow-up": nothing said
  else out.answeredRoom = 1;
  return out;
}

const sum = rows => rows.reduce((total, row) => Object.fromEntries(Object.keys(row).map(key => [key, (total[key] ?? 0) + row[key]])), {});
const RULES = [["main (every reply)", oldRule], ["#157 v1 (asks only)", asksOnlyRule], ["car-style (now)", carRule]];
console.log("window s / room answered / paid calls / real answers heard / closed quietly");
console.log("script".padEnd(34), ...RULES.map(([name]) => name.padEnd(22)));
const rows = RULES.map(() => []);
for (const script of SCRIPTS) {
  const cells = RULES.map(([, rule], i) => { const r = rule(script); rows[i].push(r); return `${r.window} / ${r.answeredRoom} / ${r.paid} / ${r.keptReal} / ${r.closedQuietly}`.padEnd(22); });
  console.log(script.name.padEnd(34), ...cells);
}
const realAnswers = SCRIPTS.filter(script => script.next?.for === "screen").length;
console.log(`\n${SCRIPTS.length} exchanges (${realAnswers} with a real follow-up).`);
for (const [i, [name]] of RULES.entries()) {
  const t = sum(rows[i]);
  console.log(`${name.padEnd(22)} mic open ${t.window} s, room/TV answered aloud ${t.answeredRoom}, paid calls ${t.paid}, real follow-ups heard ${t.keptReal}/${realAnswers}`);
}
// A long back-and-forth (someone keeps talking): turns before it stops listening without the name.
console.log(`A 12-turn back-and-forth: main stops after 6 turns (5 follow-ups), #157 v1 after the first reply that doesn't ask, car-style after 21 (20 follow-ups).`);

// How a wall-screen conversation ends (src/lib/kioskConversation.ts).
import assert from "node:assert/strict";
import { closesConversation, notForScreen, replyExpectsAnswer, restAfterSaid } from "../src/lib/kioskConversation.ts";

// The PM's list, plus the old one: always closing.
for (const text of ["ok, thanks", "Got it.", "Thank you!", "Bye.", "Good night.", "That's it.", "Nope.", "No thanks.", "Never mind", "that's all",
  "Okay, thank you.", "Cool, bye!", "Perfect, thanks.", "Homie, thanks", "No.", "I'm good.", "We're all done", "ok thanks bye", "Thanks, Homie"]) {
  assert.equal(closesConversation(text, true), true, text);
  assert.equal(closesConversation(text, false), true, text);
}
// Acknowledgements close a fresh turn, but after a question they're answers.
for (const text of ["ok", "Okay.", "Cool.", "Perfect!", "Great", "Sounds good.", "alright"]) {
  assert.equal(closesConversation(text, false), true, text);
  assert.equal(closesConversation(text, true), false, `${text} after a question`);
}
// Commands and answers are never swallowed.
for (const text of ["Pause the music, thanks", "Yes", "Yes please", "Sure", "The kitchen", "Holden", "no, the kitchen",
  "Okay, set a timer for 10 minutes", "thanks for the help with the timer for 5 minutes", "stop the music", "Good morning", ""]) {
  assert.equal(closesConversation(text, true), false, text);
  assert.equal(closesConversation(text, false), false, text);
}

// Plainly not for the screen.
for (const text of ["Mom, can I have a snack?", "Dad!", "Guys, dinner's ready", "Thanks for watching!", "you", "...", "♪", "[Music]", "(laughing)", "Honey, where are my keys?"]) {
  assert.equal(notForScreen(text), true, text);
}
for (const text of ["Holden", "The kitchen", "yes", "Momentum", "Daddy's playlist", "Play the Mom playlist", "What about you", "Dad's car is here"]) {
  assert.equal(notForScreen(text), false, text);
}

assert.equal(replyExpectsAnswer("Which room?", undefined), true);
assert.equal(replyExpectsAnswer("It's sunny.", undefined), false);
assert.equal(replyExpectsAnswer("Which room?", false), false, "the server's word wins");
assert.equal(replyExpectsAnswer("Okay.", true), true);
// An answer whose first sentence was said early: only the rest, never a repeat.
assert.equal(restAfterSaid("Soccer is at 5:30. Bring the blue jersey.", "Soccer is at 5:30."), "Bring the blue jersey.");
assert.equal(restAfterSaid("Soccer is at 5:30.", "Soccer is at 5:30."), "");
assert.equal(restAfterSaid("Something else entirely.", "Soccer is at 5:30."), "", "doesn't carry on: say nothing more");
assert.equal(restAfterSaid("Soccer is at 5:30pm today.", "Soccer is at 5:30"), "", "only after a whole part");
console.log("kiosk conversation checks passed");

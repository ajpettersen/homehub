import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  GUESTS_OFF_REPLY, NOT_UNDERSTOOD_QUESTION_REPLY, NOT_UNDERSTOOD_REPLY, isGuestArrivalQuestion, normalizeTranscript, notUnderstoodReply,
} from "../src/lib/voiceCommands";

// The short "didn't catch that" and the "cabin guests" switch (AJ, 2026-12-15).

let failed = 0;
function check(name: string, fn: () => void) {
  try { fn(); } catch (err) { failed++; console.error(`✗ ${name}\n`, err); }
}

check("didn't catch that is one short line", () => {
  assert.equal(NOT_UNDERSTOOD_REPLY, "Sorry, I didn't catch that.");
  assert.equal(notUnderstoodReply("blorp the frumble"), NOT_UNDERSTOOD_REPLY);
  assert.equal(notUnderstoodReply("purple monkey dishwasher"), NOT_UNDERSTOOD_REPLY);
  // One example, only for something that sounded like a question.
  assert.equal(notUnderstoodReply("what's the frumble"), NOT_UNDERSTOOD_QUESTION_REPLY);
  assert.equal(notUnderstoodReply("Is the blorp ready?"), NOT_UNDERSTOOD_QUESTION_REPLY);
  assert.equal(notUnderstoodReply("frumble?"), NOT_UNDERSTOOD_QUESTION_REPLY);
  assert.ok(NOT_UNDERSTOOD_QUESTION_REPLY.split(/like/).length === 2, "one example at most");
});

check("guest questions are recognized", () => {
  for (const said of [
    "When do the cabin guests arrive?", "when are the guests coming", "is anyone at the cabin this weekend",
    "is the cabin empty", "when's the next Airbnb", "who's staying at the cabin", "when do the renters check out",
    "is the cabin booked next week",
  ]) assert.ok(isGuestArrivalQuestion(normalizeTranscript(said)), said);
  for (const said of [
    "is the cabin cold", "what's for dinner", "set a timer for 5 minutes", "play music at the cabin", "clean the guest room",
    "check out our deals", "check in on the sport court",
    "remind me the guests are coming at 5",
  ]) assert.ok(!isGuestArrivalQuestion(normalizeTranscript(said)), said);
  assert.equal(GUESTS_OFF_REPLY, "I can't share that here.");
});

check("the off switch reaches the route and the AI's read", () => {
  const src = (file: string) => readFileSync(path.resolve("src", file), "utf8");
  const route = src("routes/kioskVoice.ts");
  assert.match(route, /!followUp && \(matched\.type === "not_understood" \|\| matched\.type === "read"\) && isGuestArrivalQuestion\(normalizeTranscript\(plain\)\)\) \{\s*if \(!\(await voiceMayShareStays\(scope\.householdId\)\)\) matched = \{ type: "refused", reply: GUESTS_OFF_REPLY \};/);
  const data = src("lib/voiceHouseholdData.ts");
  assert.match(data, /case "cabin_stays": return \(await voiceMayShareStays\(scope\.householdId\)\) \? cabinStays\(scope, today\) : STAYS_OFF_NOTE;/);
  const settings = src("lib/kioskVoiceSettings.ts");
  assert.match(settings, /guestArrivals: row\?\.guestArrivals \?\? true/, "on until 0117 is applied or a parent turns it off");
  // The voice gate fails closed: only a missing column or table (not applied yet) reads as on.
  assert.match(settings, /return code === "42703" \|\| code === "42P01";/);
});

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("voice quiet fallback and guest switch: ok");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  NOT_UNDERSTOOD_QUESTION_REPLY, NOT_UNDERSTOOD_REPLY, notUnderstoodReply,
} from "../src/lib/voiceCommands";

// The short "didn't catch that" (AJ, 2026-12-15), and cabin guests always answered.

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

check("cabin guests are always answered (the switch was removed 2026-12-15)", () => {
  const src = (file: string) => readFileSync(path.resolve("src", file), "utf8");
  assert.doesNotMatch(src("routes/kioskVoice.ts"), /GUESTS_OFF_REPLY|voiceMayShareStays/);
  assert.match(src("lib/voiceHouseholdData.ts"), /case "cabin_stays": return cabinStays\(scope, today\);/);
});

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("voice quiet fallback and guest switch: ok");

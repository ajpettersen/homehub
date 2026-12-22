// Questions are for the AI step, not the free patterns (test:voice-questions).
//
// The free patterns in lib/voiceCommands.ts answer a household's own
// commands and questions for nothing. On 2026-12-22 they also took 113 of
// these 400-odd ordinary smart-speaker questions: "how did John D.
// Rockefeller die" became a chore check-off, "who sings Let It Go" read
// out what's playing, "how many stars are on the flag" read the kids'
// stars, "how much is a million dollars" was refused as money. Each
// question below must reach the AI step (voiceNeedsAi), heard plainly, with
// a timer running and as a follow-up, and after a lead word ("wait, …").
// Locks, codes, passwords, settings and pairing stay refused without the
// AI, however they're asked, and so does the family's own money
// (FAMILY_MONEY). A question after a lead word never acts (NEVER_ACTIONS).
// And the household's own commands keep working (COMMANDS).

import assert from "node:assert/strict";
import { parseVoiceCommand, stripWakeName, voiceNeedsAi, type VoiceAction, type VoiceContext } from "../src/lib/voiceCommands";
import { COMMANDS, FAMILY_MONEY, KEPT_REFUSED_QUESTIONS, NEVER_ACTIONS, QUESTIONS } from "./voice-questions.corpus";

// A household like the owner's: rooms, cameras, a vacuum, the family's first names and a pet.
const HOUSE: VoiceContext = {
  localTime: "16:30",
  weekday: 2,
  roomNames: ["Kitchen", "Sport Court", "Basement", "Living Room", "Upstairs Bath", "Patio"],
  cameras: [
    { key: "k1", name: "Sport Court", kind: "camera" },
    { key: "k2", name: "Front Door", kind: "doorbell" },
    { key: "k3", name: "Lakeside", kind: "camera" },
  ],
  familyNames: ["AJ", "Emily", "Holden", "Brody", "Daphne", "Biscuit"],
  petNames: ["Biscuit"],
  vacuums: [{ name: "Rosie", rooms: ["Kitchen", "Living Room", "Hallway"] }],
  timers: [],
};
const WITH_TIMERS: VoiceContext = { ...HOUSE, timers: [{ label: "Pasta", ringing: false }, { label: "Eggs", ringing: false }] };
const VARIANTS: Array<[string, VoiceContext]> = [
  ["plain", HOUSE],
  ["timer running", WITH_TIMERS],
  ["follow-up", { ...HOUSE, followUp: true }],
];

/** What the route does with it: the AI step, or the free action's kind. */
function outcome(said: string, context: VoiceContext): { label: string; action: VoiceAction } {
  const plain = stripWakeName(said, "Homie");
  const action = parseVoiceCommand(plain, context);
  if (voiceNeedsAi(action, plain)) return { label: "ai", action };
  return { label: action.type === "read" ? `read:${action.topic}` : action.type, action };
}

let failures = 0;
function fail(message: string) {
  failures += 1;
  console.error(`  ${message}`);
}

// Every question reaches the AI.
assert.equal(new Set(QUESTIONS).size, QUESTIONS.length, "no question is listed twice");
assert.ok(QUESTIONS.length >= 300, "at least 300 questions");
let grabbed = 0;
for (const question of QUESTIONS) {
  const wrong = VARIANTS.flatMap(([name, context]) => {
    const { label } = outcome(question, context);
    return label === "ai" ? [] : [`${name}: ${label}`];
  });
  if (wrong.length > 0) {
    grabbed += 1;
    fail(`${JSON.stringify(question)} should reach the AI, but became ${wrong.join(", ")}`);
  }
}

// A lead word doesn't make a question a command: "wait, who invented pizza" is still the AI's.
const LEADS = ["wait", "well", "oh", "hmm", "actually", "i wonder"];
let leadMisses = 0;
for (const question of QUESTIONS) {
  for (const lead of LEADS) {
    const { label } = outcome(`${lead} ${question}`, HOUSE);
    if (label !== "ai") {
      leadMisses += 1;
      fail(`${JSON.stringify(`${lead} ${question}`)} should reach the AI, but became ${label}`);
    }
  }
}

// Locks, codes, passwords, settings and pairing, and the family's own money:
// refused by the pattern, never sent to the AI.
for (const question of [...KEPT_REFUSED_QUESTIONS, ...FAMILY_MONEY]) {
  for (const [name, context] of VARIANTS) {
    const { label } = outcome(question, context);
    if (label !== "refused") fail(`${JSON.stringify(question)} (${name}) should stay refused without the AI, but became ${label}`);
  }
}

// Asking whether something happened never does it: the AI or a refusal, never a free action or read.
for (const question of NEVER_ACTIONS) {
  for (const [name, context] of VARIANTS) {
    const { label } = outcome(question, context);
    if (label !== "ai" && label !== "refused") fail(`${JSON.stringify(question)} (${name}) asks, but became ${label}`);
  }
}

// The household's own commands and questions keep working.
for (const [said, expected, timers] of COMMANDS) {
  const { label } = outcome(said, timers ? WITH_TIMERS : HOUSE);
  if (label !== expected) fail(`${JSON.stringify(said)} should be ${expected}, but became ${label}`);
}

console.log(`voice-questions: ${QUESTIONS.length - grabbed} of ${QUESTIONS.length} questions reach the AI (plain, timer running, follow-up); ${QUESTIONS.length * LEADS.length - leadMisses} of ${QUESTIONS.length * LEADS.length} after a lead word; ${KEPT_REFUSED_QUESTIONS.length + FAMILY_MONEY.length} kept refused; ${NEVER_ACTIONS.length} past-tense questions never act; ${COMMANDS.length} commands checked.`);
assert.equal(failures, 0, `${failures} voice phrase(s) went the wrong way (listed above)`);
console.log("voice-questions tests passed");

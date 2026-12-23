// "Guess by voice who's asking" (AJ, 2026-12-17): whose taught voice said the
// wake name is a label for a grocery ask's asker, a "remind me" reminder and
// "who am I?", and nothing else. Run: pnpm --filter @workspace/api-server run test:voice-speaker-guess
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

process.env.SESSION_SECRET ??= "voice-speaker-guess-test-secret-voice-speaker";
const { SpeakerGuess, resolveSpeaker, speakerLogKind } = await import("../src/lib/voiceSpeakerGuess");
const { speakerKey } = await import("../src/lib/wakeVoices");
const { nameAnswer } = await import("../src/lib/voiceConversation");
const {
  isWhoIsTalking, parseReminderPeople, parseVoiceCommand, voiceNeedsAi, NOT_A_NAME_ANSWER,
  SPEAKER_SURE_MEMORY, SPEAKER_UNSURE_REPLY, speakerCantReply, speakerHelloReply, speakerSureReply,
} = await import("../src/lib/voiceCommands");
const { claimGroceryWho, dropUnclaimedGroceryWho, holdGroceryWho, pendingGroceryWho, takeGroceryWho } = await import("../src/lib/voiceGroceryWho");
const { expectsReply } = await import("../src/lib/voiceConversation");
const { guessMayFill, resolveReminderPeople } = await import("../src/lib/voiceReminderWho");
const { kidsAskMessage } = await import("../src/lib/parentAlertRules");
const { ACTIVITY_GUESSED_BY_VOICE, activityText } = await import("../src/lib/householdActivity");

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "../src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8");

const family = [
  { id: 1, name: "AJ Pettersen", role: "parent" },
  { id: 2, name: "Holden", role: "child" },
  { id: 3, name: "Daphne", role: "child" },
  { id: 4, name: "Biscuit", role: "pet" },
];
const HOUSEHOLD = 7;
const taught = [1, 2, 3, 4].map(memberId => ({ memberId, key: speakerKey(HOUSEHOLD, memberId, "Homie") }));
const wake = { followUp: false, viaWake: true };

test("the guess counts only on the turn right after a wake, as a well-formed key", () => {
  const key = taught[1].key;
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest({ key, sure: true }, wake)), "sure");
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest({ key, sure: false }, wake)), "unsure");
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest(undefined, wake)), "none");
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest({ key: "Holden", sure: true }, wake)), "none", "a name is not a key");
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest({ key, sure: "yes" }, wake)), "none");
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest({ key, sure: true }, { followUp: true, viaWake: true })), undefined, "never a follow-up");
  assert.equal(speakerLogKind(SpeakerGuess.fromRequest({ key, sure: true }, { followUp: false, viaWake: false })), undefined, "never a tap");
});

test("a sure guess names the taught parent or child whose key it is; anything else doesn't", () => {
  const sure = (key: string) => SpeakerGuess.fromRequest({ key, sure: true }, wake);
  assert.deepEqual(resolveSpeaker(sure(taught[1].key), taught, family), { kind: "sure", member: family[1] });
  assert.deepEqual(resolveSpeaker(sure(taught[0].key), taught, family), { kind: "sure", member: family[0] }, "parents too");
  assert.deepEqual(resolveSpeaker(sure(taught[3].key), taught, family), { kind: "unsure" }, "never a pet");
  assert.deepEqual(resolveSpeaker(SpeakerGuess.fromRequest({ key: taught[1].key, sure: false }, wake), taught, family), { kind: "unsure" });
  assert.deepEqual(resolveSpeaker(sure(speakerKey(HOUSEHOLD + 1, 2, "Homie")), taught, family), { kind: "unsure" }, "another household's key");
  assert.deepEqual(resolveSpeaker(sure(speakerKey(HOUSEHOLD, 2, "Hey Homie")), taught, family), { kind: "unsure" }, "an old wake name's key");
  assert.deepEqual(resolveSpeaker(SpeakerGuess.fromRequest(undefined, wake), taught, family), { kind: "unsure" }, "a wake with no guess");
  assert.deepEqual(resolveSpeaker(SpeakerGuess.fromRequest({ key: taught[1].key, sure: true }, { followUp: true, viaWake: true }), taught, family), { kind: "cant" });
  assert.deepEqual(resolveSpeaker(SpeakerGuess.fromRequest({ key: taught[1].key, sure: true }, { followUp: false, viaWake: false }), taught, family), { kind: "cant" });
  assert.deepEqual(resolveSpeaker(sure(taught[1].key), [], family), { kind: "cant" }, "nobody taught");
  assert.deepEqual(resolveSpeaker(sure(taught[3].key), [taught[3]], family), { kind: "cant" }, "only a pet taught counts as nobody");
  assert.deepEqual(resolveSpeaker(sure(taught[1].key), taught, family.filter(member => member.id !== 2)), { kind: "unsure" }, "someone no longer in the family");
  assert.deepEqual(resolveSpeaker(null, taught, family), { kind: "cant" });
});

test("\"who am I?\" is its own free pattern, read-only, and never sent to the AI", () => {
  for (const said of ["Who am I?", "Do you know who I am?", "Do you know who's talking?", "Who's talking?", "Guess who this is!", "Can you tell who this is?", "Do you know my voice?", "Who is this?", "guess who"]) {
    assert.equal(isWhoIsTalking(said), true, said);
    const action = parseVoiceCommand(said);
    assert.deepEqual(action, { type: "speaker.who" }, said);
    assert.equal(voiceNeedsAi(action, said), false, said);
  }
  for (const said of ["who is talking at the game", "who is this song by", "who's coming to dinner", "remind me who is picking up Holden"]) {
    assert.notEqual(parseVoiceCommand(said).type, "speaker.who", said);
  }
  assert.equal(speakerSureReply("Daphne"), "You sound like Daphne!");
  assert.equal(expectsReply(SPEAKER_UNSURE_REPLY, "who am I"), true, "unsure asks, and listens for a name");
  assert.equal(speakerCantReply("Homie"), "I can only guess when you say Homie first, and a parent has taught me your voice in Settings.");
  assert.match(speakerCantReply(null), /say my name first/);
  assert.equal(speakerHelloReply("Daphne"), "Hi, Daphne!");
});

test("\"us\" and \"we\" are more than the one talking, so a guess never fills them in", () => {
  assert.equal(parseReminderPeople("me")?.us, undefined);
  assert.equal(parseReminderPeople("me")?.self, true);
  for (const said of ["us", "we", "both of us", "the two of us", "ourselves"]) assert.equal(parseReminderPeople(said)?.us, true, said);
});

test("a guess stands in only for \"me\" or no name, never a name said that isn't the family's", () => {
  const people = family.map(member => ({ ...member }));
  const mayGuess = (said: string) => {
    const action = parseVoiceCommand(said, { localTime: "09:00" });
    assert.equal(action.type, "reminder.add", said);
    const who = (action as { who?: Parameters<typeof resolveReminderPeople>[0] }).who;
    return guessMayFill(who, resolveReminderPeople(who, people));
  };
  assert.equal(mayGuess("remind me to take my pills at 5 pm"), true);
  assert.equal(mayGuess("remind me and Holden to pack at 5 pm"), true, "the \"me\" part");
  assert.equal(mayGuess("set a reminder to take out the trash at 7 pm"), true, "no name");
  assert.equal(mayGuess("remind Grandma to bring the pie at 5 pm"), false, "Grandma isn't the one talking");
  assert.equal(mayGuess("remind me and Grandma to bring the pie at 5 pm"), false);
  assert.equal(mayGuess("remind us to take out the trash at 7 pm"), false);
  assert.equal(mayGuess("remind Holden to take his library book at 7 pm"), false, "everyone named is known");
  assert.equal(mayGuess("remind everyone to pack at 7 pm"), false);
});

test("parents see a guessed asker as a guess: Kitchen, the push and Activity", () => {
  const ask = (id: number, name: string | null, byVoice = false) => ({ id, householdId: 1, name, createdAt: 1, ...(byVoice ? { byVoice } : {}) });
  assert.equal(kidsAskMessage("grocery", [ask(1, "Holden Pettersen", true)]).body, "Holden (by voice) asked for something on the grocery list. Add it or decline it in Kitchen.");
  assert.equal(kidsAskMessage("grocery", [ask(1, "Holden", true), ask(2, "Daphne")]).body, "Holden (by voice) and Daphne asked for things on the grocery list. Add or decline them in Kitchen.");
  assert.match(kidsAskMessage("grocery", [ask(1, "Holden", true), ask(2, "Holden")]).body, /^Holden asked/, "said by name too: no guess to flag");
  assert.match(kidsAskMessage("grocery", [ask(1, null)]).body, /^The wall screen asked/);
  assert.equal(activityText({ kind: "request.grocery", count: 1, target: "Takis", detail: ACTIVITY_GUESSED_BY_VOICE, subjectName: null }), "asked for “Takis” from the store (name guessed by voice)");
  assert.equal(activityText({ kind: "request.grocery", count: 1, target: "Takis", detail: null, subjectName: null }), "asked for “Takis” from the store");
});

test("answers to \"Who's asking?\" and \"Who's this?\" are one name", () => {
  assert.equal(nameAnswer("Holden"), "Holden");
  assert.equal(nameAnswer("It's Holden."), "Holden");
  assert.equal(nameAnswer("I'm Daphne"), "Daphne");
  assert.equal(nameAnswer("my name is Daphne"), "Daphne");
  assert.equal(nameAnswer("Holden here"), "Holden");
  assert.equal(nameAnswer("add milk to the list"), null);
  for (const word of ["me", "no", "okay", "thanks", "mom"]) assert.ok(NOT_A_NAME_ANSWER.test(nameAnswer(word) ?? word), word);
});

test("\"Who's asking?\" waits two minutes, only for the turn right after it asked", () => {
  const now = 1_000_000;
  holdGroceryWho(9, 55, now);
  assert.equal(takeGroceryWho(9, "add takis to the grocery list", now), null, "not until the asking turn has claimed it");
  claimGroceryWho(9, "add takis to the grocery list");
  assert.equal(takeGroceryWho(9, "something else", now + 1000), null, "only right after that turn");
  assert.equal(takeGroceryWho(9, "add takis to the grocery list", now + 1000)?.requestId, 55);
  assert.equal(takeGroceryWho(9, "add takis to the grocery list", now + 2000), null, "taken once");
  holdGroceryWho(9, 56, now);
  claimGroceryWho(9, "x");
  assert.equal(takeGroceryWho(9, "x", now + 121_000), null, "two minutes");
  holdGroceryWho(9, 57, now);
  dropUnclaimedGroceryWho(9);
  assert.equal(pendingGroceryWho(9), null, "a request that filed one but never asked lets it go");
});

// ---- The guarantee: a label for three things, nothing else. ----

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.(ts|tsx|mjs|js)$/.test(name) ? [full] : [];
  });
}

/** The text without comments, so only code counts. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** The body of a top-level `async function name(` in a file. */
function functionBody(text: string, name: string): string {
  const start = text.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = text.indexOf("\n}\n", start);
  return text.slice(start, end + 2);
}

test("only routes/kioskVoice.ts uses the guess, and only in its three places", () => {
  const users = sourceFiles(src).filter(file => /from\s+["'][./]*(?:lib\/)?voiceSpeakerGuess["']|import\(["'][^"']*voiceSpeakerGuess/.test(readFileSync(file, "utf8"))).map(file => path.relative(src, file)).sort();
  assert.deepEqual(users, ["routes/kioskVoice.ts"]);
  // And nothing else names its readers in code.
  for (const file of sourceFiles(src)) {
    const rel = path.relative(src, file);
    if (rel === "routes/kioskVoice.ts" || rel === "lib/voiceSpeakerGuess.ts") continue;
    assert.ok(!/\b(?:SpeakerGuess|groceryAskerByVoice|reminderPersonByVoice|whoIsTalking|resolveSpeaker)\b/.test(code(readFileSync(file, "utf8"))), rel);
  }
  const route = read("routes/kioskVoice.ts");
  const readers: Array<[string, string]> = [
    ["groceryAskerByVoice(", "askForGrocery"],
    ["reminderPersonByVoice(", "addReminder"],
    ["whoIsTalking(", "answerWhoIsTalking"],
  ];
  for (const [reader, owner] of readers) {
    const body = functionBody(route, owner);
    const everywhere = route.split(reader).length - 1;
    const inOwner = body.split(reader).length - 1;
    assert.equal(everywhere, 1, `${reader} is called once`);
    assert.equal(inOwner, 1, `${reader} only in ${owner}`);
  }
  assert.ok(!/resolveSpeaker|speakerKey|taughtSpeakerKeys/.test(route), "the route never reads keys or the rule directly");
  // runOne hands the guess only to those three.
  const runOne = functionBody(route, "runOne");
  const uses = runOne.match(/\bvoiceGuess\b/g) ?? [];
  assert.equal(uses.length, 4, "runOne's parameter plus three calls");
  assert.match(runOne, /addReminder\(action, scope, today, fromAi, voiceGuess\)/);
  assert.match(runOne, /askForGrocery\(action, scope, voiceGuess\)/);
  assert.match(runOne, /answerWhoIsTalking\(scope, voiceGuess\)/);
  // In the request, it goes only to runOne (the AI step's actions run through runOne too).
  const all = route.match(/\bvoiceGuess\b/g) ?? [];
  const command = route.slice(route.indexOf('router.post("/kiosk/voice/command"'));
  assert.equal((command.match(/\bvoiceGuess\b/g) ?? []).length, 4, "made once, logged as a kind, passed to runOne twice");
  assert.equal(all.length, 4 + 4 + 2 + 2 + 2, "and nowhere else in the route");
  // A name only guessed is said to the room but never handed back to the AI or kept for follow-ups.
  assert.match(route, /return \{ ok: outcome\.ok, result: outcome\.noName \?\? outcome\.reply(?:, \.\.\.\(outcome\.sayAsIs \? \{ sayAsIs: true \} : \{\}\))? \};/);
  assert.match(route, /: outcome\.noName \?\? outcome\.reply \}\);/);
  assert.equal((route.match(/result: outcome\.reply\b/g) ?? []).length, 0);
  assert.match(functionBody(route, "askForGrocery"), /source === "voice" \? \{ noName: groceryAskReply\(result\.text, null\) \}/);
  assert.match(functionBody(route, "addReminder"), /reminderReply\(said, action\.day, parsed\.value\.time, onDate, \["you", \.\.\.others\]/);
  assert.match(runOne, /result\.known \? \{ noName: SPEAKER_SURE_MEMORY \}/);
  assert.equal(SPEAKER_SURE_MEMORY, "(I said whose voice it sounded like.)", "no name in what's kept");
  // "Remind Grandma…" never goes to the one talking (guessMayFill).
  assert.match(functionBody(route, "addReminder"), /guessMayFill\(action\.who, people\) \? await reminderPersonByVoice\(/);
  // Never to the AI as data, and never logged.
  for (const file of ["lib/voiceAi.ts", "lib/voiceBrain.ts", "lib/voiceHouseholdData.ts", "lib/voiceHouseholdReads.ts"]) {
    assert.ok(!/SpeakerGuess|voiceGuess|voiceKeys|speakerKey|taughtSpeakerKeys/.test(read(file)), `${file} never sees the guess`);
  }
  for (const line of route.split("\n").filter(text => /req\.log|logger\./.test(text))) {
    assert.ok(!/req\.body\?\.speaker|speaker\.key|\bkey\b:/.test(line), line);
  }
  // The guess object is opaque: nothing outside the module can read the key.
  const lib = read("lib/voiceSpeakerGuess.ts");
  assert.match(lib, /const held = new WeakMap<SpeakerGuess, Turn>\(\)/);
  assert.match(lib, /private constructor\(\)/);
  assert.ok(!/export (?:const|let) held|export function (?:keyOf|turnOf)/.test(lib));
});

test("no route that changes or unlocks something reads it", () => {
  const forbidden = [
    "routes/chores.ts", "routes/points.ts", "routes/kioskRing.ts", "routes/kioskThermostatChange.ts", "routes/kioskWake.ts",
    "lib/chorePoints.ts", "lib/kioskExitPin.ts", "lib/kioskStars.ts", "lib/kioskThermostatChange.ts", "lib/voiceCameras.ts",
  ];
  for (const file of forbidden) {
    let text = "";
    try { text = read(file); } catch { continue; }
    assert.ok(!/voiceSpeakerGuess|SpeakerGuess|groceryAskerByVoice|reminderPersonByVoice|whoIsTalking/.test(code(text)), file);
  }
  // In the route, the chore, camera and music paths never see it.
  const route = read("routes/kioskVoice.ts");
  for (const owner of ["completeChore"]) assert.ok(!/speaker/i.test(functionBody(route, owner)), owner);
});

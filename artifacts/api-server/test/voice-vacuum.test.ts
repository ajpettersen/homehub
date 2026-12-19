import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseVoiceCommand, voiceNeedsAi, type VoiceContext } from "../src/lib/voiceCommands";
import { VOICE_AI_TOOLS, aiCallToAction, systemPrompt } from "../src/lib/voiceAi";
import { isOwnLine } from "../src/lib/voiceOwnLines";
import {
  VACUUM_LIMIT_REPLY,
  VACUUM_NIGHT_REPLY,
  VACUUM_NOT_CONNECTED_REPLY,
  VACUUM_NO_ANSWER_REPLY,
  VACUUM_RECONNECT_REPLY,
  VACUUM_REFUSED_REPLY,
  VACUUM_STATUS_MEMORY,
  VACUUM_UNAVAILABLE_REPLY,
  formatVacuums,
  mightBeAboutVacuum,
  parseVacuumPhrase,
  vacuumCommandReply,
  vacuumNeedsEarlierTalk,
  vacuumNight,
  vacuumNightZone,
  vacuumReplyForMemory,
  vacuumStatusReply,
  type VoiceVacuum,
} from "../src/lib/voiceVacuum";
import type { VacuumCard, VacuumsAnswer } from "../src/lib/vacuums";
import { VOICE_READ_TOPICS } from "../src/lib/voiceHouseholdReads";

function kioskVoiceSource(): string {
  return readFileSync(path.resolve("src/routes/kioskVoice.ts"), "utf8");
}
const vacuums: VoiceVacuum[] = [{ name: "Rosie", rooms: ["Kitchen", "Living Room", "Hallway", "Master Bedroom", "Kids Bathroom", "Office"] }];
const context: VoiceContext = { vacuums, familyNames: ["Holden", "Daphne", "Emily", "AJ"], petNames: ["Biscuit"], localTime: "16:30" };
const parse = (text: string, ctx: VoiceContext = context) => parseVoiceCommand(text, ctx);
const command = (text: string, ctx: VoiceContext = context) => {
  const action = parse(text, ctx);
  return action.type === "vacuum.command" ? [action.command, action.rooms, action.vacuum] : action.type === "vacuum.status" ? ["status", action.vacuum] : action.type;
};

// ── the owner's phrases ───────────────────────────────────────────────────────
assert.deepEqual(command("start the vacuum"), ["start", [], null]);
assert.deepEqual(command("vacuum the kitchen"), ["rooms", ["Kitchen"], null]);
assert.deepEqual(command("stop the vacuum"), ["pause", [], null]);
assert.deepEqual(command("pause the vacuum"), ["pause", [], null]);
assert.deepEqual(command("send the vacuum home"), ["home", [], null]);
assert.deepEqual(command("send the vacuum to the dock"), ["home", [], null]);
assert.deepEqual(command("where's the vacuum"), ["status", null]);
assert.deepEqual(command("is the vacuum done"), ["status", null]);
assert.deepEqual(command("is the vacuum stuck"), ["status", null]);

// ── other ways of saying it ──────────────────────────────────────────────────
assert.deepEqual(command("can you start the robot vacuum"), ["start", [], null]);
assert.deepEqual(command("turn on the roborock"), ["start", [], null]);
assert.deepEqual(command("run the robot"), ["start", [], null]);
assert.deepEqual(command("start vacuuming"), ["start", [], null]);
assert.deepEqual(command("vacuum the whole house"), ["start", [], null]);
assert.deepEqual(command("vacuum the living room and the hallway"), ["rooms", ["Living Room", "Hallway"], null]);
assert.deepEqual(command("vacuum the kitchen with the robot"), ["rooms", ["Kitchen"], null]);
assert.deepEqual(command("have the robot clean the office"), ["rooms", ["Office"], null]);
assert.deepEqual(command("start the vacuum in the kitchen"), ["rooms", ["Kitchen"], null]);
assert.deepEqual(command("send the vacuum to the kitchen"), ["rooms", ["Kitchen"], null]);
assert.deepEqual(command("vacuum the master bedroom"), ["rooms", ["Master Bedroom"], null]);
assert.deepEqual(command("vacuum the kids bathroom"), ["rooms", ["Kids Bathroom"], null]);
assert.deepEqual(command("vacuum the livingroom"), ["rooms", ["Living Room"], null], "spelled together");
assert.deepEqual(command("vacuum the hall way"), ["rooms", ["Hallway"], null]);
assert.deepEqual(command("vacuum the kichen"), ["rooms", ["Kitchen"], null], "misheard, loosely matched");
assert.deepEqual(command("stop vacuuming"), ["pause", [], null]);
assert.deepEqual(command("tell the robot to stop"), ["pause", [], null]);
assert.deepEqual(command("vacuum go home"), ["home", [], null]);
assert.deepEqual(command("send the robot back to its base"), ["home", [], null]);
assert.deepEqual(command("dock the vacuum"), ["home", [], null]);
assert.deepEqual(command("how's the vacuum doing"), ["status", null]);
assert.deepEqual(command("what's the vacuum's battery"), ["status", null]);
assert.deepEqual(command("is the robot still cleaning"), ["status", null]);
assert.deepEqual(command("did the vacuum finish"), ["status", null]);
// Its own name works like "the vacuum".
assert.deepEqual(command("start rosie"), ["start", [], "Rosie"]);
assert.deepEqual(command("send rosie home"), ["home", [], "Rosie"]);
assert.deepEqual(command("where's rosie"), ["status", "Rosie"]);
assert.deepEqual(command("rosie clean the kitchen"), ["rooms", ["Kitchen"], "Rosie"]);
// …unless a family member or a pet has that name.
const daphneBot: VoiceContext = { ...context, vacuums: [{ name: "Daphne", rooms: ["Kitchen"] }] };
assert.notDeepEqual(command("stop daphne", daphneBot), ["pause", [], "Daphne"], "a kid's name alone never moves the vacuum");
assert.notDeepEqual(command("where's daphne", daphneBot)[0], "status");
assert.deepEqual(command("stop the vacuum", daphneBot), ["pause", [], null]);
assert.equal(mightBeAboutVacuum("stop daphne", ["Daphne"], ["Daphne"]), false);
assert.equal(mightBeAboutVacuum("stop rosie", ["Rosie"], ["Daphne"]), true);
// …or a room or speaker: "stop upstairs" stays music's, "stop the vacuum" still works.
{
  const upstairs: VoiceContext = { ...context, vacuums: [{ name: "Upstairs", rooms: ["Kitchen"] }], roomNames: ["Upstairs Hall", "Kitchen"] };
  for (const said of ["stop upstairs", "pause upstairs", "where's upstairs", "upstairs stop"]) {
    const found = parse(said, upstairs).type;
    assert.ok(found !== "vacuum.command" && found !== "vacuum.status", `${said}: ${found}`);
  }
  assert.deepEqual(command("stop the vacuum", upstairs), ["pause", [], null]);
  assert.deepEqual(command("stop upstairs", { ...upstairs, roomNames: [] }), ["pause", [], "Upstairs"], "no clash, so the name works");
  const den: VoiceContext = { ...context, vacuums: [{ name: "Den", rooms: ["Kitchen"] }], placeNames: ["Den Echo"] };
  assert.notDeepEqual(command("pause den", den), ["pause", [], "Den"], "a speaker's name too");
  assert.deepEqual(command("pause the robot", den), ["pause", [], null]);
  assert.equal(mightBeAboutVacuum("stop the music upstairs", ["Upstairs"], [], ["Upstairs Hall"]), false);
  assert.equal(mightBeAboutVacuum("stop upstairs", ["Upstairs"], [], []), true);
  const viaAi = aiCallToAction({ name: "vacuum", args: { action: "pause", rooms: [], vacuum: "Upstairs" } },
    { localTime: "16:30", said: "stop the music upstairs", timers: [], roomNames: ["Upstairs Hall"], vacuums: [{ name: "Upstairs", rooms: [] }] });
  assert.equal(viaAi.type, "not_understood", "the AI can't pause a vacuum named like a room on a music phrase");
  const viaSpeaker = aiCallToAction({ name: "vacuum", args: { action: "pause", rooms: [], vacuum: "Den" } },
    { localTime: "16:30", said: "pause den", timers: [], speakers: ["Den"], vacuums: [{ name: "Den", rooms: [] }] });
  assert.equal(viaSpeaker.type, "not_understood");
}
// Two vacuums: the one that knows the room, else the server asks which.
const two: VoiceContext = { ...context, vacuums: [{ name: "Rosie", rooms: ["Kitchen", "Hallway"] }, { name: "Upstairs Bot", rooms: ["Bedroom", "Hallway"] }] };
assert.deepEqual(command("vacuum the bedroom", two), ["rooms", ["Bedroom"], "Upstairs Bot"]);
assert.deepEqual(command("vacuum the hallway", two), ["rooms", ["Hallway"], null]);
assert.deepEqual(command("start the upstairs bot", two), ["start", [], "Upstairs Bot"]);

// ── rooms it doesn't know ────────────────────────────────────────────────────
{
  const unknown = parse("start the vacuum in the garage");
  assert.equal(unknown.type, "refused");
  assert.match((unknown as { reply: string }).reply, /^The vacuum doesn't know that room\. It knows the Kitchen, Living Room, Hallway/);
  assert.equal(voiceNeedsAi(unknown, "start the vacuum in the garage"), false, "answered for free");
  // "Vacuum the X" without the vacuum named and X not a room: not about the robot at all.
  assert.notEqual(parse("vacuum the car").type, "vacuum.command");
  assert.notEqual(parse("vacuum the car").type, "refused");
  // Several rooms fit: ask, and say how to answer (a bare room isn't about the vacuum).
  const many: VoiceContext = { ...context, vacuums: [{ name: "Rosie", rooms: ["Bedroom 1", "Bedroom 2", "Bedroom 3", "Bedroom 4", "Bedroom 5"] }] };
  const which = parse("start the vacuum in the bedroom", many);
  assert.equal(which.type, "refused");
  assert.match((which as { reply: string }).reply, /^Which room\? Say "vacuum" and the room: /);
}

// ── not the vacuum ───────────────────────────────────────────────────────────
for (const text of [
  "I need to vacuum the kitchen",
  "I'm going to vacuum the kitchen",
  "we have to vacuum the living room",
  "vacuum the kitchen is done",
  "I already vacuumed the kitchen",
  "mark vacuum the kitchen done",
  "stop",
  "pause",
  "stop the music",
  "pause the music",
  "set a timer for 10 minutes",
  "play kitchen music",
  "is the cabin cold",
]) {
  const action = parse(text);
  assert.ok(action.type !== "vacuum.command" && action.type !== "vacuum.status", `${text} → ${action.type}`);
}
// The chore "Vacuum the living room", checked off by voice, is still a chore.
assert.notEqual(parse("I finished vacuum the living room").type, "vacuum.command");
// No vacuum connected: "vacuum the kitchen" isn't taken, "start the vacuum" says none is connected (server side).
assert.notEqual(parse("vacuum the kitchen", { ...context, vacuums: [] }).type, "vacuum.command");
assert.deepEqual(command("start the vacuum", { ...context, vacuums: [] }), ["start", [], null]);
assert.equal(parseVacuumPhrase("x".repeat(200), "", vacuums), null);

// ── the night rule (the owner may change it) ─────────────────────────────────
assert.equal(vacuumNight("22:00"), true);
assert.equal(vacuumNight("23:59"), true);
assert.equal(vacuumNight("03:15"), true);
assert.equal(vacuumNight("05:59"), true);
assert.equal(vacuumNight("06:00"), false);
assert.equal(vacuumNight("21:59"), false);
assert.equal(vacuumNight(undefined), false);
// The household's stored zone, never the screen's word for it; the screen's only when none is stored.
assert.equal(vacuumNightZone("America/Chicago", "Pacific/Kiritimati"), "America/Chicago");
assert.equal(vacuumNightZone("UTC", "America/Chicago"), "America/Chicago");
assert.equal(vacuumNightZone(undefined, "America/Chicago"), "America/Chicago");
assert.match(kioskVoiceSource(), /householdZones\(\[householdId\]\)[\s\S]{0,120}vacuumNightZone\(stored, screenZone\)/);
assert.equal(VACUUM_NIGHT_REPLY, "I don't start the vacuum at night.");
// The route checks it for start and rooms only; pause and send home work at night.
const kioskVoice = readFileSync(path.resolve("src/routes/kioskVoice.ts"), "utf8");
assert.match(kioskVoice, /if \(\(action\.command === "start" \|\| action\.command === "rooms"\) && vacuumNight\(await householdClock\(scope\.householdId, timeZone\)\)\) \{\s*return \{ action: \{ \.\.\.shown, done: false \}, reply: VACUUM_NIGHT_REPLY/);
assert.match(kioskVoice, /if \(!takeWallVacuumCommand\(scope\.householdId\)\) return/);
// The screen is told what kind of command it was, never the vacuum's name or rooms.
assert.match(kioskVoice, /const shown = \{ type: action\.type, command: action\.command \};/);

// ── replies: fixed wording skips moderation; names and rooms never do ───────
for (const line of [
  "Okay, starting the vacuum.", "Okay, pausing the vacuum.", "Okay, sending the vacuum home.",
  VACUUM_NIGHT_REPLY, VACUUM_RECONNECT_REPLY, VACUUM_REFUSED_REPLY, VACUUM_NOT_CONNECTED_REPLY, VACUUM_UNAVAILABLE_REPLY, VACUUM_NO_ANSWER_REPLY,
  "The vacuum is on the dock, with 100% battery.", "The vacuum is charging on the dock, at 45%.", "The vacuum is paused.", "The vacuum is going back to the dock.",
]) assert.ok(isOwnLine(line), line);
for (const line of [
  "Okay, vacuuming the Kitchen.",
  "Okay, starting Rosie.",
  "Okay, Rosie is vacuuming the Kitchen.",
  "The vacuum is cleaning the Kitchen, with 80% battery.",
  "The vacuum needs help: a wheel is stuck.",
  "Rosie is on the dock, with 90% battery.",
  "The vacuum doesn't know that room. It knows the Kitchen.",
]) assert.ok(!isOwnLine(line), `${line} carries household text, so it's moderated`);

assert.equal(vacuumCommandReply({ ok: true, action: "start", name: "Rosie", rooms: [], onlyOne: true }), "Okay, starting the vacuum.");
assert.equal(vacuumCommandReply({ ok: true, action: "rooms", name: "Rosie", rooms: ["Kitchen", "Hallway"], onlyOne: true }), "Okay, vacuuming the Kitchen and Hallway.");
assert.equal(vacuumCommandReply({ ok: true, action: "pause", name: "Rosie", rooms: [], onlyOne: false }), "Okay, pausing Rosie.");
assert.equal(vacuumCommandReply({ ok: true, action: "home", name: "Rosie", rooms: [], onlyOne: true }), "Okay, sending the vacuum home.");
assert.equal(vacuumCommandReply({ ok: false, problem: "reconnect" }), VACUUM_RECONNECT_REPLY);
assert.equal(vacuumCommandReply({ ok: false, problem: "which_vacuum", names: ["Rosie", "Max"] }), "Which vacuum? Say its name too: Rosie or Max.");

// Follow-up memory keeps no lists of rooms or vacuum names, and no status words.
assert.equal(vacuumReplyForMemory("The vacuum doesn't know that room. It knows the Kitchen and Office."), "The vacuum doesn't know that room.");
assert.equal(vacuumReplyForMemory(vacuumCommandReply({ ok: false, problem: "unknown_room", rooms: ["Kitchen", "Office"] })), "The vacuum doesn't know that room.");
assert.equal(vacuumReplyForMemory(vacuumCommandReply({ ok: false, problem: "which_vacuum", names: ["Rosie", "Max"] })), "Which vacuum? Say its name too.");
assert.equal(vacuumReplyForMemory('Which room? Say "vacuum" and the room: the Kids Bathroom or the Master Bathroom.'), 'Which room? Say "vacuum" and the room.');
assert.equal(vacuumReplyForMemory("Okay, starting the vacuum."), null);
{
  const route = kioskVoice;
  assert.match(route, /ok: answer\?\.status === "ok", noName: VACUUM_STATUS_MEMORY \}/, "the status is remembered as a placeholder");
  assert.equal((route.match(/const kept = vacuumReplyForMemory\((?:reply|action\.reply)\);/g) ?? []).length, 2, "refusals are remembered without their lists");
  assert.match(route, /: outcome\.noName \?\? outcome\.reply \}\);/, "what's remembered is noName when there is one");
  assert.doesNotMatch(VACUUM_STATUS_MEMORY, /Rosie|Kitchen/);
}

const card = (over: Partial<VacuumCard> = {}): VacuumCard => ({
  key: "k", name: "Rosie", model: "roborock.vacuum.a51", supported: true, phase: "docked", text: "Docked", needsHelp: false,
  battery: 100, lastCleanedAt: null, rooms: ["Kitchen"], readAt: new Date(0).toISOString(), ...over,
});
const answer = (cards: VacuumCard[], over: Partial<VacuumsAnswer> = {}): VacuumsAnswer => ({ status: "ok", vacuums: cards, stale: false, ...over });
assert.equal(vacuumStatusReply(answer([card()]), null), "The vacuum is on the dock, with 100% battery.");
assert.equal(vacuumStatusReply(answer([card({ phase: "charging", text: "Charging", battery: 45 })]), null), "The vacuum is charging on the dock, at 45%.");
assert.equal(vacuumStatusReply(answer([card({ phase: "stuck", text: "Stuck: a wheel is stuck", needsHelp: true })]), null), "The vacuum needs help: a wheel is stuck.");
assert.equal(vacuumStatusReply(answer([card({ phase: "cleaning", text: "Cleaning the Kitchen", battery: 80 })]), null), "The vacuum is cleaning the Kitchen, with 80% battery.");
assert.equal(vacuumStatusReply(answer([], { status: "not_connected" }), null), VACUUM_NOT_CONNECTED_REPLY);
assert.equal(vacuumStatusReply(answer([], { status: "reconnect" }), null), VACUUM_RECONNECT_REPLY);
assert.equal(vacuumStatusReply(answer([card(), card({ name: "Max", battery: 50 })]), "max"), "Max is on the dock, with 50% battery.");
// The last reading, when Roborock was slow: said with its age, still the server's own wording.
{
  const read = Date.UTC(2026, 11, 18, 15);
  const old = answer([card({ readAt: new Date(read).toISOString() })], { stale: true });
  const late = vacuumStatusReply(old, null, read + 12 * 60_000);
  assert.equal(late, "The vacuum is on the dock, with 100% battery. That was 12 minutes ago.");
  assert.ok(isOwnLine(late), "an old reading is still fixed wording");
  assert.ok(isOwnLine(vacuumStatusReply(answer([card({ phase: "charging", text: "Charging", battery: 45, readAt: new Date(read).toISOString() })], { stale: true }), null, read + 2 * 3_600_000)));
  assert.equal(vacuumStatusReply(old, null, read + 20_000), "The vacuum is on the dock, with 100% battery.", "a reading under a minute old needs no note");
  assert.equal(vacuumStatusReply({ ...old, stale: false }, null, read + 12 * 60_000), "The vacuum is on the dock, with 100% battery.");
  assert.match(formatVacuums(old, read + 12 * 60_000), /\(Roborock didn't answer just now: this is the last reading, from 12 minutes ago\.\)/);
}

// household_info "vacuum": named fields only.
{
  const now = Date.UTC(2026, 11, 18, 15);
  const text = formatVacuums(answer([card({ lastCleanedAt: new Date(now - 3 * 3_600_000).toISOString() })]), now);
  assert.match(text, /- Rosie: Docked; 100% battery; last cleaned 3 hours ago; rooms: Kitchen/);
  assert.doesNotMatch(text, /roborock\.vacuum|"k"|readAt|1970/);
  assert.ok((VOICE_READ_TOPICS as readonly string[]).includes("vacuum"));
}

// ── the AI's vacuum tool ─────────────────────────────────────────────────────
{
  const tool = VOICE_AI_TOOLS.find(item => item.name === "vacuum");
  assert.ok(tool, "the vacuum tool exists");
  const schema = JSON.stringify(tool);
  assert.match(schema, /"enum":\["start","pause","home"\]/, "start, pause and send home; nothing else");
  assert.doesNotMatch(schema, /map|camera|schedule|setting|suction|mop|dnd|do not disturb/i);
  const ai = (args: Record<string, unknown>, said: string, vacuumList = vacuums) =>
    aiCallToAction({ name: "vacuum", args }, { localTime: "16:30", said, timers: [], family: ["Holden", "Daphne"], pets: ["Biscuit"], vacuums: vacuumList });
  assert.deepEqual(ai({ action: "start", rooms: [], vacuum: null }, "could you get the vacuum going"), { type: "vacuum.command", command: "start", rooms: [], vacuum: null });
  assert.deepEqual(ai({ action: "home", rooms: [], vacuum: null }, "the robot should go charge"), { type: "vacuum.command", command: "home", rooms: [], vacuum: null });
  assert.deepEqual(ai({ action: "start", rooms: ["Kitchen"], vacuum: null }, "the robot needs to do the kitchen floor"), { type: "vacuum.command", command: "rooms", rooms: ["Kitchen"], vacuum: null });
  // No cue word: never (a calendar title can't start it).
  assert.equal(ai({ action: "start", rooms: [], vacuum: null }, "what's on today").type, "not_understood");
  // A room nobody said: never.
  assert.equal(ai({ action: "start", rooms: ["Office"], vacuum: null }, "start the vacuum").type, "not_understood");
  // A room it doesn't know: never.
  assert.equal(ai({ action: "start", rooms: ["Garage"], vacuum: null }, "vacuum the garage with the robot").type, "not_understood");
  // Anything but start, pause, home: never.
  for (const action of ["stop", "map", "settings", "mop", "spot", "find"]) assert.equal(ai({ action, rooms: [], vacuum: null }, "the vacuum").type, "not_understood", action);
  // Its name is a cue too, unless it's a family member's or a pet's.
  assert.deepEqual(ai({ action: "pause", rooms: [], vacuum: "Rosie" }, "rosie hold on"), { type: "vacuum.command", command: "pause", rooms: [], vacuum: "Rosie" });
  assert.equal(ai({ action: "pause", rooms: [], vacuum: "Daphne" }, "daphne hold on", [{ name: "Daphne", rooms: [] }]).type, "not_understood");
  // A vacuum the person didn't name is left for the server to pick.
  assert.deepEqual(ai({ action: "pause", rooms: [], vacuum: "Rosie" }, "pause the robot"), { type: "vacuum.command", command: "pause", rooms: [], vacuum: null });
  // A word for the action, not just a vacuum word: a status question plus a calendar title can't start it.
  for (const said of [
    "is the robot vacuum done?", "is the robot vacuum done in the kitchen", "is the vacuum running", "is the vacuum going",
    "when did the vacuum last clean", "did the vacuum start", "Homie, did the robot do the kitchen?", "what's the vacuum's battery",
    "where's the robot", "do you know if the vacuum is done", "have you started the vacuum", "has the robot run today", "how's the vacuum doing", "rosie's vacuum is stuck",
  ]) {
    assert.equal(ai({ action: "start", rooms: [], vacuum: null }, said).type, "not_understood", said);
    assert.equal(ai({ action: "start", rooms: ["Kitchen"], vacuum: null }, said).type, "not_understood", said);
  }
  assert.equal(ai({ action: "pause", rooms: [], vacuum: null }, "is the robot vacuum done?").type, "not_understood");
  assert.equal(ai({ action: "home", rooms: [], vacuum: null }, "is the robot vacuum done?").type, "not_understood");
  // With the wake name in front, a modal question, or a question tucked into a request: still questions.
  const withWake = (args: Record<string, unknown>, said: string, wakeName: string | null) =>
    aiCallToAction({ name: "vacuum", args }, { localTime: "16:30", said, timers: [], family: ["Holden", "Daphne"], vacuums, wakeName });
  for (const said of [
    "Hey Homie, is the vacuum going to clean today?",
    "Hey Homie, what's the vacuum going to do today",
    "Homie, will the vacuum run today?",
    "Homie, should the robot clean today?",
    "Homie, can you tell me if the robot is going to clean today",
    "Okay Homie, do you know if the vacuum will run today",
    "Homie, I wonder whether the robot cleaned the kitchen",
    "Homie, is it going to vacuum the kitchen?",
  ]) {
    for (const wake of ["Homie", null]) {
      assert.equal(withWake({ action: "start", rooms: [], vacuum: null }, said, wake).type, "not_understood", `${said} (${wake})`);
      assert.equal(withWake({ action: "start", rooms: ["Kitchen"], vacuum: null }, said, wake).type, "not_understood", `${said} (${wake})`);
    }
  }
  for (const wake of ["Homie", null]) {
    assert.deepEqual(withWake({ action: "start", rooms: [], vacuum: null }, "can you start the vacuum", wake), { type: "vacuum.command", command: "start", rooms: [], vacuum: null });
    assert.deepEqual(withWake({ action: "start", rooms: [], vacuum: null }, "Hey Homie, can you start the vacuum?", wake), { type: "vacuum.command", command: "start", rooms: [], vacuum: null });
    assert.deepEqual(withWake({ action: "start", rooms: ["Kitchen"], vacuum: null }, "could you vacuum the kitchen", wake), { type: "vacuum.command", command: "rooms", rooms: ["Kitchen"], vacuum: null });
    assert.deepEqual(withWake({ action: "start", rooms: ["Kitchen"], vacuum: null }, "Homie, could you vacuum the kitchen with the robot", wake), { type: "vacuum.command", command: "rooms", rooms: ["Kitchen"], vacuum: null });
    assert.equal(withWake({ action: "start", rooms: [], vacuum: null }, "Homie, will you start the robot", wake).type, "vacuum.command");
  }
  // The model can't swap one action for another.
  assert.equal(ai({ action: "pause", rooms: [], vacuum: null }, "start the robot").type, "not_understood");
  assert.equal(ai({ action: "home", rooms: [], vacuum: null }, "pause the robot").type, "not_understood");
  assert.equal(ai({ action: "start", rooms: [], vacuum: null }, "send the robot home").type, "not_understood");
  // Requests still work, polite or not.
  for (const said of ["can you start the vacuum?", "why don't you run the robot", "turn the robot on", "Homie, could you vacuum the kitchen with the robot", "robot, resume", "the vacuum can continue now", "have the robot do the kitchen"]) {
    assert.notEqual(ai({ action: "start", rooms: said.includes("kitchen") ? ["Kitchen"] : [], vacuum: null }, said).type, "not_understood", said);
  }
  assert.equal(ai({ action: "pause", rooms: [], vacuum: null }, "robot, freeze").type, "vacuum.command");
  assert.equal(ai({ action: "home", rooms: [], vacuum: null }, "the vacuum needs to recharge").type, "vacuum.command");
  assert.equal(ai({ action: "home", rooms: [], vacuum: null }, "put the robot back on its base").type, "vacuum.command");
  // Follow-ups (no wake name): starting only right after vacuum talk; pausing and sending home always.
  const after = (args: Record<string, unknown>, said: string, before: string | null) =>
    aiCallToAction({ name: "vacuum", args }, { localTime: "16:30", said, timers: [], family: ["Holden", "Daphne"], vacuums, followUp: true, vacuumBefore: before });
  assert.equal(after({ action: "start", rooms: [], vacuum: null }, "start the vacuum", null).type, "not_understood", "a TV line can't start it");
  assert.equal(after({ action: "start", rooms: ["Kitchen"], vacuum: null }, "vacuum the kitchen with the robot", null).type, "not_understood");
  assert.deepEqual(after({ action: "pause", rooms: [], vacuum: null }, "stop the vacuum", null), { type: "vacuum.command", command: "pause", rooms: [], vacuum: null });
  assert.deepEqual(after({ action: "home", rooms: [], vacuum: null }, "send the robot home", null), { type: "vacuum.command", command: "home", rooms: [], vacuum: null });
  assert.deepEqual(after({ action: "start", rooms: ["Living Room"], vacuum: null }, "and the living room too", "vacuum the kitchen"),
    { type: "vacuum.command", command: "rooms", rooms: ["Living Room"], vacuum: null });
  assert.deepEqual(after({ action: "start", rooms: [], vacuum: null }, "do it again", "Homie, start the vacuum"), { type: "vacuum.command", command: "start", rooms: [], vacuum: null });
  assert.equal(after({ action: "start", rooms: [], vacuum: null }, "is it done?", "vacuum the kitchen").type, "not_understood", "still a word for the action now");
  assert.equal(after({ action: "start", rooms: ["Office"], vacuum: null }, "and the living room too", "vacuum the kitchen").type, "not_understood", "only rooms said");
  assert.equal(after({ action: "start", rooms: ["Living Room"], vacuum: null }, "the living room", "how's the vacuum doing").type, "not_understood", "a room alone after a status question isn't a start");
  assert.equal(after({ action: "start", rooms: ["Living Room"], vacuum: null }, "clean the living room", "how's the vacuum doing").type, "vacuum.command");
  assert.equal(ai({ action: "start", rooms: [], vacuum: null }, "start the vacuum").type, "vacuum.command", "with the wake name, as before");
  // The pattern path's rule, and the route uses it.
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.command", command: "start" }, true, false), true);
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.command", command: "rooms" }, true, false), true);
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.command", command: "rooms" }, true, true), false);
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.command", command: "start" }, false, false), false);
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.command", command: "pause" }, true, false), false);
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.command", command: "home" }, true, false), false);
  assert.equal(vacuumNeedsEarlierTalk({ type: "vacuum.status" }, true, false), false);
  const route = kioskVoiceSource();
  assert.match(route, /if \(vacuumNeedsEarlierTalk\(matched, followUp, lastTurn\?\.vacuum === true\)\) \{[\s\S]{0,240}type: "not_for_me"/);
  assert.match(route, /context\.vacuumBefore = followUp && lastTurn\?\.vacuum \? lastTurn\.heard : null;/);
  assert.match(route, /context\.wakeName = wakeName;/, "the AI's vacuum check gets the wake name to take off");
  const prompt = systemPrompt(true);
  assert.match(prompt, /vacuum/);
}

console.log("voice vacuum tests passed");

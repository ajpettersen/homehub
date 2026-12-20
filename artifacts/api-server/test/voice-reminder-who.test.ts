// Who a voice reminder is for, and the two follow-ups ("Who's the reminder
// for?", "What time?"): lib/voiceReminderWho.ts. Pattern only, no database.
import assert from "node:assert/strict";
import { REMINDER_TIME_REPLY, parseVoiceCommand } from "../src/lib/voiceCommands";
import {
  TIME_UNCLEAR_REPLY,
  answerToReminderTime,
  claimReminderWho,
  dropUnclaimedReminderWho,
  holdReminderWho,
  parseWhoAnswer,
  pendingReminderWho,
  resolveReminderPeople,
  takeReminderWho,
  titleForOne,
  titleWithUnknown,
} from "../src/lib/voiceReminderWho";

const family = [
  { id: 1, name: "AJ Pettersen", role: "parent" },
  { id: 2, name: "Emily", role: "parent" },
  { id: 3, name: "Holden", role: "child" },
  { id: 4, name: "Brody", role: "child" },
  { id: 5, name: "Daphne", role: "child" },
  { id: 6, name: "Biscuit", role: "pet" },
  { id: 7, name: "AJ", role: "parent" }, // a duplicate parent record: the lowest id wins
];
const nobody = { names: [], self: false, family: false, kids: false };
const ids = (people: { id: number }[]) => people.map(person => person.id);

// --- Resolving names --------------------------------------------------------
{
  const one = resolveReminderPeople({ ...nobody, names: ["holden"] }, family);
  assert.deepEqual(ids(one.members), [3]);
  assert.equal(one.ask, false);
  assert.equal(one.family, false);

  const parent = resolveReminderPeople({ ...nobody, names: ["aj"] }, family);
  assert.deepEqual(ids(parent.members), [1], "parents too, by first name, lowest id");

  const kids = resolveReminderPeople({ ...nobody, kids: true }, family);
  assert.deepEqual(ids(kids.members), [3, 4, 5], "the kids: one each, never the pet");

  const pet = resolveReminderPeople({ ...nobody, names: ["biscuit"] }, family);
  assert.deepEqual(ids(pet.members), [], "never a pet");
  assert.deepEqual(pet.unknown, ["biscuit"]);
  assert.equal(pet.ask, true, "nobody in the family: saved for everyone and asked");

  const meAndDaphne = resolveReminderPeople({ ...nobody, names: ["daphne"], self: true }, family);
  assert.deepEqual(ids(meAndDaphne.members), [5]);
  assert.equal(meAndDaphne.family, true, "a stand-in for 'me' until it's answered");
  assert.equal(meAndDaphne.ask, true);

  const none = resolveReminderPeople(nobody, family);
  assert.deepEqual(ids(none.members), []);
  assert.equal(none.family, true);
  assert.equal(none.ask, true);

  const everyone = resolveReminderPeople({ ...nobody, family: true, names: ["holden"] }, family);
  assert.deepEqual(ids(everyone.members), []);
  assert.equal(everyone.family, true);
  assert.equal(everyone.ask, false, "everyone: no question");

  const twice = resolveReminderPeople({ ...nobody, names: ["holden", "holden"], kids: true }, family);
  assert.deepEqual(ids(twice.members), [3, 4, 5], "no one twice");
}

// --- Words said to one person ----------------------------------------------
assert.equal(titleForOne("Take his library book", false), "Take your library book");
assert.equal(titleForOne("Brush their teeth", false), "Brush your teeth");
assert.equal(titleForOne("Take my pills", false), "Take my pills", "'my' is only the answerer's after 'me'");
assert.equal(titleForOne("Take my pills", true), "Take your pills");
assert.equal(titleForOne("His recital", false), "Your recital");
// "Remind me I have Wings on Day 3": said back to the one who asked.
assert.equal(titleForOne("I have wings", true), "You have wings");
assert.equal(titleForOne("I'm on bus duty", true), "You're on bus duty");
assert.equal(titleForOne("I am line leader", true), "You are line leader");
assert.equal(titleForOne("Bring the book I borrowed", true), "Bring the book you borrowed");
assert.equal(titleForOne("I have wings", false), "I have wings", "'I' is only the answerer's after 'me'");
assert.equal(titleForOne("Pick up the iPad", true), "Pick up the iPad", "not a word on its own");
assert.equal(titleWithUnknown("Bring the pie", ["grandma"]), "Grandma, bring the pie");
assert.equal(titleWithUnknown("Bring the pie", []), "Bring the pie");

// --- "Who's the reminder for?" answers --------------------------------------
assert.deepEqual(parseWhoAnswer("Holden"), { ...nobody, names: ["holden"] });
assert.deepEqual(parseWhoAnswer("It's for Holden."), { ...nobody, names: ["holden"] });
assert.deepEqual(parseWhoAnswer("me, AJ"), { ...nobody, names: ["aj"] }, "'me, AJ': the name is who 'me' was");
assert.deepEqual(parseWhoAnswer("Holden and Brody"), { ...nobody, names: ["holden", "brody"] });
assert.deepEqual(parseWhoAnswer("everyone"), { ...nobody, family: true });
assert.deepEqual(parseWhoAnswer("the family"), { ...nobody, family: true });
assert.deepEqual(parseWhoAnswer("the kids"), { ...nobody, kids: true });
assert.deepEqual(parseWhoAnswer("me"), { ...nobody, self: true });
assert.equal(parseWhoAnswer("what's the weather"), null, "a new request, not an answer");
assert.equal(parseWhoAnswer("set a timer for 5 minutes"), null);
assert.equal(parseWhoAnswer(""), null);

// --- Between turns -------------------------------------------------------------
{
  const now = 1_000_000;
  const item = { reminderId: 9, title: "Pack", day: 1, time: "18:00", onDate: "2026-12-16", toDo: true, self: true, heard: "" };
  holdReminderWho(1, item, now);
  assert.equal(takeReminderWho(1, "remind me to pack at 6", now + 1000), null, "not claimed by its turn yet");
  claimReminderWho(1, "remind me to pack at 6");
  assert.equal(takeReminderWho(1, "something else", now + 1000), null, "only right after the turn that asked");
  assert.equal(takeReminderWho(1, "remind me to pack at 6", now + 1000)?.reminderId, 9);
  assert.equal(takeReminderWho(1, "remind me to pack at 6", now + 1000), null, "taken once");

  holdReminderWho(2, { ...item, heard: "x" }, now);
  assert.equal(takeReminderWho(2, "x", now + 3 * 60_000), null, "gone after two minutes");

  holdReminderWho(3, item, now);
  dropUnclaimedReminderWho(3);
  assert.equal(pendingReminderWho(3), null, "a request that never asked doesn't leave one behind");
  holdReminderWho(4, { ...item, heard: "asked" }, now);
  dropUnclaimedReminderWho(4);
  assert.notEqual(pendingReminderWho(4), null, "one that asked stays for its answer");
  assert.equal(takeReminderWho(5, "x", now), null, "other households see nothing");
}

// --- "What time?" answers --------------------------------------------------------
{
  const last = { heard: "Remind Holden to take his library book.", reply: REMINDER_TIME_REPLY };
  const context = { localTime: "16:00", weekday: 2 };
  const check = (said: string, expected: Record<string, unknown>) => {
    const again = answerToReminderTime(last, said, REMINDER_TIME_REPLY);
    assert.equal(typeof again, "string", said);
    const action = parseVoiceCommand(again as string, context) as Record<string, unknown>;
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(action[key], value, `${said}: ${key}`);
  };
  check("at 5", { type: "reminder.add", time: "17:00", day: 0, title: "Take his library book" });
  check("5 pm", { type: "reminder.add", time: "17:00" });
  check("tomorrow at 7:30", { type: "reminder.add", time: "07:30", day: 1 });
  check("Make it 6.", { type: "reminder.add", time: "18:00" });
  check("in 20 minutes", { type: "reminder.add", time: "16:20" });
  assert.equal(answerToReminderTime({ heard: "x", reply: "Who's asking? Just say your name." }, "at 5", REMINDER_TIME_REPLY), undefined, "only after 'What time?'");
  assert.equal(answerToReminderTime(last, "what's the weather", REMINDER_TIME_REPLY), null, "not a time: an ordinary request");
  assert.equal(typeof TIME_UNCLEAR_REPLY, "string");

  // A rotation day said without a time keeps its Day through the answer.
  const wings = { heard: "Remind me I have Wings on Day 3.", reply: REMINDER_TIME_REPLY };
  const again = answerToReminderTime(wings, "7:30", REMINDER_TIME_REPLY);
  assert.equal(again, "Remind me I have Wings on Day 3 at 7:30");
  const action = parseVoiceCommand(again as string, context) as Record<string, unknown>;
  assert.deepEqual([action.type, action.title, action.time, action.rotationDay], ["reminder.add", "I have wings", "07:30", 3]);
}

console.log("voice reminder who: ok");

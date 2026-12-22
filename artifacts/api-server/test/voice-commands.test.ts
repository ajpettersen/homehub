import assert from "node:assert/strict";
import {
  calendarReply,
  choresReply,
  describeDuration,
  matchChore,
  mealsReply,
  normalizeTranscript,
  parseDuration,
  parseVoiceCommand,
  pickAsker,
  groceryAskReply,
  planMusic,
  pointsReply,
  POINTS_CHANGE_REPLY,
  REWARD_BY_TAP_REPLY,
  searchPlayReply,
  voiceNeedsAi,
  remindersReply,
  reminderReply,
  reminderSavedAskWho,
  parseReminderPeople,
  REMINDER_TIME_REPLY,
  ROTATION_AND_DAY_REPLY,
  ROTATION_REPEAT_REPLY,
  rotationNotThisWeekReply,
  rotationUnknownReply,
  speakTime,
  timerReply,
  answerToWhichTimer,
  needsWhichTimer,
  whichTimerReply,
  todayReply,
  weatherReply,
  type VoiceAction,
  type VoiceContext,
} from "../src/lib/voiceCommands";
import { SlidingWindowLimiter, takeVoiceSlot } from "../src/lib/voiceLimits";
import {
  AUDIO_UPLOAD_MAX_BYTES,
  COMPRESSED_MAX_BYTES,
  WAV_MAX_SECONDS,
  checkVoiceClip,
  readWavHeader,
  sniffAudioFormat,
} from "../src/lib/voiceAudio";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
  } catch (err) {
    failures++;
    console.error(`✗ ${name}\n  ${(err as Error).message.split("\n").join("\n  ")}`);
  }
}

const afternoon: VoiceContext = { localTime: "14:05" };
const parse = (text: string, context: VoiceContext = afternoon) => parseVoiceCommand(text, context);
const expectAction = (text: string, expected: Partial<VoiceAction> & { type: VoiceAction["type"] }, context?: VoiceContext) =>
  check(`"${text}" → ${expected.type}`, () => {
    const action = parse(text, context);
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual((action as Record<string, unknown>)[key], value, `${key} for "${text}": got ${JSON.stringify(action)}`);
    }
  });
const expectType = (text: string, type: VoiceAction["type"], context?: VoiceContext) => expectAction(text, { type }, context);

// --- Clean-up -------------------------------------------------------------
check("normalizes transcripts", () => {
  assert.equal(normalizeTranscript("Hey HomeHub, set a timer for twenty-five minutes, please."), "set a timer for 25 minutes");
  assert.equal(normalizeTranscript("Alexa, remind me at 4 p.m. to start dinner."), "remind me at 4 pm to start dinner");
  assert.equal(normalizeTranscript("Could you please tell me the weather?"), "tell me the weather");
  assert.equal(normalizeTranscript("three thirty"), "3 30");
  assert.equal(normalizeTranscript("   "), "");
});

check("durations", () => {
  const cases: Array<[string, number]> = [
    ["10 minutes", 600], ["a minute", 60], ["an hour and a half", 5400], ["half an hour", 1800],
    ["1 hour 30 minutes", 5400], ["1 hour and 15 minutes", 4500], ["90 seconds", 90], ["a minute and a half", 90],
    ["2 hours", 7200], ["1.5 hours", 5400], ["a couple of minutes", 120], ["5 mins", 300], ["30 secs", 30],
  ];
  for (const [text, seconds] of cases) assert.equal(parseDuration(text)?.seconds, seconds, text);
  assert.equal(parseDuration("the pasta"), null);
  assert.equal(describeDuration(5400), "1 hour and 30 minutes");
  assert.equal(describeDuration(90), "1 minute and 30 seconds");
  assert.equal(describeDuration(60), "1 minute");
  assert.equal(speakTime("19:30"), "7:30 PM");
  assert.equal(speakTime("08:00"), "8 AM");
  assert.equal(speakTime("12:00"), "noon");
});

// --- Timers ----------------------------------------------------------------
expectAction("Set a timer for 10 minutes", { type: "timer.start", seconds: 600, label: null });
expectAction("set a timer for ten minutes", { type: "timer.start", seconds: 600, label: null });
expectAction("Hey HomeHub, set a 5 minute timer.", { type: "timer.start", seconds: 300, label: null });
expectAction("Start a pasta timer for 12 minutes", { type: "timer.start", seconds: 720, label: "pasta" });
expectAction("set a timer for 8 minutes for the eggs", { type: "timer.start", seconds: 480, label: "eggs" });
expectAction("set a timer called cookies for 11 minutes", { type: "timer.start", seconds: 660, label: "cookies" });
expectAction("Set a timer for an hour and a half", { type: "timer.start", seconds: 5400 });
expectAction("timer 30 seconds", { type: "timer.start", seconds: 30 });
expectAction("Can you set a timer for half an hour please", { type: "timer.start", seconds: 1800 });
expectAction("Twenty minute timer for the oven", { type: "timer.start", seconds: 1200, label: "oven" });
expectAction("set a timer", { type: "not_understood" });
expectAction("set a timer for 30 hours", { type: "not_understood" });

expectAction("Cancel the timer", { type: "timer.cancel", label: null, all: false });
expectAction("Stop the pasta timer", { type: "timer.cancel", label: "pasta", all: false });
expectAction("cancel all timers", { type: "timer.cancel", label: null, all: true });
expectAction("cancel all my timers", { type: "timer.cancel", all: true });
expectAction("Stop", { type: "timer.cancel", label: null, all: false });
expectAction("turn off the timer", { type: "timer.cancel" });

expectAction("How much time is left?", { type: "timer.check", label: null });
expectAction("How long is left on the pasta timer?", { type: "timer.check", label: "pasta" });
expectAction("how much time is left on the timer", { type: "timer.check", label: null });
expectAction("check the timer", { type: "timer.check" });

// --- Kitchen timers (2026-12-15): names, add time, which timer, stopping a ringing one ---
const pastaAndEggs: VoiceContext = { ...afternoon, timers: [{ label: "Pasta", ringing: false }, { label: "Eggs", ringing: false }, { label: "Pasta", number: 2, ringing: false }] };
const pastaRinging: VoiceContext = { ...afternoon, timers: [{ label: "Pasta", ringing: true }, { label: "Eggs", ringing: false }] };
expectAction("set a pasta timer for 10 minutes", { type: "timer.start", seconds: 600, label: "pasta" });
expectAction("timer for the cookies, 12 minutes", { type: "timer.start", seconds: 720, label: "cookies" });
expectAction("set a 5 minute timer called eggs", { type: "timer.start", seconds: 300, label: "eggs" });
expectAction("10 minute timer for the cookies", { type: "timer.start", seconds: 600, label: "cookies" });
// Adding time never starts a new timer ("To pasta" was the bug).
expectAction("add 2 minutes to the pasta timer", { type: "timer.add", seconds: 120, label: "pasta" });
expectAction("add 2 minutes to the timer", { type: "timer.add", seconds: 120, label: null });
expectAction("add a minute", { type: "timer.add", seconds: 60, label: null });
expectAction("add 5 more minutes to the pasta", { type: "timer.add", seconds: 300, label: "pasta" }, pastaAndEggs);
expectAction("give the eggs 2 more minutes", { type: "timer.add", seconds: 120, label: "eggs" }, pastaAndEggs);
expectAction("add 2 minutes to pasta 2", { type: "timer.add", seconds: 120, label: "pasta", number: 2 }, pastaAndEggs);
// "add 2 minutes to the shopping list" isn't a timer.
check("adding time only to a timer", () => assert.notEqual(parse("add 2 minutes to the soup", pastaAndEggs).type, "timer.add"));
// Asking without the word "timer": only a running timer's name counts.
expectAction("how much time is left on the pasta", { type: "timer.check", label: "pasta" }, pastaAndEggs);
expectAction("how much longer on the eggs", { type: "timer.check", label: "eggs" }, pastaAndEggs);
expectAction("how long on my timers", { type: "timer.check", label: null }, pastaAndEggs);
expectAction("how much time is left on pasta 2", { type: "timer.check", label: "pasta", number: 2 }, pastaAndEggs);
// Cancelling by name, with or without "timer"; numbered.
expectAction("cancel the pasta timer", { type: "timer.cancel", label: "pasta", all: false });
expectAction("stop the cookie timer", { type: "timer.cancel", label: "cookie", all: false });
expectAction("cancel the eggs", { type: "timer.cancel", label: "eggs", all: false }, pastaAndEggs);
expectAction("cancel timer 2", { type: "timer.cancel", label: null, number: 2, all: false });
expectAction("cancel both timers", { type: "timer.cancel", all: true });
check("'cancel the dishes' with no such timer isn't a timer", () => assert.notEqual(parse("cancel the dishes", pastaAndEggs).type, "timer.cancel"));
// While one rings: "turn it off", "stop", "okay I'm coming" stop only the ringing one.
for (const said of ["stop", "turn it off", "turn off the alarm", "okay stop", "that's enough", "shut it off", "okay i'm coming", "stop it"]) {
  expectAction(said, { type: "timer.cancel", ringing: true }, pastaRinging);
}
// Not ringing: "turn it off" is still the music's.
check("'turn it off' without a ringing timer pauses music", () => assert.equal(parse("turn it off", pastaAndEggs).type, "music.control"));
check("which timer", () => {
  const timers = pastaAndEggs.timers!;
  assert.equal(needsWhichTimer(parse("cancel the timer", pastaAndEggs), timers), true);
  assert.equal(needsWhichTimer(parse("add 2 minutes", pastaAndEggs), timers), true);
  assert.equal(needsWhichTimer(parse("cancel the eggs", pastaAndEggs), timers), false);
  assert.equal(needsWhichTimer(parse("cancel all timers", pastaAndEggs), timers), false);
  // A ringing timer is what "stop" means: no question.
  assert.equal(needsWhichTimer(parse("stop", pastaRinging), pastaRinging.timers!), false);
  assert.equal(needsWhichTimer(parse("cancel the timer", { ...afternoon, timers: [timers[0]] }), [timers[0]]), false);
  assert.equal(whichTimerReply(timers), "Which timer? The pasta, the eggs or pasta 2?");
  assert.equal(whichTimerReply([{ label: "Timer", ringing: false }, { label: "Timer", number: 2, ringing: false }]), "Which timer? Your timer or timer 2?");
  // A name two timers share asks which; "the pasta" then means the first.
  assert.equal(needsWhichTimer(parse("cancel the pasta timer", pastaAndEggs), timers), true);
  assert.equal(needsWhichTimer(parse("add 2 minutes to the pasta timer", pastaAndEggs), timers), true);
  assert.equal(needsWhichTimer(parse("cancel pasta 2", pastaAndEggs), timers), false);
  assert.equal(needsWhichTimer(parse("cancel the eggs timer", pastaAndEggs), timers), false);
  assert.deepEqual(answerToWhichTimer({ heard: "cancel the pasta timer", reply: whichTimerReply(timers) }, "the pasta", pastaAndEggs), { type: "timer.cancel", all: false, label: "pasta", number: 1 });
  // With two running and none ringing, a bare "stop" is the music's; with one, it's the timer's.
  assert.equal(parse("stop", pastaAndEggs).type, "music.control");
  assert.equal(parse("stop", { ...afternoon, timers: [timers[1]] }).type, "timer.cancel");
  assert.equal(timerReply({ type: "timer.cancel", label: "timer", number: 2, all: false }), "Cancelling timer 2.");
  assert.equal(timerReply({ type: "timer.cancel", label: "timer", all: false }), "Cancelling the timer.");
  const last = { heard: "cancel the timer", reply: whichTimerReply(timers) };
  assert.deepEqual(answerToWhichTimer(last, "the pasta", pastaAndEggs), { type: "timer.cancel", all: false, label: "pasta", number: 1 });
  assert.deepEqual(answerToWhichTimer(last, "Eggs.", pastaAndEggs), { type: "timer.cancel", all: false, label: "eggs" });
  assert.deepEqual(answerToWhichTimer(last, "pasta two", pastaAndEggs), { type: "timer.cancel", all: false, label: "pasta", number: 2 });
  assert.deepEqual(answerToWhichTimer(last, "all of them", pastaAndEggs), { type: "timer.cancel", label: null, all: true });
  assert.equal(answerToWhichTimer(last, "what's for dinner", pastaAndEggs), null);
  assert.equal(answerToWhichTimer({ heard: "cancel the timer", reply: "Okay." }, "the pasta", pastaAndEggs), null);
  const add = { heard: "add 2 minutes", reply: whichTimerReply(timers) };
  assert.deepEqual(answerToWhichTimer(add, "the eggs one", pastaAndEggs), { type: "timer.add", seconds: 120, label: "eggs" });
});

// --- Reminders ---------------------------------------------------------------
expectAction("Remind me to take out the trash at 7 pm", { type: "reminder.add", title: "Take out the trash", day: 0, time: "19:00" });
expectAction("Remind me at 4 p.m. to start dinner", { type: "reminder.add", title: "Start dinner", time: "16:00", day: 0 });
expectAction("remind me tomorrow at 8 to call grandma", { type: "reminder.add", title: "Call grandma", day: 1, time: "08:00" });
expectAction("Remind me tomorrow morning at 7:30 to bring the library books", { type: "reminder.add", day: 1, time: "07:30", title: "Bring the library books" });
expectAction("remind me at three thirty to pick up Sam", { type: "reminder.add", time: "15:30", title: "Pick up sam" });
expectAction("Set a reminder for 5 pm to feed the dog", { type: "reminder.add", time: "17:00", title: "Feed the dog" });
expectAction("remind me to feed the dog and check the mail at 6", { type: "reminder.add", time: "18:00", title: "Feed the dog and check the mail" });
expectAction("Remind me in 20 minutes to check the laundry", { type: "reminder.add", time: "14:25", day: 0, title: "Check the laundry" });
expectAction("remind me in an hour to move the car", { type: "reminder.add", time: "15:05" });
expectAction("remind me tonight at 8 to lock up", { type: "reminder.add", time: "20:00", day: 0 });
expectAction("Remind Ella to practice piano at 4", { type: "reminder.add", title: "Practice piano", time: "16:00", who: { names: ["ella"], self: false, family: false, kids: false } });
expectAction("remind me at noon to eat lunch", { type: "reminder.add", time: "12:00" }, { localTime: "09:00" });
expectAction("remind me about the dentist at 3:15 pm", { type: "reminder.add", title: "The dentist", time: "15:15" });
// No am/pm: the next time it'll be that o'clock (it's 2:05 PM here).
expectAction("remind me at 9 to take my medicine", { type: "reminder.add", time: "21:00", day: 0 });
expectAction("remind me at 9 to take my medicine", { type: "reminder.add", time: "09:00" }, { localTime: "07:00" });
expectAction("remind me at 11 to stretch", { type: "reminder.add", time: "11:00", day: 0 }, { localTime: "08:00" });
// Late evening: "in 2 hours" rolls over to tomorrow.
expectAction("remind me in 2 hours to turn off the heater", { type: "reminder.add", time: "00:30", day: 1 }, { localTime: "22:30" });
// Past today and no day said: tomorrow (like a kid's preset); with "today" said, it says it's past.
expectAction("remind me at 9 am to water the plants", { type: "reminder.add", day: 1, time: "09:00" });
expectType("remind me today at 9 am to water the plants", "not_understood");
expectType("remind me to buy milk", "not_understood"); // no time
expectType("remind me at 5", "not_understood"); // nothing to remind
// Today or any of the next six days (it's a Wednesday here: weekday 3).
const wed = { localTime: "14:05", weekday: 3 };
expectAction("remind me on Friday at 5 to call the plumber", { type: "reminder.add", day: 2, time: "17:00", title: "Call the plumber" }, wed);
expectAction("Remind me Friday at 3 to pick up the cake", { type: "reminder.add", day: 2, time: "15:00", title: "Pick up the cake" }, wed);
expectAction("remind me next Tuesday at 9 to call the dentist", { type: "reminder.add", day: 6, time: "09:00", title: "Call the dentist" }, wed);
expectAction("remind me this saturday morning at 8 to mow the lawn", { type: "reminder.add", day: 3, time: "08:00", title: "Mow the lawn" }, wed);
expectAction("remind me on monday to take out the recycling at 7 pm", { type: "reminder.add", day: 5, time: "19:00", title: "Take out the recycling" }, wed);
expectType("remind me wednesday at 4 to water the plants", "refused", wed); // said on a Wednesday: a week away, one day past the limit
expectAction("remind me the day after tomorrow at 6 to pack", { type: "reminder.add", day: 2, time: "18:00", title: "Pack" }, wed);
expectAction("remind me in 3 days at 10 am to renew the passport", { type: "reminder.add", day: 3, time: "10:00", title: "Renew the passport" }, wed);
expectType("remind me next week at 5 to renew the passport", "refused", wed);
expectAction("remind me in six days at 5 to renew the passport", { type: "reminder.add", day: 6, time: "17:00" }, wed);
expectType("remind me in 7 days at 5 to renew the passport", "refused", wed);
expectAction("remind Ella on Thursday at 4 to practice piano", { type: "reminder.add", day: 1, title: "Practice piano", who: { names: ["ella"], self: false, family: false, kids: false } }, wed);
expectType("remind me on Friday at 5 to call the plumber", "refused", { localTime: "14:05" }); // no day of the week to go by
expectType("remind me every day at 7 to take vitamins", "refused", wed);
expectType("remind me in 10 days at 7 to call mom", "refused", wed);
expectType("remind me on the 20th at 7 to call mom", "refused", wed);
expectType("remind me friday to call mom", "not_understood", wed); // no time
assert.equal(reminderReply("Call the dentist", 5, "09:00", "2026-12-14"), "Okay, I'll remind everyone on Monday at 9 AM: Call the dentist.");
assert.equal(reminderReply("Pack", 1, "18:00", "2026-12-10"), "Okay, I'll remind everyone tomorrow at 6 PM: Pack.");
assert.equal(reminderReply("Pack", 0, "18:00", "2026-12-09"), "Okay, I'll remind everyone at 6 PM: Pack.");
// AJ's example: a person, a day and "to …".
assert.equal(reminderReply("Take his library book", 1, "07:30", "2026-12-16", ["Holden"], true), "Okay, I'll remind Holden tomorrow at 7:30 AM to take his library book.");
assert.equal(reminderReply("Pack", 0, "18:00", undefined, ["Holden", "Brody", "Daphne"], true), "Okay, I'll remind Holden, Brody and Daphne at 6 PM to pack.");
assert.equal(reminderSavedAskWho("Pack", 1, "18:00", "2026-12-10"), "Okay, tomorrow at 6 PM: Pack. Who's the reminder for?");

// Who a reminder is for, as said.
const nobody = { names: [], self: false, family: false, kids: false };
expectAction("remind Holden to take his library book tomorrow at 7:30", { type: "reminder.add", day: 1, time: "07:30", title: "Take his library book", toDo: true, who: { ...nobody, names: ["holden"] } });
expectAction("remind me and Daphne to pack at 6", { type: "reminder.add", title: "Pack", who: { ...nobody, names: ["daphne"], self: true } });
expectAction("remind Holden and Brody to feed the dog at 6", { type: "reminder.add", title: "Feed the dog", who: { ...nobody, names: ["holden", "brody"] } });
expectAction("remind Holden, Brody and Daphne to brush teeth at 8", { type: "reminder.add", who: { ...nobody, names: ["holden", "brody", "daphne"] } });
expectAction("remind the kids to brush their teeth at 8", { type: "reminder.add", title: "Brush their teeth", who: { ...nobody, kids: true } });
expectAction("remind everyone at 5 to leave for church", { type: "reminder.add", title: "Leave for church", who: { ...nobody, family: true } });
// "Us" is more than the one talking, so a guess at whose voice it was never fills it in.
expectAction("remind us to take out the trash at 7 pm", { type: "reminder.add", who: { ...nobody, self: true, us: true } });
expectAction("Set a reminder for 5 pm to feed the dog", { type: "reminder.add", who: nobody });
expectAction("remind me tomorrow at 8 to call grandma", { type: "reminder.add", who: { ...nobody, self: true } });
// No time: "What time?" (the answer finishes it in the follow-up).
expectAction("remind Holden to take his library book", { type: "not_understood", reply: REMINDER_TIME_REPLY });
assert.equal(voiceNeedsAi({ type: "not_understood", reply: REMINDER_TIME_REPLY }, "remind Holden to take his library book"), false, "asked for free");
assert.equal(voiceNeedsAi({ type: "not_understood", reply: REMINDER_TIME_REPLY }, "remind me 30 minutes before practice to leave"), true, "worked out from the calendar");
assert.deepEqual(parseReminderPeople("me and Daphne"), { ...nobody, names: ["daphne"], self: true });
assert.deepEqual(parseReminderPeople("the kids"), { ...nobody, kids: true });
assert.equal(parseReminderPeople("what's the weather"), null);
assert.equal(parseReminderPeople("tomorrow"), null);
expectType("remind me in 20 minutes to check the oven", "not_understood", {}); // no clock to go by

// School rotation days ("Day 3"): a one-off on the next one this week, which the route finds (rotationDay).
// The hour reads like a day ahead's, since Day 3 is usually not today: 7:30 is morning, 3 is afternoon.
expectAction("Remind me I have Wings on Day 3", { type: "not_understood", reply: REMINDER_TIME_REPLY }, wed);
expectAction("Remind me I have Wings on Day 3 at 7:30", { type: "reminder.add", title: "I have wings", day: 0, time: "07:30", rotationDay: 3, who: { ...nobody, self: true } }, wed);
expectAction("remind me I have wings next day 3 at 7:30", { type: "reminder.add", title: "I have wings", time: "07:30", rotationDay: 3 }, wed);
expectAction("remind me on day three at 7 30 to bring my gym shoes", { type: "reminder.add", title: "Bring my gym shoes", time: "07:30", rotationDay: 3, toDo: true }, wed);
expectAction("remind Holden to bring his recorder on day 5 at 8", { type: "reminder.add", title: "Bring his recorder", time: "08:00", rotationDay: 5, who: { ...nobody, names: ["holden"] } }, wed);
expectAction("remind me at 3 on rotation day 2 to stay for art club", { type: "reminder.add", title: "Stay for art club", time: "15:00", rotationDay: 2 }, wed);
expectAction("remind me to wear sneakers for school day 4 at 7", { type: "reminder.add", title: "Wear sneakers", time: "07:00", rotationDay: 4 }, wed);
expectAction("remind me the next day 6 at 7:45 that I have library", { type: "reminder.add", title: "I have library", time: "07:45", rotationDay: 6 }, wed);
expectAction("remind us we have music on day 1 at 7:15", { type: "reminder.add", title: "We have music", rotationDay: 1, who: { ...nobody, self: true, us: true } }, wed);
// Past today's hour doesn't move it to tomorrow here: the route skips today's Day 3 if its time has gone.
expectAction("remind me on day 3 at 9 am to bring my flute", { type: "reminder.add", day: 0, time: "09:00", rotationDay: 3 }, wed);
// "Every Day 3" is a repeat, a parent's to set in the app; a weekday and a Day both is one too many.
expectAction("remind me every day 3 at 7:30 that I have wings", { type: "refused", reply: ROTATION_REPEAT_REPLY }, wed);
expectAction("remind me each rotation day 3 to bring my recorder at 8", { type: "refused", reply: ROTATION_REPEAT_REPLY }, wed);
expectAction("remind me whenever it's day 3 to bring my recorder at 8", { type: "refused", reply: ROTATION_REPEAT_REPLY }, wed);
expectAction("remind me on day 3s at 7:30 that I have wings", { type: "refused", reply: ROTATION_REPEAT_REPLY }, wed);
expectAction("remind me on friday day 3 at 7:30 that I have wings", { type: "refused", reply: ROTATION_AND_DAY_REPLY }, wed);
expectAction("remind me tomorrow day 3 at 7:30 that I have wings", { type: "refused", reply: ROTATION_AND_DAY_REPLY }, wed);
expectAction("remind me on day 3 in 2 hours to check in", { type: "refused", reply: ROTATION_AND_DAY_REPLY }, wed);
assert.equal(voiceNeedsAi({ type: "refused", reply: ROTATION_REPEAT_REPLY }, "remind me every day 3 at 7:30 that I have wings"), false, "answered for free");
// Not rotation days: a clock time, days of a trip, a count of days, a plain "every day".
expectAction("remind me at 3 to call the school", { type: "reminder.add", time: "15:00", rotationDay: undefined }, wed);
expectAction("remind me on friday at 5 to plan day 2 of the trip", { type: "reminder.add", day: 2, title: "Plan day 2 of the trip", rotationDay: undefined }, wed);
expectType("remind me every day at 7 to take vitamins", "refused", wed);
expectAction("remind me in 3 days at 10 am to renew the passport", { type: "reminder.add", day: 3, rotationDay: undefined }, wed);
expectAction("remind me on day 7 at 8 to bring snacks", { type: "reminder.add", rotationDay: undefined }, wed);
assert.equal(reminderReply("You have Wings", 2, "07:30", "2026-12-18", ["Holden"], false, 3), "Okay, I'll remind Holden on Friday, Day 3, at 7:30 AM: You have Wings.");
assert.equal(reminderReply("Bring your gym shoes", 1, "07:30", "2026-12-17", ["you"], true, 4), "Okay, I'll remind you tomorrow, Day 4, at 7:30 AM to bring your gym shoes.");
assert.equal(reminderReply("Bring your flute", 0, "09:00", "2026-12-16", null, true, 3), "Okay, I'll remind everyone today, Day 3, at 9 AM to bring your flute.");
assert.equal(reminderSavedAskWho("Music", 2, "07:15", "2026-12-18", 1), "Okay, on Friday, Day 1, at 7:15 AM: Music. Who's the reminder for?");
assert.equal(rotationUnknownReply(3), "I don't know when Day 3 is this week.");
assert.equal(rotationNotThisWeekReply(3), "The next Day 3 isn't this week. From the wall screen I can set reminders for the next six days.");

// --- Chores ------------------------------------------------------------------
expectAction("I finished the dishes", { type: "chore.complete", choreName: "dishes", person: null });
expectAction("Mark empty the dishwasher as done", { type: "chore.complete", choreName: "empty the dishwasher" });
expectAction("check off take out the trash", { type: "chore.complete", choreName: "take out the trash" });
expectAction("Ella finished her homework", { type: "chore.complete", choreName: "homework", person: "ella" });
expectAction("Sam did the dishes", { type: "chore.complete", choreName: "dishes", person: "sam" });
expectAction("I'm done with the laundry", { type: "chore.complete", choreName: "laundry" });
expectAction("the dishes are done", { type: "chore.complete", choreName: "dishes" });
expectAction("I've finished feeding the cat", { type: "chore.complete", choreName: "feeding the cat" });
expectType("I did it", "not_understood");
expectAction("I fed the dog", { type: "chore.complete", choreName: "feed the dog", person: null });
expectAction("Grandma fed the dog", { type: "chore.complete", choreName: "feed the dog", person: "grandma" });
expectAction("we took out the trash", { type: "chore.complete", choreName: "take out the trash", person: null });
expectAction("Sam just vacuumed the living room", { type: "chore.complete", choreName: "vacuum the living room", person: "sam" });
// Questions are never check-offs (2026-12-22: "how did John D. Rockefeller die" was taken for a chore).
for (const text of ["How did John D. Rockefeller die?", "how did john d rockefeller die", "who did the dishes", "what did Sam finish today",
  "why did the dinosaurs die", "when did we vacuum", "is the dishwasher done", "did Sam feed the dog", "where did grandma put the keys"]) {
  const action = parse(text);
  assert.notEqual(action.type, "chore.complete", `"${text}" is a question, not a chore (${JSON.stringify(action)})`);
}
{
  const text = "How did John D. Rockefeller die?";
  const action = parse(text);
  assert.ok(voiceNeedsAi(action, text), `a general question goes to the AI (${JSON.stringify(action)})`);
}
expectType("I set a timer", "not_understood");
expectType("finish all the chores", "not_understood");

// --- Reading things out --------------------------------------------------------
expectAction("What's the weather?", { type: "read", topic: "weather" });
expectAction("Is it going to rain today?", { type: "read", topic: "weather" });
expectAction("do I need a jacket", { type: "read", topic: "wear" });
expectAction("What's for dinner?", { type: "read", topic: "meals", mealType: "dinner" });
expectAction("what are we having for lunch", { type: "read", topic: "meals", mealType: "lunch" });
expectAction("What are today's meals", { type: "read", topic: "meals", mealType: null });
expectAction("What chores are left?", { type: "read", topic: "chores" });
expectAction("read me the chores", { type: "read", topic: "chores" });
expectAction("What's on the calendar today?", { type: "read", topic: "calendar" });
expectAction("what's my schedule", { type: "read", topic: "calendar" });
expectAction("Do I have any appointments today", { type: "read", topic: "calendar" });
expectAction("What reminders do I have?", { type: "read", topic: "reminders" });
expectAction("What's happening today?", { type: "read", topic: "today" });
expectAction("Good morning", { type: "read", topic: "today" });
expectAction("Tell me about today", { type: "read", topic: "today" });

// --- Coloring pages: only with "coloring page" (or sheet/picture); the screen asks for it ---
expectAction("Make a coloring page of a dragon playing hockey", { type: "coloring.make", subject: "a dragon playing hockey" });
expectAction("Can you make me a coloring page of a unicorn, please?", { type: "coloring.make", subject: "a unicorn" });
expectAction("I want a colouring page with a rocket ship", { type: "coloring.make", subject: "a rocket ship" });
expectAction("coloring sheet of two puppies", { type: "coloring.make", subject: "2 puppies" });
expectAction("make a dinosaur coloring page", { type: "coloring.make", subject: "dinosaur" });
expectAction("Print a princess castle coloring page please", { type: "coloring.make", subject: "princess castle" });
expectAction("make a coloring page of a cat and a dog", { type: "coloring.make", subject: "a cat and a dog" });
expectType("make a coloring page", "refused");
expectType("make me a coloring page of something", "refused");
expectType(`coloring page of ${"a very ".repeat(10)}big dog`, "refused");
// Without the cue it's never a coloring page.
expectType("draw a dragon", "not_understood");
expectType("make a picture of a dragon", "not_understood");

// --- Grocery asks: never a list change, only an ask a parent approves ---
expectAction("add milk to the grocery list", { type: "grocery.ask", item: "milk", person: null });
expectAction("Put eggs on the shopping list", { type: "grocery.ask", item: "eggs", person: null });
expectAction("Add Takis to the grocery list for Holden", { type: "grocery.ask", item: "takis", person: "holden" });
expectAction("Can you add some string cheese to our grocery list for Daphne, please?", { type: "grocery.ask", item: "string cheese", person: "daphne" });
expectAction("Holden wants Takis on the grocery list", { type: "grocery.ask", item: "takis", person: "holden" });
expectAction("add bread and milk to the shopping list for me", { type: "grocery.ask", item: "bread and milk", person: null });
expectAction("add food for the dog to the grocery list", { type: "grocery.ask", item: "food for the dog", person: null });
expectType("add it to the grocery list", "not_understood");
expectType(`add ${"very ".repeat(15)}spicy chips to the grocery list`, "refused");
expectType("remove milk from the grocery list", "refused");

// Kids say it loosely (2026-12-17). The sentence that was refused: Emily is
// who'd add it, not who's asking, so it's filed as from the wall screen.
const askFromScreen = (item: string) => ({ type: "grocery.ask" as const, item, person: null });
expectAction("Add a reminder for Emily to add skinny popcorn to the list.", askFromScreen("skinny popcorn"));
expectAction("add a reminder for Emily to add skinny popcorn to the list", askFromScreen("skinny popcorn"));
expectAction("Remind Emily to add skinny popcorn to the list.", askFromScreen("skinny popcorn"));
expectAction("Remind Emily to add skinny popcorn.", askFromScreen("skinny popcorn"));
expectAction("Set a reminder for Mom to add skinny popcorn to the grocery list", askFromScreen("skinny popcorn"));
expectAction("set a reminder to add popcorn to the list", askFromScreen("popcorn"));
expectAction("remind me to add popcorn to the list", askFromScreen("popcorn"));
expectAction("remind mom and dad to buy skinny popcorn", askFromScreen("skinny popcorn"));
expectAction("remind dad to get more milk", askFromScreen("milk"));
expectAction("remind Emily we need skinny popcorn", askFromScreen("skinny popcorn"));
expectAction("remind me we're out of milk", askFromScreen("milk"));
expectAction("Add skinny popcorn to the list.", askFromScreen("skinny popcorn"));
expectAction("add some more skinny popcorn to the list please", askFromScreen("skinny popcorn"));
expectAction("put popcorn on our list", askFromScreen("popcorn"));
expectAction("add popcorn to Mom's shopping list", askFromScreen("popcorn"));
expectAction("add milk and eggs to the list", askFromScreen("milk and eggs"));
expectAction("buy skinny popcorn", askFromScreen("skinny popcorn"));
expectAction("buy milk", askFromScreen("milk"));
expectAction("pick up milk at the store", askFromScreen("milk"));
expectAction("get popcorn from the grocery store", askFromScreen("popcorn"));
expectAction("tell Emily to add skinny popcorn to the list", askFromScreen("skinny popcorn"));
expectAction("tell mom we need milk", askFromScreen("milk"));
expectAction("let dad know we're out of cereal", askFromScreen("cereal"));
expectAction("ask dad to buy me some Takis", askFromScreen("takis"));
expectAction("Mom says we need milk", askFromScreen("milk"));
expectAction("we need milk", askFromScreen("milk"));
expectAction("we need more paper towels", askFromScreen("paper towels"));
expectAction("we're out of milk", askFromScreen("milk"));
expectAction("we are almost out of toilet paper", askFromScreen("toilet paper"));
expectAction("we ran out of eggs", askFromScreen("eggs"));
expectAction("there's no more skinny popcorn left", askFromScreen("skinny popcorn"));
expectAction("can we get Takis", askFromScreen("takis"));
expectAction("I want Takis from the store", askFromScreen("takis"));
expectAction("I want skinny popcorn on the list", askFromScreen("skinny popcorn"));
expectAction("next time you go to the store can you get skinny popcorn", askFromScreen("skinny popcorn"));
expectAction("get popcorn next time you go shopping", askFromScreen("popcorn"));
expectAction("we need tacos for dinner", askFromScreen("tacos for dinner"));
// A name in front is who's spoken to (the wake name heard another way, or a parent's).
expectAction("Homey, remind Emily to add skinny popcorn to the list", askFromScreen("skinny popcorn"));
expectAction("Emily, please add skinny popcorn to the list", askFromScreen("skinny popcorn"));
expectAction("mom we need milk", askFromScreen("milk"));
// Who's asking: only who wants it.
expectAction("Daphne says to put popcorn on the shopping list", { type: "grocery.ask", item: "popcorn", person: "daphne" });
expectAction("Holden said we need Takis", { type: "grocery.ask", item: "takis", person: "holden" });
expectAction("Holden wants Takis from the store", { type: "grocery.ask", item: "takis", person: "holden" });
expectAction("Daphne wants skinny popcorn on Mom's list", { type: "grocery.ask", item: "skinny popcorn", person: "daphne" });
expectAction("we need Takis from the store for Holden", { type: "grocery.ask", item: "takis", person: "holden" });
// Without a list or store named, "for …" is part of the item: never "Who's asking?" over "cupcakes".
expectAction("we need sprinkles for cupcakes", askFromScreen("sprinkles for cupcakes"));
expectAction("buy Takis for Holden", askFromScreen("takis for holden"));
expectAction("add treats to the list for the dog", askFromScreen("treats for the dog"));
expectAction("add milk to the list for everyone", askFromScreen("milk"));
// "Who's asking?" answered after a name nobody has: the new name replaces it.
expectAction("add Takis to the grocery list for Holdin for Holden", { type: "grocery.ask", item: "takis", person: "holden" });

// Reminders stay reminders: a time said, or not grocery-shaped.
expectAction("remind Emily to add skinny popcorn to the list at 5", { type: "reminder.add", title: "Add skinny popcorn to the list", time: "17:00" });
expectAction("remind mom to call grandma at 5", { type: "reminder.add", title: "Call grandma", time: "17:00" });
expectAction("remind mom to buy milk in 20 minutes", { type: "reminder.add", title: "Buy milk" });
for (const text of [
  "remind mom to call grandma",
  "remind me to put the list away",
  "remind me to buy a birthday present for Emily",
  "remind me to buy milk",
  "remind dad to pick up Holden",
  "remind Holden to get his library book",
  "remind mom to get milk",
]) {
  check(`"${text}" stays a reminder (What time?)`, () => assert.deepEqual(parse(text), { type: "not_understood", reply: REMINDER_TIME_REPLY }));
}

// With the family's names (the route always sends them): "get"/"pick up" is
// shopping unless it fetches someone or something; a time keeps it a reminder.
const withFamily: VoiceContext = { ...afternoon, familyNames: ["AJ Pettersen", "Emily", "Holden", "Daphne", "Biscuit"] };
expectAction("remind Mom to get milk", askFromScreen("milk"), withFamily);
expectAction("tell Dad to pick up eggs", askFromScreen("eggs"), withFamily);
expectAction("remind dad to grab some bananas", askFromScreen("bananas"), withFamily);
expectAction("ask Emily to pick up skinny popcorn", askFromScreen("skinny popcorn"), withFamily);
expectAction("remind dad to pick up Daphne at 3", { type: "reminder.add", title: "Pick up daphne", time: "15:00" }, withFamily);
expectAction("remind mom to get milk at 5", { type: "reminder.add", title: "Get milk", time: "17:00" }, withFamily);
for (const text of [
  "remind mom to get Holden from practice",
  "remind dad to pick up Daphne",
  "remind dad to pick up Biscuit",
  "remind mom to pick up the kids",
  "remind mom to get my brother",
  "remind dad to get Holden's friend",
  "remind Holden to get his library book",
  "remind mom to pick up the mail",
  "remind mom to get her from school",
  // For yourself, a bare "buy"/"get" stays a reminder: it may be a parent's own errand.
  "remind me to buy milk",
  "remind me to get milk",
]) {
  check(`"${text}" stays a reminder with the family known`, () => assert.deepEqual(parse(text, withFamily), { type: "not_understood", reply: REMINDER_TIME_REPLY }));
}
for (const text of ["tell mom to get him", "ask dad to pick up Holden from hockey"]) {
  check(`"${text}" isn't a grocery ask`, () => assert.notEqual(parse(text, withFamily).type, "grocery.ask"));
}
// "for <family member>" is who's asking, whatever the shape; anything else stays in the item.
expectAction("buy Takis for Holden", { type: "grocery.ask", item: "takis", person: "holden" }, withFamily);
expectAction("buy takis for holden please", { type: "grocery.ask", item: "takis", person: "holden" }, withFamily);
expectAction("we need milk for Holden", { type: "grocery.ask", item: "milk", person: "holden" }, withFamily);
expectAction("tell mom to get Takis for Holden", { type: "grocery.ask", item: "takis", person: "holden" }, withFamily);
expectAction("we need sprinkles for cupcakes", askFromScreen("sprinkles for cupcakes"), withFamily);
expectAction("add treats to the list for the dog", askFromScreen("treats for the dog"), withFamily);
// A pet is never who's asking: "for Biscuit" stays in the item, filed as from the wall screen.
const withPets: VoiceContext = { ...withFamily, petNames: ["Biscuit"] };
expectAction("buy food for Biscuit", askFromScreen("food for biscuit"), withPets);
expectAction("add treats to the list for Biscuit", askFromScreen("treats for biscuit"), withPets);
expectAction("we need dog food for biscuit", askFromScreen("dog food for biscuit"), withPets);
expectAction("Biscuit wants treats on the grocery list", askFromScreen("treats for biscuit"), withPets);
expectAction("buy Takis for Holden", { type: "grocery.ask", item: "takis", person: "holden" }, withPets);
check("a pet is still someone to pick up", () => assert.deepEqual(parse("remind dad to pick up Biscuit", withPets), { type: "not_understood", reply: REMINDER_TIME_REPLY }));

// Not groceries, whatever the shape.
expectAction("add 2 minutes to the pasta timer", { type: "timer.add", seconds: 120, label: "pasta" });
expectAction("add the kitchen", { type: "rooms.add", rooms: ["Kitchen"] }, { ...afternoon, roomNames: ["Kitchen", "Patio"] });
for (const text of [
  "we need to leave",
  "we're out of time",
  "can we get going",
  "we need a ride",
  "can we get a dog",
  "can we get pizza tonight",
  "tell mom I want a hug",
  "mom can I have a snack",
  "don't add popcorn to the list",
  "add this song to the list",
  "add homework to my to do list",
  "add milk",
]) {
  check(`"${text}" isn't a grocery ask`, () => assert.notEqual(parse(text).type, "grocery.ask"));
}
// In a follow-up (no name said), a plain "we need milk" may be kitchen talk: the AI decides.
const inFollowUp: VoiceContext = { ...afternoon, followUp: true };
for (const text of ["we need milk", "we're out of milk", "can we get Takis", "there's no more popcorn"]) {
  check(`"${text}" in a follow-up goes to the AI`, () => {
    const action = parse(text, inFollowUp);
    assert.notEqual(action.type, "grocery.ask");
    assert.equal(voiceNeedsAi(action, text), true);
  });
}
expectAction("add milk to the list", askFromScreen("milk"), inFollowUp);
expectAction("tell mom we need milk", askFromScreen("milk"), inFollowUp);
// Grocery words nothing matched go to the AI (it reads the list or passes the ask on).
for (const text of ["what's on the grocery list", "is popcorn on the list", "add popcorn", "homey remind Emily to add skinny popcorn to the list at 5"]) {
  check(`"${text}" goes to the AI`, () => assert.equal(voiceNeedsAi(parse(text), text), true, JSON.stringify(parse(text))));
}
check("other refusals still don't need the AI", () => {
  for (const text of ["delete the chores", "add a chore for Sam to clean his room", "unlock the front door"]) assert.equal(voiceNeedsAi(parse(text), text), false, text);
});
// Locks, doors, codes, passwords, settings and pairing stay refused by the pattern alone, even shaped like "add …"/"get …".
for (const text of [
  "get the wifi password",
  "get the garage door code",
  "add a new password",
  "add a code for the garage",
  "put the door code on the screen",
  "get me into settings",
  "add a new speaker and pair it",
  "grab the garage door opener",
]) {
  check(`"${text}" stays refused without the AI`, () => {
    const action = parse(text, withPets);
    assert.equal(action.type, "refused", JSON.stringify(action));
    assert.equal(voiceNeedsAi(action, text), false);
  });
}
// Grocery shapes are matched before refusals, so these are still only asks a parent approves (no AI either),
// and "a pair of" isn't pairing.
expectAction("add code red mountain dew to the list", askFromScreen("code red mountain dew"));
expectAction("buy a new lock for the front door", askFromScreen("new lock for the front door"));
check("\"add a pair of socks\" can still go to the AI", () => assert.equal(voiceNeedsAi(parse("add a pair of socks"), "add a pair of socks"), true));

check("a grocery ask with no name is filed as from the wall screen", () => {
  assert.equal(groceryAskReply("Milk", null), "Okay, I asked a parent to add Milk.");
  assert.equal(groceryAskReply("Takis", "Holden"), "Okay, I asked a parent to add Takis for Holden.");
});

check("a grocery ask is filed only under one of the household's own people", () => {
  const family = [{ id: 7, name: "AJ Pettersen" }, { id: 3, name: "AJ" }, { id: 4, name: "Holden" }, { id: 5, name: "Mary Jo" }];
  assert.equal(pickAsker(family, "holden")?.id, 4);
  assert.equal(pickAsker(family, "Holden")?.id, 4);
  assert.equal(pickAsker(family, "aj")?.id, 3);
  assert.equal(pickAsker(family, "mary")?.id, 5);
  assert.equal(pickAsker(family, "mary jo")?.id, 5);
  assert.equal(pickAsker(family, "hold"), null);
  assert.equal(pickAsker(family, "tomorrow"), null);
  assert.equal(pickAsker(family, ""), null);
  assert.equal(pickAsker(family, null), null);
  assert.equal(pickAsker([], "holden"), null);
  // Never a pet, even in a list that has one.
  assert.equal(pickAsker([{ id: 9, name: "Biscuit", role: "pet" }, { id: 4, name: "Holden", role: "child" }], "biscuit"), null);
  assert.equal(pickAsker([{ id: 9, name: "Biscuit", role: "pet" }, { id: 4, name: "Holden", role: "child" }], "holden")?.id, 4);
});

// --- Refused: what the signed-in app can do, but the wall screen can't ------------
for (const text of [
  "clear the grocery list",
  "what's on the shopping list",
  "delete the chores",
  "Delete all the chores",
  "remove the dishes chore",
  "cancel my dentist appointment",
  "delete my reminder",
  "change dinner to tacos",
  "add pizza to the meal plan",
  "plan meals for next week",
  "save this recipe",
  "add a chore for Sam to clean his room",
  "create a new event tomorrow at 3",
  "pay Ella her allowance",
  "give Sam 5 dollars",
  "approve Sam's chore",
  "unlock the front door",
  "change the settings",
  "mark the furnace filter maintenance done",
  "send a message to mom",
  "order more paper towels",
  "set a timer for 5 minutes and delete the chores",
  "check off the dishes and then add milk to the grocery list",
]) {
  expectType(text, "refused");
}

for (const text of ["", "   ", "blah blah", "sing me a song", "what's the meaning of life", "turn on the lights"]) {
  check(`"${text}" is not acted on`, () => {
    const action = parse(text);
    assert.ok(action.type === "not_understood" || action.type === "refused", JSON.stringify(action));
  });
}
check("non-string input", () => assert.equal(parseVoiceCommand(undefined as unknown as string).type, "not_understood"));
check("very long input is cut, not crashed on", () => assert.ok(parse("set a timer for 5 minutes ".repeat(100))));


// --- Music ---------------------------------------------------------------------------
expectAction("pause", { type: "music.control", command: "pause", speaker: null });
expectAction("Pause the music", { type: "music.control", command: "pause" });
expectAction("stop the music", { type: "music.control", command: "pause" });
expectAction("turn off the music", { type: "music.control", command: "pause" });
expectAction("pause the music in the kitchen", { type: "music.control", command: "pause", speaker: "kitchen" });
expectAction("play", { type: "music.control", command: "play", speaker: null });
expectAction("resume", { type: "music.control", command: "play" });
expectAction("play some music", { type: "music.control", command: "play" });
expectAction("turn on the music", { type: "music.control", command: "play", speaker: null });
expectAction("play music in the living room", { type: "music.control", command: "play", speaker: "living" });
expectAction("play music on the kitchen speaker", { type: "music.control", command: "play", speaker: "kitchen" });
expectAction("skip", { type: "music.control", command: "next" });
expectAction("Next song", { type: "music.control", command: "next" });
expectAction("skip this song", { type: "music.control", command: "next" });
expectAction("change the song", { type: "music.control", command: "next" });
expectAction("go back", { type: "music.control", command: "previous" });
expectAction("play the previous song", { type: "music.control", command: "previous" });
expectAction("turn it up", { type: "music.volume", change: "up", percent: 10, speaker: null });
expectAction("louder", { type: "music.volume", change: "up" });
expectAction("turn it up a lot", { type: "music.volume", change: "up", percent: 20 });
expectAction("turn the music down", { type: "music.volume", change: "down", percent: 10 });
expectAction("quieter please", { type: "music.volume", change: "down" });
expectAction("turn it down in the kitchen", { type: "music.volume", change: "down", speaker: "kitchen" });
expectAction("set the volume to 5", { type: "music.volume", change: "set", percent: 50, speaker: null });
expectAction("volume 30 percent", { type: "music.volume", change: "set", percent: 30 });
expectAction("volume seventy", { type: "music.volume", change: "set", percent: 70 });
expectAction("mute", { type: "music.volume", change: "set", percent: 0 });
expectType("set the volume to 500", "not_understood");
expectAction("play the dinner playlist", { type: "music.playlist", name: "dinner", speaker: null });
expectAction("Play my road trip playlist in the kitchen", { type: "music.playlist", name: "road trip", speaker: "kitchen" });
expectAction("put on chill vibes", { type: "music.playlist", name: "chill vibes" });
expectAction("play the playlist called focus on spotify", { type: "music.playlist", name: "focus" });
expectAction("listen to jazz", { type: "music.playlist", name: "jazz", speaker: null });
// Anything on Spotify by name: what kind was asked for, when it was said.
expectAction("play Taylor Swift", { type: "music.playlist", name: "taylor swift", speaker: null, prefer: null });
expectAction("play the Moana soundtrack", { type: "music.playlist", name: "moana soundtrack", prefer: "album" });
expectAction("play Shake It Off in the kitchen", { type: "music.playlist", name: "shake it off", speaker: "kitchen", prefer: null });
expectAction("play some songs by Queen", { type: "music.playlist", name: "queen", prefer: "artist" });
expectAction("play music by the beatles", { type: "music.playlist", name: "beatles", prefer: "artist" });
expectAction("play the album 1989", { type: "music.playlist", name: "1989", prefer: "album" });
expectAction("play the song let it go", { type: "music.playlist", name: "let it go", prefer: "track" });
expectAction("play the dinner playlist", { type: "music.playlist", name: "dinner", prefer: "playlist" });
expectAction("play a song", { type: "music.control", command: "play" });
expectAction("what's playing", { type: "music.status" });
expectAction("what song is this", { type: "music.status" });
// Bare "stop" is still a timer stop; the screen pauses music if no timer is running.
expectAction("stop", { type: "timer.cancel" });
expectAction("set a timer for 5 minutes", { type: "timer.start", seconds: 300 });
// Never anything that changes the Spotify account.
for (const text of [
  "like this song", "save this song", "add this song to my playlist", "create a new playlist",
  "delete the dinner playlist", "follow this artist", "change my spotify password", "play jazz and delete the chores",
]) {
  expectType(text, "refused");
}

check("plans music commands", () => {
  const kitchen = { id: "k1", name: "Kitchen Speaker", isActive: true, volumePercent: 40, supportsVolume: true };
  const den = { id: "d1", name: "Den TV", isActive: false, volumePercent: 20, supportsVolume: false };
  const state = {
    nowPlaying: { isPlaying: true, title: "Here Comes the Sun", subtitle: "The Beatles", speaker: kitchen },
    speakers: [kitchen, den],
    playlists: [{ id: "p1", name: "Dinner Jazz" }, { id: "p2", name: "Road Trip 2026" }, { id: "p3", name: "Kids Dance Party" }],
  };
  const nothing = { nowPlaying: null, speakers: [{ ...kitchen, isActive: false }, den], playlists: state.playlists };
  const plan = (text: string, s = state) => {
    const action = parseVoiceCommand(text, afternoon);
    assert.ok(action.type.startsWith("music."), `${text}: ${JSON.stringify(action)}`);
    return planMusic(action as Parameters<typeof planMusic>[0], s);
  };
  assert.deepEqual(plan("pause"), { kind: "command", command: { kind: "pause" }, reply: "Paused." });
  assert.deepEqual(plan("turn it up"), { kind: "command", command: { kind: "volume", percent: 50 }, reply: "Volume 5." });
  assert.deepEqual(plan("turn it down a lot"), { kind: "command", command: { kind: "volume", percent: 20 }, reply: "Volume 2." });
  assert.deepEqual(plan("set the volume to 10"), { kind: "command", command: { kind: "volume", percent: 100 }, reply: "Volume 10." });
  assert.deepEqual(plan("play the jazz playlist"), { kind: "command", command: { kind: "play", playlistId: "p1", deviceId: null }, reply: "Playing Dinner Jazz." });
  assert.deepEqual(plan("play road trip in the den"), { kind: "command", command: { kind: "play", playlistId: "p2", deviceId: "d1" }, reply: "Playing Road Trip 2026 on Den TV." });
  assert.deepEqual(plan("play music in the den"), { kind: "command", command: { kind: "play", playlistId: null, deviceId: "d1" }, reply: "Playing on Den TV." });
  // Not one of the household's playlists: search Spotify instead.
  assert.deepEqual(plan("play heavy metal"), { kind: "search", query: "heavy metal", prefer: null, deviceId: null, where: "" });
  assert.deepEqual(plan("play taylor swift"), { kind: "search", query: "taylor swift", prefer: null, deviceId: null, where: "" });
  assert.deepEqual(plan("play shake it off in the den"), { kind: "search", query: "shake it off", prefer: null, deviceId: "d1", where: " on Den TV" });
  assert.deepEqual(plan("play the moana soundtrack"), { kind: "search", query: "moana soundtrack", prefer: "album", deviceId: null, where: "" });
  // The household's own playlists win when the name matches…
  assert.deepEqual(plan("play kids dance party"), { kind: "command", command: { kind: "play", playlistId: "p3", deviceId: null }, reply: "Playing Kids Dance Party." });
  assert.deepEqual(plan("play the road trip mix"), { kind: "command", command: { kind: "play", playlistId: "p2", deviceId: null }, reply: "Playing Road Trip 2026." });
  // …unless an album, artist or song was asked for.
  assert.equal(plan("play the album dinner jazz").kind, "search");
  assert.equal(plan("play songs by dinner jazz").kind, "search");
  assert.match((plan("play taylor swift", nothing) as { reply: string }).reply, /^Which speaker\? Say something like "play taylor swift in the kitchen"/);
  assert.match((plan("play music in the garage") as { reply: string }).reply, /I can.t see the garage right now\. If it.s an Echo/);
  assert.deepEqual(plan("pause the music in the den"), { kind: "reply", reply: "Music isn't playing on Den TV right now." });
  assert.deepEqual(plan("skip", nothing), { kind: "reply", reply: "Nothing is playing right now." });
  assert.match((plan("play", nothing) as { reply: string }).reply, /^Which speaker\?/);
  assert.match((plan("play dinner jazz", nothing) as { reply: string }).reply, /^Which speaker\?/);
  assert.deepEqual(plan("what's playing"), { kind: "reply", reply: "This is Here Comes the Sun by The Beatles on Kitchen Speaker." });
  assert.deepEqual(plan("what's playing", nothing), { kind: "reply", reply: "Nothing is playing right now." });
  const loud = { ...state, nowPlaying: { ...state.nowPlaying, speaker: { ...kitchen, volumePercent: 100 } } };
  assert.deepEqual(plan("louder", loud), { kind: "reply", reply: "It's already as loud as it goes." });
  const onTv = { ...state, nowPlaying: { ...state.nowPlaying, speaker: den } };
  assert.deepEqual(plan("turn it up", onTv), { kind: "reply", reply: "Den TV doesn't let me change its volume." });
});

check("says what it started from a search", () => {
  assert.equal(searchPlayReply({ type: "track", name: "Shake It Off", subtitle: "Taylor Swift, Someone" }, false, ""), "Playing Shake It Off by Taylor Swift.");
  assert.equal(searchPlayReply({ type: "artist", name: "Taylor Swift", subtitle: "Artist" }, false, " on Kitchen"), "Playing songs by Taylor Swift on Kitchen.");
  assert.equal(searchPlayReply({ type: "artist", name: "Taylor Swift", subtitle: "Artist" }, true, ""), "Playing Taylor Swift.");
  assert.equal(searchPlayReply({ type: "album", name: "Moana", subtitle: "" }, false, ""), "Playing the album Moana.");
  assert.equal(searchPlayReply({ type: "playlist", name: "Kids Party", subtitle: "" }, false, ""), "Playing the playlist Kids Party.");
});

check("searches by name don't need the AI", () => {
  for (const text of ["play taylor swift", "play songs by queen", "play the moana soundtrack", "play shake it off in the kitchen"]) {
    assert.equal(voiceNeedsAi(parseVoiceCommand(text, afternoon), text), false, text);
  }
  assert.equal(voiceNeedsAi(parseVoiceCommand("play something relaxing", afternoon), "play something relaxing"), true, "a mood still goes to the AI");
});

// --- Matching a spoken chore to a real one -----------------------------------------
const chores = [
  { id: 1, title: "Empty the dishwasher", assigneeName: "Ella Smith" },
  { id: 2, title: "Do the dishes", assigneeName: "Sam Smith" },
  { id: 3, title: "Do the dishes", assigneeName: "Ella Smith" },
  { id: 4, title: "Take out the trash", assigneeName: null },
  { id: 5, title: "Feed the cat", assigneeName: "Sam Smith" },
  { id: 6, title: "Homework", assigneeName: "Ella Smith" },
];
check("matches chores", () => {
  const pick = (spoken: string, person: string | null = null) => {
    const found = matchChore(spoken, person, chores);
    return found.kind === "match" ? found.chore.id : found.kind;
  };
  assert.equal(pick("empty the dishwasher"), 1);
  assert.equal(pick("emptying the dishwasher"), 1);
  assert.equal(pick("take out the trash"), 4);
  assert.equal(pick("taking out the trash"), 4);
  assert.equal(pick("trash"), 4);
  assert.equal(pick("feeding the cat"), 5);
  assert.equal(pick("homework", "ella"), 6);
  assert.equal(pick("feed the cat"), 5);
  assert.equal(pick("dishes"), "ambiguous");
  assert.equal(pick("dishes", "sam"), 2);
  assert.equal(pick("dishes", "ella"), 3);
  assert.equal(pick("mow the lawn"), "none");
  assert.equal(pick(""), "none");
});

// --- Spoken replies ------------------------------------------------------------------
check("replies", () => {
  assert.equal(timerReply({ type: "timer.start", seconds: 600, label: "pasta" }), "Pasta timer set for 10 minutes.");
  assert.equal(timerReply({ type: "timer.start", seconds: 90, label: null }), "Timer set for 1 minute and 30 seconds.");
  assert.equal(timerReply({ type: "timer.cancel", label: null, all: true }), "Cancelling all timers.");
  assert.equal(choresReply([]), "There are no chores left for today. Nice work!");
  assert.equal(
    choresReply([{ title: "Feed the cat", assigneeName: "Sam Smith", awaitingApproval: false }, { title: "Sweep", assigneeName: null, awaitingApproval: false }]),
    "There are 2 chores left: Sam: Feed the cat and Sweep.",
  );
  // Chores due later this week are read after today's (2026-12-17), and never in "how's today".
  const later = { title: "Vacuum", assigneeName: "Daphne", awaitingApproval: false, dueLater: "Friday" };
  assert.equal(
    choresReply([{ title: "Feed the cat", assigneeName: "Sam Smith", awaitingApproval: false }, later]),
    "There's 1 chore left: Sam: Feed the cat. Coming up: Daphne: Vacuum, due Friday.",
  );
  assert.equal(choresReply([later]), "There are no chores left for today. Nice work! Coming up: Daphne: Vacuum, due Friday.");
  assert.equal(choresReply([later], false), "There are no chores left for today. Nice work!");
  assert.equal(mealsReply([{ mealType: "dinner", meal: "Tacos" }], "dinner"), "Dinner today is Tacos.");
  assert.equal(mealsReply([], "lunch"), "There's nothing on the meal plan for lunch today.");
  assert.equal(
    mealsReply([{ mealType: "dinner", meal: "Tacos" }, { mealType: "breakfast", meal: "Oatmeal" }], null),
    "Today's meals: breakfast, Oatmeal and dinner, Tacos.",
  );
  assert.equal(calendarReply([]), "There's nothing on the calendar today.");
  assert.equal(
    calendarReply([{ title: "Swim", allDay: false, time: "4:30 PM" }, { title: "Grandma visiting", allDay: true, time: null }]),
    "There are 2 things on the calendar today: Swim at 4:30 PM and Grandma visiting, all day.",
  );
  const reminders = [
    { title: "Brush teeth", time: "19:30", personName: "Ella Smith", doneToday: false },
    { title: "Vitamins", time: "08:00", personName: null, doneToday: false },
    { title: "Trash", time: "18:00", personName: null, doneToday: true },
  ];
  assert.equal(remindersReply(reminders, "14:00"), "There's 1 reminder left today: Ella, Brush teeth at 7:30 PM.");
  assert.equal(remindersReply(reminders, "20:00"), "There are no more reminders today.");
  assert.equal(weatherReply(null), "The weather isn't set up on this screen yet.");
  assert.equal(
    weatherReply({ temperatureF: 33.6, code: 3, highF: 40, lowF: 28, rainChancePct: 40 }),
    "It's 34 degrees and cloudy, with a high of 40 and a low of 28. There's a 40 percent chance of rain.",
  );
  const today = todayReply({ weather: null, events: null, chores: [], meals: [{ mealType: "dinner", meal: "Soup" }], reminders: [], nowTime: "09:00" });
  assert.equal(today, "Dinner today is Soup. There are no chores left for today. Nice work!");
});

// --- Rate limits -----------------------------------------------------------------------
check("rate limits", () => {
  const perHousehold = new SlidingWindowLimiter(2, 60_000);
  const overall = new SlidingWindowLimiter(3, 60_000);
  const rules = [{ limiter: perHousehold, perHousehold: true }, { limiter: overall, perHousehold: false }];
  const t = 1_000_000;
  assert.equal(takeVoiceSlot(rules, 1, t), true);
  assert.equal(takeVoiceSlot(rules, 1, t + 1), true);
  assert.equal(takeVoiceSlot(rules, 1, t + 2), false, "household 1 is full");
  assert.equal(takeVoiceSlot(rules, 2, t + 3), true, "household 2 has its own bucket");
  assert.equal(takeVoiceSlot(rules, 3, t + 4), false, "the overall bucket is full");
  assert.equal(takeVoiceSlot(rules, 1, t + 60_001), true, "the window slides");
});


// --- Audio clip checks (they bound what the paid transcription can cost) -----------
function wav(seconds: number, { sampleRate = 16000, channels = 1, bits = 16, byteRate, blockAlign, format = 1 }: {
  sampleRate?: number; channels?: number; bits?: number; byteRate?: number; blockAlign?: number; format?: number;
} = {}): Buffer {
  const align = blockAlign ?? channels * bits / 8;
  const rate = byteRate ?? sampleRate * channels * bits / 8;
  const dataBytes = Math.round(seconds * sampleRate * channels * bits / 8);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(format, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(align, 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, Buffer.alloc(dataBytes)]);
}
function webm(bytes: number): Buffer {
  const buffer = Buffer.alloc(bytes);
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]).copy(buffer);
  return buffer;
}
function withPrefix(prefix: string, offset: number, bytes = 4000): Buffer {
  const buffer = Buffer.alloc(bytes);
  buffer.write(prefix, offset, "latin1");
  return buffer;
}

check("sniffs audio formats from the bytes", () => {
  assert.equal(sniffAudioFormat(webm(2000)), "webm");
  assert.equal(sniffAudioFormat(withPrefix("OggS", 0)), "ogg");
  assert.equal(sniffAudioFormat(withPrefix("ftyp", 4)), "mp4");
  assert.equal(sniffAudioFormat(withPrefix("ID3", 0)), "mp3");
  assert.equal(sniffAudioFormat(wav(1)), "wav");
  assert.equal(sniffAudioFormat(withPrefix("<html>", 0)), null);
  assert.equal(sniffAudioFormat(Buffer.alloc(4)), null);
});

check("WAV header must be honest", () => {
  const info = readWavHeader(wav(5));
  assert.ok(info);
  assert.equal(info.sampleRate, 16000);
  assert.ok(Math.abs(info.seconds - 5) < 0.01);
  // A made-up byte rate that would make a long clip look short.
  assert.equal(readWavHeader(wav(5, { byteRate: 16000 * 2 * 1000 })), null);
  assert.equal(readWavHeader(wav(5, { byteRate: 1 })), null);
  assert.equal(readWavHeader(wav(5, { blockAlign: 7 })), null);
  // Odd values are refused outright.
  assert.equal(readWavHeader(wav(1, { sampleRate: 4000 })), null);
  assert.equal(readWavHeader(wav(1, { sampleRate: 96000 })), null);
  assert.equal(readWavHeader(wav(1, { channels: 6 })), null);
  assert.equal(readWavHeader(wav(1, { bits: 12 })), null);
  assert.equal(readWavHeader(wav(1, { format: 2 })), null);
  assert.equal(readWavHeader(wav(1, { format: 0xfffe })), null, "extensible can hide compressed audio");
  assert.ok(readWavHeader(wav(1, { sampleRate: 48000, channels: 2, bits: 16 })));
  assert.ok(readWavHeader(wav(1, { sampleRate: 8000, bits: 8 })));
  // Other chunks before "fmt " (macOS's say writes a JUNK chunk first).
  const plain = wav(2);
  const junk = Buffer.alloc(36);
  junk.write("JUNK", 0, "latin1");
  junk.writeUInt32LE(28, 4);
  const withJunk = Buffer.concat([plain.subarray(0, 12), junk, plain.subarray(12)]);
  assert.ok(Math.abs((readWavHeader(withJunk)?.seconds ?? 0) - 2) < 0.01);
  // No data chunk, or a fmt chunk that's cut short: refused.
  assert.equal(readWavHeader(plain.subarray(0, 36)), null);
  const noData = Buffer.from(plain);
  noData.write("JUNK", 36, "latin1");
  assert.equal(readWavHeader(noData), null);
});

check("clip size and length limits", () => {
  assert.deepEqual(checkVoiceClip(webm(40_000)), { ok: true, format: "webm" });
  assert.deepEqual(checkVoiceClip(webm(COMPRESSED_MAX_BYTES)), { ok: true, format: "webm" });
  assert.equal((checkVoiceClip(webm(COMPRESSED_MAX_BYTES + 1)) as { status: number }).status, 413);
  assert.equal((checkVoiceClip(withPrefix("OggS", 0, COMPRESSED_MAX_BYTES + 1)) as { status: number }).status, 413);
  assert.equal((checkVoiceClip(withPrefix("ID3", 0, COMPRESSED_MAX_BYTES + 1)) as { status: number }).status, 413);
  assert.equal((checkVoiceClip(webm(AUDIO_UPLOAD_MAX_BYTES + 1)) as { status: number }).status, 413);
  assert.equal((checkVoiceClip(webm(500)) as { status: number }).status, 400);
  assert.equal((checkVoiceClip(withPrefix("<html>", 0)) as { status: number }).status, 415);
  // WAV is judged by its (checked) length: 12 s of 16 kHz mono is bigger than the
  // compressed cap but fine; 13 s isn't; neither is a header that lies.
  assert.deepEqual(checkVoiceClip(wav(10)), { ok: true, format: "wav" });
  assert.deepEqual(checkVoiceClip(wav(WAV_MAX_SECONDS)), { ok: true, format: "wav" });
  assert.equal((checkVoiceClip(wav(WAV_MAX_SECONDS + 1)) as { status: number }).status, 413);
  assert.equal((checkVoiceClip(wav(3, { sampleRate: 48000, channels: 2 })) as { status: number }).status, 413, "too big to read");
  assert.equal((checkVoiceClip(wav(15, { byteRate: 16000 * 2 * 100 })) as { status: number }).status, 415);
});

// --- Chore points (read-only) -------------------------------------------------
expectAction("how many points does Emma have", { type: "read", topic: "points", person: "emma" });
expectAction("how many points do I have", { type: "read", topic: "points", person: null });
expectAction("what are my points", { type: "read", topic: "points", person: null });
expectAction("what's Liam's points", { type: "read", topic: "points", person: "liam" });
expectAction("how many points has Noah got", { type: "read", topic: "points", person: "noah" });
expectAction("how many points does everyone have", { type: "read", topic: "points", person: null });
// Fantasy still wins when it's about a team or a game.
expectAction("how many points does my team have", { type: "read", topic: "fantasy" });
check("a scoring question isn't chore points", () => {
  const action = parse("how many points did Liam score");
  assert.ok(!(action.type === "read" && action.topic === "points"), JSON.stringify(action));
});
// Never a change, and rewards are asked for by tapping.
expectAction("give Emma 50 points", { type: "refused", reply: POINTS_CHANGE_REPLY });
expectAction("spend my points", { type: "refused", reply: POINTS_CHANGE_REPLY });
expectAction("I want a reward", { type: "refused", reply: REWARD_BY_TAP_REPLY });
expectAction("can I get the pick dinner reward", { type: "refused", reply: REWARD_BY_TAP_REPLY });
// Money talk is still money talk.
expectType("how much allowance do I have", "refused");
check("points questions never go to the AI", () => {
  for (const text of ["how many points does Emma have", "how many points do I have"]) {
    assert.equal(voiceNeedsAi(parse(text), text), false, text);
  }
});
check("stars are chore points too", () => {
  for (const text of ["how many stars does Emma have", "how many stars do I have", "what are emma's stars"]) {
    const action = parse(text);
    assert.equal(action?.type, "read", text);
    assert.equal((action as { topic?: string }).topic, "points", text);
  }
  assert.equal((parse("how many stars does emma have") as { person?: string | null }).person, "emma");
  assert.deepEqual(parse("give Emma 5 stars"), { type: "refused", reply: POINTS_CHANGE_REPLY });
  for (const text of ["how many stars are in the sky", "play star wars music", "did the dallas stars win"]) {
    const action = parse(text);
    assert.ok(!(action?.type === "read" && (action as { topic?: string }).topic === "points"), text);
  }
});
check("points replies", () => {
  const kids = [{ name: "Emma Smith", balance: 120 }, { name: "Liam", balance: 1 }, { name: "Noah", balance: 0 }];
  assert.equal(pointsReply(kids, "emma"), "Emma has 120 stars.");
  assert.equal(pointsReply(kids, "li"), "Liam has 1 star.");
  assert.equal(pointsReply(kids, "zoe"), "I don't know anyone called zoe with stars.");
  assert.equal(pointsReply(kids, null), "Emma has 120 stars, Liam has 1 star and Noah has 0 stars.");
  assert.equal(pointsReply([kids[1]], null), "Liam has 1 star.");
  assert.equal(pointsReply([], null), "No one has any stars yet. Checking off chores earns them.");
});

if (failures > 0) {
  console.error(`\n${failures} voice command check(s) failed.`);
  process.exit(1);
}
console.log("voice command tests passed");

// ---------------------------------------------------------------------------
// Faster and smarter (free answers that used to wait for the AI)

{
  const { stripWakeName, timeReply, dateReply, voiceNeedsAi: needsAi, parseVoiceCommand: parse } = await import("../src/lib/voiceCommands");
  const strip = (text: string) => stripWakeName(text, "Hey Homie");
  assert.equal(strip("Hey Homie, set a timer for 10 minutes"), "set a timer for 10 minutes");
  assert.equal(strip("hey homie set a timer"), "set a timer");
  assert.equal(strip("Homie, what's the weather?"), "what's the weather?");
  assert.equal(strip("Okay Homie. Pause the music."), "Pause the music.");
  assert.equal(strip("homies are great"), "homies are great");
  // Transcription spells the name its own way: still the name.
  assert.equal(strip("Homey, add popcorn to the list"), "add popcorn to the list");
  assert.equal(strip("Hey Homy set a timer"), "set a timer");
  assert.equal(strip("Hommie, stop"), "stop");
  assert.equal(strip("Home, play jazz"), "Home, play jazz");
  assert.equal(strip("Homeboy, stop"), "Homeboy, stop");
  assert.equal(stripWakeName("Jarvis, play jazz", "Jarvis"), "play jazz");
  assert.equal(strip("Hey Homie"), "Hey Homie");
  assert.equal(stripWakeName("Hey Homie, stop", null), "Hey Homie, stop");
  assert.equal(stripWakeName("O'Malley, play jazz", "O'Malley"), "play jazz");
  assert.equal(parse(strip("Hey Homie, set a timer for 10 minutes")).type, "timer.start");

  for (const phrase of ["what time is it", "what's the time", "What time is it right now?"]) {
    const action = parse(phrase);
    assert.equal(action.type === "read" && action.topic, "time", phrase);
    assert.equal(needsAi(action, phrase), false, phrase);
  }
  for (const phrase of ["what day is it", "what's the date", "what's today's date", "what day is it today"]) {
    const action = parse(phrase);
    assert.equal(action.type === "read" && action.topic, "date", phrase);
    assert.equal(needsAi(action, phrase), false, phrase);
  }
  assert.equal(timeReply("17:30"), "It's 5:30 PM.");
  assert.equal(dateReply(new Date("2026-12-11T18:00:00Z"), "America/Chicago"), "Today is Friday, December 11th.");
  assert.equal(dateReply(new Date("2026-12-02T18:00:00Z"), "America/Chicago"), "Today is Wednesday, December 2nd.");
  assert.equal(dateReply(new Date("2026-12-12T03:00:00Z"), "America/Chicago"), "Today is Friday, December 11th.");

  for (const phrase of ["what's for dinner tomorrow", "what are we having for dinner tomorrow", "what's on the calendar tomorrow", "what's for dinner please"]) {
    const action = parse(phrase);
    assert.equal(action.type, "read", phrase);
    assert.equal(needsAi(action, phrase), false, phrase);
  }
  const tomorrow = parse("what's for dinner tomorrow");
  assert.equal(tomorrow.type === "read" && tomorrow.day, "tomorrow");
  // Still the AI's: a question the fixed answer can't really answer.
  for (const phrase of ["what's the weather tomorrow", "is it time to leave for soccer"]) {
    assert.equal(needsAi(parse(phrase), phrase), true, phrase);
  }
  // What to wear has a fixed, rule-based answer: the same line the screen shows.
  for (const phrase of ["do I need a jacket", "what should I wear tomorrow"]) {
    assert.equal(needsAi(parse(phrase), phrase), false, phrase);
  }
  console.log("faster/smarter voice checks passed");
}

// ---------------------------------------------------------------------------
// Music by voice goes straight to the play code (never the AI), and a busy
// Spotify doesn't stop it.

{
  const { parseVoiceCommand: parse, voiceNeedsAi: needsAi, stripWakeName: strip, planMusic: plan, musicBlockedBy } = await import("../src/lib/voiceCommands");
  const rooms = ["Sport Court", "Sport Court 2", "Kitchen", "Basement", "Hailey's Room"];
  const cases: Array<[string, { type: string; name?: string; speaker?: string | null; prefer?: string | null; rooms?: string[] }]> = [
    ["play Taylor Swift in the sport court", { type: "music.playlist", name: "taylor swift", speaker: "sport court" }],
    ["Hey Homie, play Taylor Swift in the sport court", { type: "music.playlist", name: "taylor swift", speaker: "sport court" }],
    ["can you play Taylor Swift in the sport court", { type: "music.playlist", name: "taylor swift", speaker: "sport court" }],
    ["put on some Taylor Swift in the kitchen", { type: "music.playlist", name: "taylor swift", speaker: "kitchen" }],
    ["play some Taylor Swift", { type: "music.playlist", name: "taylor swift", speaker: null }],
    ["play taylor swift music", { type: "music.playlist", name: "taylor swift", prefer: "artist" }],
    ["play Kidz Bop everywhere", { type: "music.playlist", name: "kidz bop", speaker: "everywhere" }],
    ["play the Frozen soundtrack in Hailey's room", { type: "music.playlist", name: "frozen soundtrack", prefer: "album" }],
    ["play songs by Taylor Swift in the kitchen", { type: "music.playlist", name: "taylor swift", speaker: "kitchen", prefer: "artist" }],
    ["I want to listen to Moana", { type: "music.playlist", name: "moana" }],
    ["could you play Bluey please", { type: "music.playlist", name: "bluey" }],
    ["stop the music", { type: "music.control" }],
    ["pause", { type: "music.control" }],
    ["skip this song", { type: "music.control" }],
    ["next song please", { type: "music.control" }],
    ["turn it up", { type: "music.volume" }],
    ["can you turn the music down", { type: "music.volume" }],
    ["volume 5", { type: "music.volume" }],
    ["stop the music in the basement", { type: "rooms.stop", rooms: ["Basement"] }],
    ["turn the kitchen down", { type: "rooms.volume", rooms: ["Kitchen"] }],
  ];
  for (const [said, want] of cases) {
    const text = strip(said, "Hey Homie");
    const action = parse(text, { localTime: "17:00", roomNames: rooms }) as Record<string, unknown>;
    assert.equal(action.type, want.type, said);
    for (const key of ["name", "speaker", "prefer", "rooms"] as const) {
      if (key in want) assert.deepEqual(action[key], want[key], `${said}: ${key}`);
    }
    assert.equal(needsAi(action as never, text), false, `${said} should be free`);
  }
  // A mood still goes to the AI to pick a playlist.
  assert.equal(needsAi(parse("play something relaxing"), "play something relaxing"), true);
  // "turn on the kitchen" isn't a song called "on the kitchen".
  assert.notEqual((parse("put on the dinner playlist") as { name?: string }).name, undefined);

  assert.equal(musicBlockedBy("rate_limited"), false);
  assert.equal(musicBlockedBy("unavailable"), false);
  assert.equal(musicBlockedBy("not_connected"), true);
  assert.equal(musicBlockedBy("reconnect"), true);

  // Spotify couldn't be read: play anyway, and let Spotify say what's wrong.
  const blind = { nowPlaying: null, speakers: [], playlists: [{ id: "p1", name: "Dinner Jazz" }] };
  const search = plan({ type: "music.playlist", name: "taylor swift", speaker: null, prefer: null }, blind as never, { unknownPlayer: true });
  assert.equal(search.kind, "search");
  const own = plan({ type: "music.playlist", name: "dinner jazz", speaker: null, prefer: null }, blind as never, { unknownPlayer: true });
  assert.equal(own.kind === "command" && own.command.kind, "play");
  for (const command of ["pause", "next", "play"] as const) {
    const p = plan({ type: "music.control", command, speaker: null }, blind as never, { unknownPlayer: true });
    assert.equal(p.kind, "command", command);
  }
  const louder = plan({ type: "music.volume", change: "up", percent: 10, speaker: null }, blind as never, { unknownPlayer: true });
  assert.equal(louder.kind, "reply");
  assert.doesNotMatch(louder.kind === "reply" ? louder.reply : "", /connect/i);
  // Without the flag, the old checks still apply.
  assert.equal(plan({ type: "music.control", command: "pause", speaker: null }, blind as never).kind, "reply");
  console.log("music by voice checks passed");
}

// ---------------------------------------------------------------------------
// Alexa-style asks, all free and all playback only.

{
  const { parseVoiceCommand: parse, voiceNeedsAi: needsAi } = await import("../src/lib/voiceCommands");
  const { cleanLastPlace, pickFallbackPlace } = await import("../src/lib/musicPlaces");
  const want: Array<[string, Record<string, unknown>]> = [
    ["turn it off in 20 minutes", { type: "music.sleep", seconds: 1200 }],
    ["stop the music in half an hour", { type: "music.sleep", seconds: 1800 }],
    ["sleep timer for 30 minutes", { type: "music.sleep", seconds: 1800 }],
    ["play more like this", { type: "music.more" }],
    ["more of this", { type: "music.more" }],
    ["play more by this artist", { type: "music.more" }],
    ["shuffle", { type: "music.shuffle", on: true }],
    ["turn on shuffle", { type: "music.shuffle", on: true }],
    ["stop shuffling", { type: "music.shuffle", on: false }],
    ["play the next one", { type: "music.control", command: "next" }],
    ["next one", { type: "music.control", command: "next" }],
    ["turn it off", { type: "music.control", command: "pause" }],
    ["who sings this", { type: "music.status" }],
    ["louder", { type: "music.volume", change: "up" }],
    ["and turn it up", { type: "music.volume", change: "up" }],
  ];
  for (const [said, expected] of want) {
    const action = parse(said) as Record<string, unknown>;
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(action[key], value, `${said}: ${key}`);
    assert.equal(needsAi(action as never, said), false, `${said} should be free`);
  }
  // A plain timer is still a timer, and too short or too long a sleep isn't a sleep timer.
  assert.equal(parse("set a timer for 30 minutes").type, "timer.start");
  assert.notEqual(parse("turn it off in 10 hours").type, "music.sleep");
  // Moods and activities go to the AI to pick something that fits.
  for (const said of ["play something for a party", "play some workout music", "play something chill"]) assert.equal(needsAi(parse(said), said), true, said);

  assert.equal(cleanLastPlace("room:RINCON_123:4"), "room:RINCON_123:4");
  assert.equal(cleanLastPlace("everywhere"), "everywhere");
  assert.equal(cleanLastPlace("speaker:abc123"), "speaker:abc123");
  assert.equal(cleanLastPlace("group:RINCON_1:4,RINCON_2:4"), "group:RINCON_1:4,RINCON_2:4");
  assert.equal(cleanLastPlace("javascript:alert(1)"), null);
  assert.equal(cleanLastPlace({}), null);

  const rooms = [{ id: "a", name: "Sport Court" }, { id: "b", name: "Kitchen" }];
  const speakers = [{ id: "e1", name: "Kitchen Echo" }];
  const idle = [{ roomIds: ["a"], playback: "idle" }, { roomIds: ["b"], playback: "paused" }];
  // 1. The room that's playing.
  assert.deepEqual(pickFallbackPlace({ rooms, groups: [{ roomIds: ["b"], playback: "playing" }], speakers, lastPlace: "room:a", defaultPlace: "Sport Court" }), { kind: "rooms", rooms: [rooms[1]] });
  // 2. The last place this screen used.
  assert.deepEqual(pickFallbackPlace({ rooms, groups: idle, speakers, lastPlace: "room:a", defaultPlace: "Kitchen" }), { kind: "rooms", rooms: [rooms[0]] });
  assert.deepEqual(pickFallbackPlace({ rooms, groups: idle, speakers, lastPlace: "speaker:e1", defaultPlace: null }), { kind: "speaker", name: "Kitchen Echo" });
  assert.equal(pickFallbackPlace({ rooms, groups: idle, speakers, lastPlace: "everywhere", defaultPlace: null })?.kind, "rooms");
  assert.deepEqual(pickFallbackPlace({ rooms, groups: idle, speakers, lastPlace: "group:a,b,gone", defaultPlace: null }), { kind: "rooms", rooms: [rooms[0], rooms[1]] });
  // 3. The household's default, matched loosely.
  assert.deepEqual(pickFallbackPlace({ rooms, groups: idle, speakers, lastPlace: "room:gone", defaultPlace: "the sport court" }), { kind: "rooms", rooms: [rooms[0]] });
  // Nothing known: ask.
  assert.equal(pickFallbackPlace({ rooms, groups: idle, speakers, lastPlace: null, defaultPlace: null }), null);
  console.log("alexa-style voice checks passed");
}

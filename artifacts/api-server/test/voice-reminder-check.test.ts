import assert from "node:assert/strict";
import { REMINDER_NOT_PLAIN, REMINDER_CANT_CHECK, REMINDER_DAY_FULL, REMINDER_FLAGGED, checkVoiceReminderTitle } from "../src/lib/voiceReminderCheck";
import { SlidingWindowLimiter, type LimitRule } from "../src/lib/voiceLimits";

const day = (n: number): LimitRule[] => [{ limiter: new SlidingWindowLimiter(n, 24 * 60 * 60_000), perHousehold: true }];
let calls = 0;
const clean = async () => { calls++; return false; };
const flagged = async () => { calls++; return true; };
const down = async (): Promise<boolean> => { calls++; throw new Error("moderation down"); };
const throwsAtOnce = ((): Promise<boolean> => { throw new Error("no client"); });

// Plain words: saved, one allowance used.
let limits = day(2);
assert.deepEqual(await checkVoiceReminderTitle("Take out the trash", 1, clean, { limits }), { ok: true });
assert.equal(calls, 1, "the matched phrase's title is moderated");

// Flagged: refused kindly, and the try uses the allowance (no free probing).
limits = day(2);
assert.deepEqual(await checkVoiceReminderTitle("bad words", 1, flagged, { limits }), { ok: false, reason: "flagged", reply: REMINDER_FLAGGED });
assert.deepEqual(await checkVoiceReminderTitle("Feed the dog", 1, clean, { limits }), { ok: true });
assert.equal((await checkVoiceReminderTitle("Feed the cat", 1, clean, { limits })).ok, false, "the flagged try counted");

// Moderation down: nothing saved, "try again in a bit", and the allowance isn't used.
limits = day(1);
for (let i = 0; i < 3; i++) {
  assert.deepEqual(await checkVoiceReminderTitle("Feed the dog", 1, down, { limits }), { ok: false, reason: "unavailable", reply: REMINDER_CANT_CHECK });
}
assert.deepEqual(await checkVoiceReminderTitle("Feed the dog", 1, throwsAtOnce, { limits }), { ok: false, reason: "unavailable", reply: REMINDER_CANT_CHECK }, "even a throw before the call starts");
assert.deepEqual(await checkVoiceReminderTitle("Feed the dog", 1, clean, { limits }), { ok: true }, "the outage didn't eat the day's one");
assert.deepEqual(await checkVoiceReminderTitle("Feed the cat", 1, clean, { limits }), { ok: false, reason: "limit", reply: REMINDER_DAY_FULL });
assert.notEqual(REMINDER_CANT_CHECK, REMINDER_FLAGGED, "an outage never blames the words");

// The AI's own titles were moderated with its answer: not checked twice, allowance still used.
calls = 0;
limits = day(1);
assert.deepEqual(await checkVoiceReminderTitle("Soccer at 5", 1, down, { limits, alreadyModerated: true }), { ok: true });
assert.equal(calls, 0);
assert.equal((await checkVoiceReminderTitle("Soccer at 6", 1, clean, { limits, alreadyModerated: true })).ok, false);

// Not plain words (a link, markup): refused before moderation, allowance untouched, AI titles too.
calls = 0;
limits = day(1);
const plain = (title: string) => !/(https?:|www\.|@|<|>|\.[a-z]{2,}\b)/i.test(title);
for (const alreadyModerated of [false, true]) {
  assert.deepEqual(await checkVoiceReminderTitle("Go to example.com", 1, clean, { limits, isPlain: plain, alreadyModerated }), { ok: false, reason: "not_plain", reply: REMINDER_NOT_PLAIN });
}
assert.equal(calls, 0);
assert.deepEqual(await checkVoiceReminderTitle("Practice piano", 1, clean, { limits, isPlain: plain }), { ok: true });

// Per household.
limits = day(1);
assert.equal((await checkVoiceReminderTitle("A", 1, clean, { limits })).ok, true);
assert.equal((await checkVoiceReminderTitle("B", 2, clean, { limits })).ok, true);

console.log("voice-reminder-check: ok");

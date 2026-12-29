// Checking off the parts of the parents' workout on the gym screen (src/lib/gymChecks.ts): shown the moment it's
// tapped, kept in the browser until it's saved, and what each refusal means. And the kids' game at the end
// (src/lib/gymKids.ts). The parts' own rules are tested in api-server test/gym-sections.test.ts.
import assert from "node:assert/strict";
import { checkKey, checkRefusal, leftUnsaved, noChecks, notSavedYet, retryAfterMs, sectioned, storedChecks, tapFields, unsectioned, withCheck, withPending } from "../src/lib/gymChecks.ts";
import { afterTap, answerHere, atEndGame, cardWorkout, endGameSet, exercisesNow, setTap, withAnswer } from "../src/lib/gymKids.ts";
import { GYM_WEIGHTS_SHOWN, restDue } from "../src/lib/gymScreen.ts";

const exercise = (id, name, extra = {}) => ({ id, name, sets: 3, reps: 10, weightLbs: null, durationSeconds: null, notes: null, ...extra });
const workout = {
  id: "1", title: "Lower body day", scheduledTime: null, planned: true, done: false, status: "scheduled", durationMinutes: null, participants: [],
  exercises: [exercise("a", "Box jump"), exercise("b", "Goblet squat"), exercise("c", "Pigeon pose")],
};
const AT = "2026-01-15T14:20:00.000Z";

// ── parts: as the server says, else worked out here ──
assert.deepEqual(sectioned(workout).sections, [{ section: "warmup", checkedAt: null }, { section: "weights", checkedAt: null }, { section: "stretch", checkedAt: null }]);
assert.deepEqual(sectioned({ ...workout, sections: [{ section: "warmup", checkedAt: AT }] }).sections[0], { section: "warmup", checkedAt: AT });
assert.deepEqual(unsectioned(workout).sections, [], "a run is one list");

// ── a tap shows at once; only the last part's is the workout's ──
const one = withCheck(workout, { section: "warmup", done: true, at: AT });
assert.equal(one.done, false);
assert.equal(one.sections[0].checkedAt, AT);
assert.equal(withCheck(one, { section: "warmup", done: true, at: "2026-01-15T15:00:00.000Z" }).sections[0].checkedAt, AT, "the first time stays");
const last = withCheck(workout, { section: "stretch", done: true, at: AT });
assert.equal(last.done, true, "stretching completes it, whatever the others say");
assert.equal(withCheck(last, { section: "stretch", done: false, at: AT }).done, false, "and unchecking puts it back");
assert.equal(withCheck({ ...workout, exercises: [] }, { section: null, done: true, at: AT }).done, true, "one with nothing listed");

// ── kept until saved ──
const item = { workoutId: "1", section: "stretch", done: true, at: AT, tries: 2 };
const pending = { date: "2026-01-15", items: { [checkKey(item)]: item } };
const today = { date: "2026-01-15", people: [], workouts: [workout, { ...workout, id: "2" }] };
assert.deepEqual(withPending(today, pending).workouts.map(w => w.done), [true, false]);
assert.equal(withPending({ ...today, date: "2026-01-16" }, pending).workouts[0].done, false, "another day's never show");
assert.deepEqual(storedChecks(JSON.stringify(pending), "2026-01-15").items["1:stretch"], { ...item, tries: 0 }, "back after a reload, tried afresh");
for (const junk of [null, "", "{", "[]", '{"date":"2026-01-15"}', JSON.stringify(pending)]) {
  assert.deepEqual(storedChecks(junk, junk && junk.length > 30 ? "2026-01-16" : "2026-01-15"), noChecks(junk && junk.length > 30 ? "2026-01-16" : "2026-01-15"), String(junk));
}
assert.deepEqual(storedChecks(JSON.stringify({ date: "2026-01-15", items: { x: { workoutId: "1", section: "legs", done: true, at: AT } } }), "2026-01-15").items, {});

const sent = { ...pending, items: { "1:stretch": { ...item, sent: true } } };
assert.equal(storedChecks(JSON.stringify(sent), "2026-01-15").items["1:stretch"].sent, true, "a resend is still one after a reload");

// ── what it's sent with: how long ago, by the clock that can't be set when it says longer ──
const tapMs = Date.parse(AT);
assert.deepEqual(tapFields(item, tapMs + 5_000), { at: AT, ageMs: 5_000, resend: false });
assert.deepEqual(tapFields({ ...item, sent: true }, tapMs - 3_600_000, 9_000), { at: AT, ageMs: 9_000, resend: true }, "the tablet's clock was put back");
assert.equal(tapFields(item, tapMs + 60_000, 9_000).ageMs, 60_000, "asleep, the other one stops");

// ── a check still unsaved when its day ends is said, not dropped without a word ──
assert.equal(leftUnsaved(JSON.stringify(pending), "2026-01-16"), true);
assert.equal(leftUnsaved(JSON.stringify(pending), "2026-01-15"), false, "today's is still being tried");
assert.equal(leftUnsaved(JSON.stringify({ ...pending, items: { a: { ...item, quiet: true } } }), "2026-01-16"), false, "the server wasn't ready for it");
for (const junk of [null, "{", "[]", '{"date":"2026-01-15"}']) assert.equal(leftUnsaved(junk, "2026-01-16"), false);

// ── a refusal ──
assert.deepEqual([400, 404, 409].map(status => checkRefusal(status)), ["drop", "drop", "drop"], "it can never be saved");
assert.equal(checkRefusal(423), "locked");
assert.equal(checkRefusal(503, "not_ready"), "quiet");
assert.deepEqual([null, 401, 403, 429, 500, 503].map(status => checkRefusal(status)), Array(6).fill("again"), "never dropped without a word");
assert.deepEqual([1, 2, 3, 4, 5, 9].map(tries => retryAfterMs(tries)), [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
assert.equal(notSavedYet(pending), true);
assert.equal(notSavedYet({ ...pending, items: { a: { ...item, tries: 0 } } }), false, "not before a try failed");
assert.equal(notSavedYet({ ...pending, items: { a: { ...item, quiet: true } } }), false);

// ── the game at the end: once, after the last set, and only it finishes the workout ──
const kid = (setsDone, extra = {}) => ({
  id: "7", kidName: "Riley", kidColor: "#2D6A4F", name: "Hoops workout", points: 1, sets: 2, setsDone, finished: false,
  exercises: [{ id: "1", text: "10 slides", icon: "run" }, { id: "2", text: "Free throws", icon: "hoop", atEnd: true }], ...extra,
});
assert.deepEqual(exercisesNow(kid(0)).map(e => e.id), ["1"], "not in the sets");
assert.equal(atEndGame(kid(1)), false);
assert.equal(atEndGame(kid(2)), true);
assert.deepEqual(exercisesNow(kid(2)).map(e => e.id), ["2"], "then only the game");
assert.equal(endGameSet(kid(2)), 3);
assert.equal(setTap(kid(1), 3), null, "the game waits for the sets");
assert.deepEqual(setTap(kid(2), 3), { done: true });
assert.equal(afterTap(kid(1), true).setsDone, 2, "the last set shows at once: it doesn't finish anything");
assert.equal(answerHere(kid(1), 2, true).finished, false);
const done = answerHere(kid(2), 3, true);
assert.equal(done.finished && done.justFinished, true);
assert.equal(withAnswer(kid(2), done).finished, true);
assert.equal(cardWorkout(kid(2)).exercises.length, 1);
const plain = { ...kid(1), exercises: [{ id: "1", text: "10 slides", icon: "run" }] };
assert.equal(answerHere(plain, 2, true).finished, true, "without one the last set finishes it, as before");

// ── the morning, and the weights put away ──
assert.equal(restDue(Date.parse("2026-01-15T06:30:00-06:00"), Date.parse("2026-01-15T09:50:00-06:00")), false);
assert.equal(restDue(Date.parse("2026-01-15T18:00:00-06:00"), Date.parse("2026-01-15T18:10:00-06:00")), true);
assert.equal(GYM_WEIGHTS_SHOWN, false);

console.log("gym sections: checks, retries and the game at the end ok");

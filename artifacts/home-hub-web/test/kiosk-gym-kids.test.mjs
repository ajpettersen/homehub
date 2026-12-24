// The kids' workouts on the gym screen (src/lib/gymKids.ts): which set a tap means, what the card shows while
// the server answers, how an answer reads, and the one "a kid finished" moment everything else listens to.
import assert from "node:assert/strict";
import {
  CONGRATS_MS, afterTap, announceKidFinished, answerHere, congratsLine, onKidFinished, setAnswerOf, setLooks, setTap, setsDoneOf, setsText, starsLine, withAnswer,
} from "../src/lib/gymKids.ts";
import { kidWorkoutsFromApp } from "../src/lib/gymPreview.ts";

const workout = (setsDone, extra = {}) => ({
  id: "7", kidName: "Holden", kidColor: "#2D6A4F", name: "After-school workout", points: 1, sets: 3, setsDone, finished: false,
  exercises: [{ id: "1", text: "10 push-ups", icon: "dumbbell" }], ...extra,
});

// ── each set's button: done, the last one done (a tap takes it back), the next, later ──
assert.deepEqual(setLooks(workout(0)), ["next", "later", "later"], "nothing done: Set 1 is next, the rest wait");
assert.deepEqual(setLooks(workout(1)), ["undo", "next", "later"], "one done: it can be taken back, Set 2 is next");
assert.deepEqual(setLooks(workout(2)), ["done", "undo", "next"], "two done: only the last one done comes back");
assert.deepEqual(setLooks(workout(3, { finished: true })), ["done", "done", "done"], "finished: all done, nothing to take back at the screen");
assert.deepEqual(setLooks(workout(0, { finished: true })), ["done", "done", "done"], "finished counts as every set done, whatever the count says");
assert.deepEqual(setLooks(workout(9, { sets: 2 })), ["done", "undo"], "a count past the sets (a parent lowered them) shows them all done, not finished");
assert.deepEqual(setLooks(workout(0, { sets: 1 })), ["next"], "one set");
assert.deepEqual(setLooks(workout(0, { sets: 5 })), ["next", "later", "later", "later", "later"], "five sets");
assert.deepEqual(setLooks(workout(-2)), ["next", "later", "later"], "a negative count is none");
assert.deepEqual(setLooks(workout(Number.NaN)), ["next", "later", "later"], "a broken count is none");
assert.equal(setsDoneOf(workout(2)), 2);
assert.equal(setsDoneOf(workout(1, { finished: true })), 3);

// ── what a tap asks: only the next set, or the last one done ──
assert.deepEqual(setTap(workout(0), 1), { done: true });
assert.equal(setTap(workout(0), 2), null, "a later set does nothing");
assert.deepEqual(setTap(workout(1), 1), { done: false }, "the last one done: taken back");
assert.deepEqual(setTap(workout(1), 2), { done: true });
assert.equal(setTap(workout(2), 1), null, "an earlier set done stays done");
assert.equal(setTap(workout(3, { finished: true }), 3), null, "finished: nothing to tap");
assert.equal(setTap(workout(0), 0), null);
assert.equal(setTap(workout(0), 4), null);

// ── the card while the server answers: a set more or less, but never finished before the server says so ──
assert.equal(afterTap(workout(0), true).setsDone, 1);
assert.equal(afterTap(workout(1), false).setsDone, 0);
assert.equal(afterTap(workout(2), true).setsDone, 2, "the last set waits for the server (it pays the stars)");
assert.equal(afterTap(workout(2), true).finished, false);
assert.equal(afterTap(workout(0), false).setsDone, 0, "nothing to take back");
const finished = workout(3, { finished: true });
assert.equal(afterTap(finished, false), finished, "a finished workout doesn't change");
assert.equal(afterTap(workout(0, { sets: 1 }), true).setsDone, 0, "one set: that's the last, it waits");

// ── the server's answers ──
assert.deepEqual(setAnswerOf(200, { ok: true, sets: 3, setsDone: 2, finished: false, justFinished: false, pointsEarned: 0 }),
  { ok: true, sets: 3, setsDone: 2, finished: false, justFinished: false, pointsEarned: 0 });
assert.deepEqual(setAnswerOf(200, { ok: true, sets: 3, setsDone: 3, finished: true, justFinished: true, pointsEarned: 1 }),
  { ok: true, sets: 3, setsDone: 3, finished: true, justFinished: true, pointsEarned: 1 });
assert.equal(setAnswerOf(200, { ok: true, sets: 3, setsDone: 3, finished: true, justFinished: true, pointsEarned: -4 }).pointsEarned, 0, "never negative");
assert.deepEqual(setAnswerOf(409, { code: "order" }), { ok: false, problem: "", reload: true }, "out of date: drawn again, no message");
assert.deepEqual(setAnswerOf(409, { code: "finished" }), { ok: false, problem: "", reload: true });
assert.deepEqual(setAnswerOf(404, { error: "That workout is gone." }), { ok: false, problem: "That workout isn't on today anymore.", reload: true });
assert.equal(setAnswerOf(429, {}).ok, false);
assert.match(setAnswerOf(429, {}).problem, /a lot of taps/);
assert.equal(setAnswerOf(500, null).problem, "Couldn't save that. Try again.");
assert.equal(setAnswerOf(200, null).ok, false, "a 200 that isn't an answer isn't one");
assert.equal(setAnswerOf(200, { ok: false }).ok, false);
const answered = withAnswer(workout(1), { ok: true, sets: 3, setsDone: 3, finished: true, justFinished: true, pointsEarned: 1 });
assert.equal(answered.finished, true);
assert.deepEqual(setLooks(answered), ["done", "done", "done"]);

// ── the preview's own answers: the server's rules, worked out here ──
assert.deepEqual(answerHere(workout(0), 1, true), { ok: true, sets: 3, setsDone: 1, finished: false, justFinished: false, pointsEarned: 0 });
assert.deepEqual(answerHere(workout(2), 3, true), { ok: true, sets: 3, setsDone: 3, finished: true, justFinished: true, pointsEarned: 1 }, "the last set pays");
assert.deepEqual(answerHere(workout(2, { points: 0 }), 3, true).pointsEarned, 0, "a routine worth none pays none");
assert.deepEqual(answerHere(workout(1), 1, false), { ok: true, sets: 3, setsDone: 0, finished: false, justFinished: false, pointsEarned: 0 });
assert.deepEqual(answerHere(workout(1), 1, true), { ok: true, sets: 3, setsDone: 1, finished: false, justFinished: false, pointsEarned: 0 }, "a second tap on a done set changes nothing");
assert.equal(answerHere(workout(0), 3, true).ok, false, "out of order");
assert.equal(answerHere(workout(3, { finished: true }), 3, false).ok, false, "finished stays finished");
assert.deepEqual(answerHere(workout(3, { finished: true }), 3, true).justFinished, false, "finishing twice pays once");
assert.equal(answerHere(workout(0), 0, true).ok, false);

// ── a kid finished: one moment, every listener hears it, and one listener's trouble stops none ──
const heard = [];
const offA = onKidFinished(finish => heard.push(["a", finish.name, finish.stars]));
const offBroken = onKidFinished(() => { throw new Error("a listener's own trouble"); });
const offB = onKidFinished(finish => heard.push(["b", finish.name, finish.stars]));
announceKidFinished({ name: "Holden", kidColor: null, stars: 1, workout: "After-school workout", from: { x: 10, y: 20 } });
assert.deepEqual(heard, [["a", "Holden", 1], ["b", "Holden", 1]]);
offA(); offBroken();
announceKidFinished({ name: "Daphne", kidColor: null, stars: 0, workout: "Stretch", from: null });
assert.deepEqual(heard.at(-1), ["b", "Daphne", 0], "only the ones still listening");
assert.equal(heard.length, 3);
offB();
announceKidFinished({ name: "Brody", kidColor: null, stars: 2, workout: "Hockey", from: null });
assert.equal(heard.length, 3, "nobody listening: nothing happens");

// ── the words ──
assert.equal(congratsLine("Holden"), "Great job, Holden!");
assert.equal(congratsLine("  Daphne Pettersen "), "Great job, Daphne!", "first name only");
assert.equal(congratsLine(""), "Great job!");
assert.equal(starsLine(1), "+1 star");
assert.equal(starsLine(5), "+5 stars");
assert.equal(starsLine(0), null);
assert.equal(setsText(1), "1 set");
assert.equal(setsText(3), "3 sets");
assert.ok(CONGRATS_MS >= 2_000 && CONGRATS_MS <= 5_000, "short");

// ── the signed-in preview: today's gym routines from Kids → Routines' own list, as the screen would get them ──
{
  // 2026-12-24 is a Thursday: bit 4 (Sunday = 1).
  const thursday = 1 << 4, weekend = 1 | (1 << 6);
  const members = [
    { id: 1, name: "AJ Pettersen", role: "parent", color: "#1D4ED8" },
    { id: 3, name: "Daphne Pettersen", role: "child", color: "#C2185B", birthDate: "2020-04-02" },
    { id: 4, name: "Holden", role: "child", color: "#2D6A4F", birthDate: "2015-06-01" },
    { id: 5, name: "Brody", role: "child", color: null, birthDate: null },
  ];
  const routine = (id, memberId, extra = {}) => ({
    id, memberId, name: `Workout ${id}`, days: thursday, points: 1, showsOn: "gym", sets: 3,
    steps: [{ id: id * 10, text: "10 push-ups", icon: "dumbbell", onlyWhen: null }, { id: id * 10 + 1, text: "Snow angels", icon: "star", onlyWhen: "snow_or_cold" }],
    ...extra,
  });
  const routines = [
    routine(1, 3), routine(2, 4), routine(3, 5), routine(4, 4, { showsOn: "kitchen" }), routine(5, 3, { days: weekend }), routine(6, 1),
    routine(7, 99), routine(8, 4, { sets: 2, points: 4 }),
  ];
  const kids = kidWorkoutsFromApp(routines, members, "2026-12-24");
  assert.deepEqual(kids.map(k => [k.id, k.kidName]), [["2", "Holden"], ["8", "Holden"], ["1", "Daphne"], ["3", "Brody"]],
    "gym routines on today only, children only, oldest first (no birthday last), first names");
  assert.deepEqual(kids[1].sets, 2);
  assert.deepEqual(kids[1].points, 4);
  assert.ok(kids.every(k => k.setsDone === 0 && !k.finished), "the preview never knows the sets done");
  assert.deepEqual(kids[0].exercises.map(e => e.text), ["10 push-ups", "Snow angels"], "no forecast here: a snowy-days exercise shows");
  assert.ok(!JSON.stringify(kids).includes("memberId"), "no ids of people");
  assert.deepEqual(kidWorkoutsFromApp(routines.map(r => ({ ...r, showsOn: undefined })), members, "2026-12-24"), [], "before 0151 every routine is the kitchen's");
  assert.equal(kidWorkoutsFromApp([routine(9, 4, { sets: undefined })], members, "2026-12-24")[0].sets, 3, "no sets listed: three");
}

console.log("kiosk-gym-kids: ok");

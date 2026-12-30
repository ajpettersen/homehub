// The kids' workouts on the gym screen (src/lib/gymKids.ts): which set a tap means, what the card shows while
// the server answers, how an answer reads, and the one "a kid finished" moment everything else listens to.
import assert from "node:assert/strict";
import {
  CONGRATS_MS, afterTap, announceKidFinished, answerHere, congratsLine, kindsWithKids,
  onKidFinished, setAnswerOf, setLooks, setTap, setsDoneOf, shownKindWithKids, starsLine, withAnswer,
} from "../src/lib/gymKids.ts";
import {
  announceKidBest, beatsBest, bestToBeatLine, onKidBest, padDisplay, padValue, scoreAnswerHere, scoreAnswerOf, scoreChipText, scoreSavedLine, scoreText, withBest,
} from "../src/lib/gymKids.ts";
import { SET_SETTLE_MS, amountParts, repeatsTap, shortKidText } from "../src/lib/gymKids.ts";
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

// The tabs with the kids' cards: always on Workout, open while the parents' are locked, never a Run tab of their own.
{
  assert.deepEqual(kindsWithKids([], 0), [], "nobody: no tabs");
  assert.deepEqual(kindsWithKids([], 2), ["workout"], "only kids: Workout");
  assert.deepEqual(kindsWithKids(["run"], 1), ["workout", "run"], "a parent's run and a kid's workout: Workout then Run");
  assert.deepEqual(kindsWithKids(["workout", "run"], 3), ["workout", "run"], "already a Workout tab: as it was");
  assert.deepEqual(kindsWithKids(["run"], 0), ["run"], "no kids: the parents' tabs");
  const strength = { title: "Full body strength", exercises: [{ name: "Goblet squat" }], done: false };
  const run = { title: "Easy run", exercises: [], done: false };
  assert.equal(shownKindWithKids([run, strength], 2, null), "workout", "with kids, Workout first, even when the run comes first");
  assert.equal(shownKindWithKids([run], 2, "run"), "run", "Run picked, with a run: Run");
  assert.equal(shownKindWithKids([strength], 2, "run"), "workout", "Run picked but no run today: Workout");
  assert.equal(shownKindWithKids([], 1, null), "workout", "only a kid's: Workout");
  assert.equal(shownKindWithKids([run, strength], 0, null), "run", "no kids: the parents' rule (the first not done)");
  assert.equal(shownKindWithKids([], 0, null), null, "nobody: nothing");
}

// ── personal bests: the chip, the pad, the answer, the line ──
assert.equal(scoreText("highest", 42), "42");
assert.equal(scoreText("fastest", 38), "0:38");
assert.equal(scoreText("fastest", 725), "12:05");
assert.equal(scoreChipText({ kind: "highest", best: null }), "Score");
assert.equal(scoreChipText({ kind: "fastest", best: 38 }), "0:38");

assert.equal(padValue("highest", "42"), 42);
assert.equal(padValue("highest", "0"), 0, "zero is a score");
assert.equal(padValue("highest", ""), null);
assert.equal(padValue("highest", "99999"), null, "five digits: too many");
assert.equal(padValue("fastest", "38"), 38, "a time fills from the right: 38 is 0:38");
assert.equal(padValue("fastest", "138"), 98, "138 is 1:38");
assert.equal(padValue("fastest", "5959"), 3599, "59:59 is the longest");
assert.equal(padValue("fastest", "170"), null, "70 seconds isn't a time");
assert.equal(padValue("fastest", "0"), null, "0:00 isn't a time");
assert.equal(padDisplay("fastest", ""), "0:00");
assert.equal(padDisplay("fastest", "138"), "1:38");
assert.equal(padDisplay("fastest", "1205"), "12:05");
assert.equal(padDisplay("highest", ""), "0");
assert.equal(beatsBest("highest", 5, null), true, "a first score is the best");
assert.equal(beatsBest("highest", 5, 5), false, "a tie isn't a new best");
assert.equal(beatsBest("fastest", 37, 38), true, "faster is better");
assert.equal(beatsBest("fastest", 39, 38), false);
assert.equal(beatsBest("longest", 66, 65), true, "longest: more is better");
assert.equal(beatsBest("longest", 64, 65), false);
assert.equal(beatsBest("longest", 65, 65), false, "a tie isn't a new best");
assert.equal(scoreText("longest", 65), "1:05", "a longest time reads as a time");
assert.equal(scoreChipText({ kind: "longest", best: 65 }), "1:05");
assert.equal(bestToBeatLine("highest", 6), "Best to beat: 6");
assert.equal(bestToBeatLine("fastest", 38), "Time to beat: 0:38 (faster wins)");
assert.equal(bestToBeatLine("longest", 65), "Time to beat: 1:05 (longer wins)");
assert.equal(scoreAnswerOf(200, { ok: true, scoreId: "1", kind: "longest", value: 70, previousBest: 65, best: 70, newBest: true }).ok, true);
{
  const answer = scoreAnswerOf(200, { ok: true, scoreId: "9", kind: "highest", value: 8, previousBest: 6, best: 8, newBest: true });
  assert.deepEqual(answer, { ok: true, scoreId: "9", kind: "highest", value: 8, previousBest: 6, best: 8, newBest: true });
  assert.equal(scoreSavedLine(answer, "Holden Pettersen"), "New best: 8!");
  const lower = scoreAnswerHere("highest", 4, 8, "x");
  assert.deepEqual([lower.newBest, lower.best], [false, 8]);
  assert.equal(scoreSavedLine(lower, "Holden"), "Saved 4. Nice try! The best to beat is 8.");
  assert.equal(scoreSavedLine(scoreAnswerHere("fastest", 40, null, "x"), "Holden"), "Holden's first score: 0:40. Now beat it!");
  for (const [status, reload] of [[404, true], [429, false], [400, false], [503, false], [500, false]]) {
    const failed = scoreAnswerOf(status, { error: "x" });
    assert.equal(failed.ok, false);
    assert.equal(failed.reload, reload, `status ${status}`);
  }
  assert.equal(scoreAnswerOf(200, { ok: true }).ok, false, "a reply without its numbers isn't an answer");
  const scored = workout(0, { exercises: [{ id: "1", text: "Free throws", icon: "ball", score: { kind: "highest", best: 6 } }, { id: "2", text: "Squats", icon: "stretch" }] });
  const after = withBest([scored], "7", "1", 9);
  assert.equal(after[0].exercises[0].score.best, 9);
  assert.equal(after[0].exercises[1].score, undefined, "an exercise without a score stays without");
  assert.equal(withBest([scored], "7", "1", null)[0].exercises[0].score.best, null, "Undo of a first score: back to + Score");
  const heard = [];
  const stop = onKidBest(best => heard.push(best));
  announceKidBest({ name: "Holden", kidColor: null, exercise: "Free throws", value: "9" });
  stop();
  announceKidBest({ name: "Brody", kidColor: null, exercise: "x", value: "1" });
  assert.deepEqual(heard.map(best => best.name), ["Holden"]);
}
{
  const made = kidWorkoutsFromApp([{ id: 1, memberId: 3, name: "Hoops", days: 127, points: 1, showsOn: "gym", sets: 2, steps: [
    { id: 10, text: "Free throws", icon: "ball", keepScore: "highest" }, { id: 11, text: "Sprint", icon: "run", keepScore: "fastest" }, { id: 12, text: "Squats", icon: "stretch" },
  ] }], [{ id: 3, name: "Holden", role: "child", color: "#2D6A4F" }], "2026-12-24");
  assert.deepEqual(made[0].exercises.map(exercise => exercise.score ?? null), [{ kind: "highest", best: null }, { kind: "fastest", best: null }, null], "the preview shows + Score");
}

// What the screen draws: short units, a number kept with what it counts, and the numbers picked out.
const nb = "\u00a0";
assert.equal(shortKidText("Dribble with your left hand, 1 minute"), `Dribble with your left hand, 1${nb}min`);
assert.equal(shortKidText("20-second plank"), "20-sec plank");
assert.equal(shortKidText("Crow hops, 5 each way"), `Crow hops, 5${nb}each way`);
assert.equal(shortKidText("Push-ups in one minute"), "Push-ups in one minute", "no number, no change");
assert.equal(shortKidText("10 minuteman lunges"), `10${nb}minuteman lunges`, "only the whole word");
assert.deepEqual(amountParts(`Wall sit, 30${nb}sec`), ["Wall sit, ", `30${nb}sec`, ""]);
assert.deepEqual(amountParts("20-sec plank"), ["", "20-sec", " plank"]);
assert.deepEqual(amountParts("Arm circles"), ["Arm circles"]);
for (const text of ["10 jumps, then 1:30 rest", "3 x 12", ""]) assert.equal(amountParts(text).join(""), text, "nothing is lost");

// A quick double tap on a set is one tap; a later one takes it back; the next set, elsewhere, isn't held off.
const press = (set, x, at) => ({ set, x, y: 70, at });
assert.equal(repeatsTap(null, press(1, 260, 0)), false);
assert.equal(repeatsTap(press(1, 260, 1000), press(1, 260, 1300)), true);
assert.equal(repeatsTap(press(1, 260, 1000), press(1, 290, 1000 + SET_SETTLE_MS - 1)), true, "anywhere on the button");
assert.equal(repeatsTap(press(1, 260, 1000), press(1, 260, 1000 + SET_SETTLE_MS)), false, "a meant tap undoes");
assert.equal(repeatsTap(press(1, 285, 1000), press(2, 287, 1200)), true, "the same spot, another button by then");
assert.equal(repeatsTap(press(1, 260, 1000), press(2, 314, 1200)), false);

console.log("kiosk-gym-kids: ok");

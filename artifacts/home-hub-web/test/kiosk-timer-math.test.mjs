import assert from "node:assert/strict";
import { adjustTimer, canTakeOff, doneLine, findTimers, nextTimerNumber, ringingTitle, spokenTimerName, timerAriaName, timerTitle } from "../src/lib/kioskTimerMath.ts";

const now = 1_000_000;
const timer = { id: "a", label: "Pasta", durationMs: 10 * 60_000, endsAt: now + 4 * 60_000 };

// Adding time to a running timer.
assert.deepEqual(adjustTimer(timer, 60_000, now), { ...timer, endsAt: now + 5 * 60_000, durationMs: 11 * 60_000 });
assert.equal(adjustTimer(timer, 5 * 60_000, now).endsAt, now + 9 * 60_000);
// Taking time off.
assert.equal(adjustTimer(timer, -60_000, now).endsAt, now + 3 * 60_000);
assert.equal(adjustTimer(timer, -60_000, now).durationMs, 9 * 60_000);
// Never to zero or below: with a minute or less left, -1 min does nothing and is disabled.
const short = { ...timer, endsAt: now + 60_000 };
assert.equal(adjustTimer(short, -60_000, now), short);
assert.equal(canTakeOff(60_000, -60_000), false);
assert.equal(canTakeOff(61_000, -60_000), true);
assert.equal(adjustTimer({ ...timer, endsAt: now + 61_000 }, -60_000, now).endsAt, now + 1_000);
// A ringing timer: adding time snoozes it from now, for that long.
const ringing = { ...timer, endsAt: now - 20_000 };
assert.deepEqual(adjustTimer(ringing, 5 * 60_000, now), { ...timer, endsAt: now + 5 * 60_000, durationMs: 5 * 60_000 });
assert.equal(adjustTimer(ringing, -60_000, now), ringing);

// Two timers with the same label can be told apart, and none is renamed while it runs.
const plain = { id: "p", label: "Timer", durationMs: 60_000, endsAt: now + 60_000 };
assert.equal(nextTimerNumber([], "Timer"), undefined);
assert.equal(nextTimerNumber([timer], "Timer"), undefined);
assert.equal(nextTimerNumber([plain], "Timer"), 2);
const second = { ...plain, id: "q", number: 2 };
assert.equal(nextTimerNumber([plain, second], "Timer"), 3);
assert.equal(nextTimerNumber([second], "Timer"), 3, "the first one's gone, but Timer 2 keeps its name and the next isn't a second Timer 2");
assert.equal(nextTimerNumber([timer], "Pasta"), 2);
assert.equal(timerTitle(plain), "Timer");
assert.equal(timerTitle(second), "Timer 2");
assert.equal(timerAriaName(plain), "Timer");
assert.equal(timerAriaName(second), "Timer 2");
assert.equal(timerAriaName(timer), "Pasta timer");
assert.equal(timerAriaName({ ...timer, number: 2 }), "Pasta 2 timer");

console.log("kiosk timer math tests passed");

// Named timers: finding one by name and number, saying it, and the alarm's words.
{
  const pasta = { id: "p1", label: "Pasta", durationMs: 1, endsAt: now };
  const pasta2 = { id: "p2", label: "Pasta", number: 2, durationMs: 1, endsAt: now };
  const eggs = { id: "e", label: "Eggs", durationMs: 1, endsAt: now };
  const plainTimer = { id: "t", label: "Timer", durationMs: 1, endsAt: now };
  const timer2 = { id: "t2", label: "Timer", number: 2, durationMs: 1, endsAt: now };
  const all = [pasta, pasta2, eggs, plainTimer, timer2];
  assert.deepEqual(findTimers(all, "pasta").map(t => t.id), ["p1", "p2"]);
  assert.deepEqual(findTimers(all, "pasta", 2).map(t => t.id), ["p2"]);
  // "The pasta" answered to "Which timer?" comes as number 1: the un-numbered one only.
  assert.deepEqual(findTimers(all, "pasta", 1).map(t => t.id), ["p1"]);
  assert.deepEqual(findTimers(all, "egg").map(t => t.id), ["e"]);
  assert.deepEqual(findTimers(all, null, 2).map(t => t.id), ["t2"]);
  assert.equal(findTimers(all, null).length, all.length);
  assert.deepEqual(findTimers(all, "cookies"), []);
  assert.equal(spokenTimerName(pasta), "The pasta timer");
  assert.equal(spokenTimerName(pasta2), "Pasta 2");
  assert.equal(spokenTimerName(plainTimer), "Your timer");
  assert.equal(spokenTimerName(timer2), "Timer 2");
  assert.equal(doneLine([pasta]), "Pasta is done.");
  assert.equal(doneLine([plainTimer]), "Your timer is done.");
  assert.equal(doneLine([pasta, eggs]), "Pasta and eggs are done.");
  assert.equal(doneLine([pasta, pasta2, eggs]), "Pasta, pasta 2 and eggs are done.");
  assert.equal(doneLine(all.slice(0, 4)), "4 timers are done.");
  assert.equal(doneLine([]), "");
  assert.equal(ringingTitle([pasta]), "Pasta");
  assert.equal(ringingTitle([pasta, eggs]), "Pasta & Eggs");
  assert.equal(ringingTitle([pasta, pasta2, eggs]), "Pasta, Pasta 2 & Eggs");
  assert.equal(ringingTitle(all.slice(0, 4)), "4 timers");
}

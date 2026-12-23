// Who an event is for, picked in the app's event details sheet (src/lib/calendarWho.ts).
import assert from "node:assert/strict";
const { FAMILY_ID, sameWho, selectionOf, toggleWho, whoStatus } = await import("../src/lib/calendarWho.ts");

// What the event shows becomes what's picked: the whole family is its own choice.
assert.deepEqual(selectionOf([{ id: "family" }]), [FAMILY_ID]);
assert.deepEqual(selectionOf([{ id: "4" }, { id: "3" }, { id: "4" }]), [4, 3], "main person first, each once");
assert.deepEqual(selectionOf([]), []);
assert.deepEqual(selectionOf(undefined), []);
assert.deepEqual(selectionOf([{ id: "x" }, { id: "0" }, { id: "5" }]), [5], "only real member ids");

// Tapping: Whole family replaces the people, a person replaces Whole family, the first picked leads.
assert.deepEqual(toggleWho([3, 4], FAMILY_ID), [FAMILY_ID]);
assert.deepEqual(toggleWho([FAMILY_ID], FAMILY_ID), [], "tap it again: nobody in particular");
assert.deepEqual(toggleWho([FAMILY_ID], 3), [3]);
assert.deepEqual(toggleWho([3], 4), [3, 4]);
assert.deepEqual(toggleWho([3, 4], 3), [4]);
assert.deepEqual(toggleWho([], 5), [5]);

assert.equal(sameWho([3, 4], [3, 4]), true);
assert.equal(sameWho([3, 4], [4, 3]), false, "a different main person is a change");
assert.equal(sameWho([3], [3, 4]), false);

// The line beside Save.
assert.equal(whoStatus([FAMILY_ID], [3], false), "Save to make it a whole-family event.");
assert.equal(whoStatus([], [3], false), "Save to make it nobody's in particular.");
assert.equal(whoStatus([3, 4], [3], true), "Save to change who it's for.");
assert.equal(whoStatus([3], [3], true), "A parent chose this.");
assert.equal(whoStatus([3], [3], false), "Picked by HomeHub.");
assert.equal(whoStatus([], [], false), "HomeHub didn't pick anyone.");
console.log("calendar who: ok");

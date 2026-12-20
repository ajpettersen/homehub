// How a reminder repeats in Calendar → Reminders (src/lib/reminderSchedule.ts): the list's words, the Day chips
// offered, and that a save sends exactly one kind of repeat (weekdays, rotation days or one date).
import assert from "node:assert/strict";
const { REPEAT_MODE_LABELS, repeatModeOf, rotationChoices, rotationLabel, scheduleBody, scheduleLabel } = await import("../src/lib/reminderSchedule.ts");

// The list.
assert.equal(scheduleLabel({ days: 0, onDate: null, rotationDays: [3] }), "Day 3");
assert.equal(scheduleLabel({ days: 0, onDate: null, rotationDays: [4, 1] }), "Day 1, Day 4");
assert.equal(scheduleLabel({ days: 127, onDate: null, rotationDays: null }), "Every day");
assert.equal(scheduleLabel({ days: 0b0011111, onDate: null }), "School nights", "before 0141 there is no rotationDays");
assert.equal(scheduleLabel({ days: 1 | 4, onDate: null, rotationDays: [] }), "Sun, Tue");
assert.match(scheduleLabel({ days: 0, onDate: "2026-12-24", rotationDays: null }), /^Once, /);
assert.equal(rotationLabel([6, 2]), "Day 2, Day 6");

// Which kind the form opens on when editing.
assert.equal(repeatModeOf({ days: 0, onDate: null, rotationDays: [3] }), "rotation");
assert.equal(repeatModeOf({ days: 0, onDate: "2026-12-24", rotationDays: null }), "once");
assert.equal(repeatModeOf({ days: 127, onDate: null }), "repeat");
assert.deepEqual(Object.values(REPEAT_MODE_LABELS), ["Weekdays", "Rotation day", "One day"]);

// Day chips: the school's own count when its calendar shows it, else six; never hiding a Day already picked.
assert.deepEqual(rotationChoices(6), [1, 2, 3, 4, 5, 6]);
assert.deepEqual(rotationChoices(4), [1, 2, 3, 4]);
assert.deepEqual(rotationChoices(4, [6]), [1, 2, 3, 4, 5, 6]);
assert.deepEqual(rotationChoices(null), [1, 2, 3, 4, 5, 6]);
assert.deepEqual(rotationChoices(undefined, [2]), [1, 2, 3, 4, 5, 6]);
assert.deepEqual(rotationChoices(1), [1, 2, 3, 4, 5, 6], "a one-day rotation isn't one");
assert.deepEqual(rotationChoices(9, [12]), [1, 2, 3, 4, 5, 6], "never past Day 6");

// A save: only the chosen kind.
const draft = { days: 0b0111110, rotationDays: [5, 3], onDate: "2026-12-24" };
assert.deepEqual(scheduleBody("rotation", draft), { days: 0, onDate: null, rotationDays: [3, 5] });
assert.deepEqual(scheduleBody("repeat", draft), { days: 0b0111110, onDate: null, rotationDays: null });
assert.deepEqual(scheduleBody("once", draft), { days: 0, onDate: "2026-12-24", rotationDays: null });

console.log("reminder schedule tests passed");

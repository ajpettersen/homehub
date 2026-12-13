import assert from "node:assert/strict";
import { daysUntilDate, dueDayLabel } from "../src/lib/dueDayLabel.ts";

// The bug: 9 PM today and a task due tomorrow was "Due in 0d" (differenceInDays truncates).
const evening = new Date(2026, 11, 13, 21, 0);
assert.equal(daysUntilDate("2026-12-13", evening), 0);
assert.equal(daysUntilDate("2026-12-14", evening), 1);
assert.equal(daysUntilDate("2026-12-20", evening), 7);
assert.equal(daysUntilDate("2026-12-12", evening), -1);
const morning = new Date(2026, 11, 13, 0, 5);
assert.equal(daysUntilDate("2026-12-14", morning), 1);

assert.equal(dueDayLabel(0), "Due today");
assert.equal(dueDayLabel(1), "Due tomorrow");
assert.equal(dueDayLabel(5), "Due in 5 days");
assert.equal(dueDayLabel(-1), "1 day overdue");
assert.equal(dueDayLabel(-4), "4 days overdue");
console.log("dueDayLabel: ok");

// Birthdays and the anniversary on People → Your family (src/lib/familyDates.ts).
import assert from "node:assert/strict";
const { defaultPartners, monthDay } = await import("../src/lib/familyDates.ts");

assert.equal(monthDay("2010-06-14"), "June 14");
assert.equal(monthDay("2020-12-01"), "December 1");
assert.equal(monthDay(""), null);
assert.equal(monthDay(null), null);
assert.equal(monthDay("2010-13-01"), null);
assert.deepEqual(defaultPartners([], ["1", "2", "3"]), ["1", "2"]);
assert.deepEqual(defaultPartners(["3", "1"], ["1", "2", "3"]), ["3", "1"], "the saved pair");
assert.deepEqual(defaultPartners(["9", "2"], ["1", "2"]), ["2", "1"], "a gone partner is replaced");
assert.deepEqual(defaultPartners([], ["1"]), ["1", ""]);
console.log("family dates: ok");

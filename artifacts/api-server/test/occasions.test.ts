// Birthdays, the anniversary and holidays for the wall screen summary
// (lib/occasions.ts), and the anniversary's input rules (lib/anniversaryRules.ts).
import assert from "node:assert/strict";
import { upcomingOccasions } from "../src/lib/occasions";
import { AnniversaryInputError, parseAnniversary } from "../src/lib/anniversaryRules";

const members = [
  { id: 1, name: "AJ Pettersen", role: "parent", birthDate: "1984-12-16" },
  { id: 2, name: "Emily", role: "parent", birthDate: null },
  { id: 3, name: "Daphne", role: "child", birthDate: "2020-12-18" },
  { id: 4, name: "Holden", role: "child", birthDate: "2014-12-15" },
  { id: 5, name: "Liam", role: "child", birthDate: "2015-06-01" },
];
const today = "2026-12-15";
const list = upcomingOccasions({ today, members, anniversary: { date: "2010-12-17", partnerNames: ["AJ Pettersen", "Emily"] } });
const texts = list.map(item => item.text);
assert.deepEqual(texts, [
  "Happy 12th birthday, Holden!",
  "AJ's birthday is tomorrow!",
  "AJ and Emily's anniversary is in 2 days!",
  "Daphne turns 6 in 3 days!",
], "nearest first; Christmas (10 days) and Liam (June) are too far");
// Privacy: no years anywhere, no adult's age, no anniversary count.
const json = JSON.stringify(list);
assert.doesNotMatch(json, /19\d\d|20\d\d/, "no year in anything sent");
assert.doesNotMatch(json, /42|16th anniversary/);
assert.deepEqual(list.find(item => item.kind === "birthday" && item.names[0] === "AJ")?.id, "birthday:1:12-16");
assert.deepEqual(list.find(item => item.kind === "anniversary")?.names, ["AJ", "Emily"]);

// Holidays within 3 days; today says "Happy …".
assert.deepEqual(upcomingOccasions({ today: "2026-12-25", members: [], anniversary: null }).map(item => item.text), ["Happy Christmas!"]);
assert.deepEqual(upcomingOccasions({ today: "2026-12-29", members: [], anniversary: null }).map(item => item.text), ["New Year's Day is in 3 days!"]);
assert.deepEqual(upcomingOccasions({ today: "2026-07-02", members: [], anniversary: null }).map(item => item.text), ["The Fourth of July is in 2 days!"]);
// Anniversary today, and with a partner gone.
assert.deepEqual(upcomingOccasions({ today: "2027-12-17", members: [], anniversary: { date: "2010-12-17", partnerNames: ["AJ", "Emily"] } }).map(item => item.text), ["Happy anniversary, AJ and Emily!"]);
assert.deepEqual(upcomingOccasions({ today: "2027-12-16", members: [], anniversary: { date: "2010-12-17", partnerNames: ["Emily"] } }).map(item => item.text), ["The anniversary is tomorrow!"]);
// A pet's birthday: no age. Leap-day birthdays fall on 28 Feb.
assert.deepEqual(upcomingOccasions({ today: "2027-02-28", members: [{ id: 9, name: "Rex", role: "pet", birthDate: "2020-02-29" }], anniversary: null }).map(item => item.text), ["Happy birthday, Rex!"]);
assert.deepEqual(upcomingOccasions({ today: "2026-12-11", members: [{ id: 3, name: "Daphne", role: "child", birthDate: "2020-12-12" }], anniversary: null }).map(item => item.text), ["Daphne turns 6 tomorrow!"]);
assert.deepEqual(upcomingOccasions({ today: "2026-12-20", members, anniversary: null }), [], "nothing near");

// Anniversary input.
assert.deepEqual(parseAnniversary({ date: "2010-06-14", partnerIds: [1, "2"] }, today), { date: "2010-06-14", partnerIds: [1, 2] });
assert.deepEqual(parseAnniversary({ date: null }, today), { date: null, partnerIds: null });
for (const bad of [{ date: "2027-01-01", partnerIds: [1, 2] }, { date: "2010-02-30", partnerIds: [1, 2] }, { date: "1899-12-31", partnerIds: [1, 2] },
  { date: "2010-06-14", partnerIds: [1, 1] }, { date: "2010-06-14", partnerIds: [1] }, { date: "2010-06-14" }, {}]) {
  assert.throws(() => parseAnniversary(bad, today), AnniversaryInputError, JSON.stringify(bad));
}
console.log("occasions: ok");

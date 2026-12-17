// What the wall screen says when reminders come due (src/lib/kioskReminderSpeech.ts): the same words at the same
// time for several kids are said once, together; the "already said" memory stays per reminder.
import assert from "node:assert/strict";
import { joinNames, reminderAnnouncements, sameReminderKey, spokenGroup } from "../src/lib/kioskReminderSpeech.ts";

const at = (hhmm) => { const d = new Date(2026, 11, 17); const [h, m] = hhmm.split(":").map(Number); d.setHours(h, m, 0, 0); return d; };
const r = (id, personName, title = "Pack your swim bag", time = "15:00") => ({ id, title, time, personName });

assert.equal(joinNames(["Holden"]), "Holden");
assert.equal(joinNames(["Holden", "Brody"]), "Holden and Brody");
assert.equal(joinNames(["Holden", "Brody", "Daphne"]), "Holden, Brody and Daphne");
assert.equal(sameReminderKey(r("1", "A", " Pack  your swim bag. ")), sameReminderKey(r("2", "B", "pack your swim bag")));
assert.notEqual(sameReminderKey(r("1", "A")), sameReminderKey(r("2", "B", "Pack your swim bag", "15:05")));

// Three kids, the same reminder at 3:00: one line.
const three = [r("1", "Holden"), r("2", "Brody"), r("3", "Daphne")];
let out = reminderAnnouncements(three, at("15:00"), new Set());
assert.deepEqual(out.lines, ["Holden, Brody and Daphne, Pack your swim bag"]);
assert.deepEqual(out.said.sort(), ["1:first", "2:first", "3:first"]);
// Said: a reload (the memory) says nothing.
out = reminderAnnouncements(three, at("15:01"), new Set(["1:first", "2:first", "3:first"]));
assert.deepEqual(out.lines, []);
// Ten minutes on, the two still up get one "don't forget" together; the one that's done (not active) isn't named.
out = reminderAnnouncements(three.slice(1), at("15:10"), new Set(["1:first", "2:first", "3:first"]));
assert.deepEqual(out.lines, ["Brody and Daphne, don't forget: Pack your swim bag"]);
assert.deepEqual(out.said.sort(), ["2:nag", "3:nag"]);

// A family-wide one (no person) with the same words covers everyone: no names.
out = reminderAnnouncements([r("1", "Holden"), r("9", null)], at("15:00"), new Set());
assert.deepEqual(out.lines, ["Reminder: Pack your swim bag"]);
assert.equal(spokenGroup([r("9", null)], true), "don't forget: Pack your swim bag");

// Different words or times stay separate lines; one person named twice is named once.
out = reminderAnnouncements([r("1", "Holden"), r("2", "Brody", "Library book"), r("3", "Holden")], at("15:00"), new Set());
assert.deepEqual(out.lines, ["Holden, Pack your swim bag", "Brody, Library book"]);

// Too late to say (opened the screen at 3:20): nothing, and no nag later for what was never said.
assert.deepEqual(reminderAnnouncements(three, at("15:20"), new Set()).lines, []);
assert.deepEqual(reminderAnnouncements(three, at("15:11"), new Set()).lines, []);

console.log("kiosk-reminder-speech tests passed");

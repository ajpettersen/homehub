import assert from "node:assert/strict";
import {
  EMPTY_BABYSITTER_INFO, MAX_CONTACTS, SECTION_MAX_CHARS, SHOW_UNTIL_MAX_MS,
  isShown, kioskBabysitterView, matchParentPhones, nextSitterClear, parseContacts, parseSections, parseShown, telNumber,
  type BabysitterInfo,
} from "../src/lib/babysitterInfo";
import {
  EMPTY_TONIGHT, TONIGHT_TEXT_MAX, formatClock, isEmptyTonight, kioskTonightView, parseTonight, storedTonight,
} from "../src/lib/babysitterTonight";

// Sections: fixed order, unknown keys and blanks dropped, length capped.
assert.deepEqual(
  parseSections([{ key: "wifi", text: " Home5G / pass " }, { key: "bedtime", text: "8pm" }, { key: "bogus", text: "x" }, { key: "rules", text: "  " }]),
  [{ key: "bedtime", text: "8pm" }, { key: "wifi", text: "Home5G / pass" }],
);
assert.throws(() => parseSections([{ key: "rules", text: "x".repeat(SECTION_MAX_CHARS + 1) }]));
assert.throws(() => parseSections("nope"));
assert.throws(() => parseSections([{ key: "rules", text: 5 }]));

// Contacts: ids (string or number), labels trimmed, duplicates dropped, capped.
assert.deepEqual(parseContacts([{ personId: "3", label: " Mom " }, { personId: 3, label: "again" }, { personId: 4 }]),
  [{ personId: 3, label: "Mom" }, { personId: 4, label: "" }]);
assert.throws(() => parseContacts([{ personId: "abc" }]));
assert.throws(() => parseContacts([{ personId: 1, label: "x".repeat(31) }]));
assert.throws(() => parseContacts(Array.from({ length: MAX_CONTACTS + 1 }, (_, i) => ({ personId: i + 1 }))));

// Showing: off / on / until a time in the next week.
const now = Date.UTC(2026, 11, 11, 20);
assert.deepEqual(parseShown({ mode: "off" }, now), { shownMode: "off", shownUntil: null });
// "On" ends at the household's next 10 PM (20:00 UTC is 2 PM in Chicago: 10 PM that evening, 04:00 UTC).
assert.deepEqual(parseShown({ mode: "on" }, now, "America/Chicago"), { shownMode: "on", shownUntil: new Date(Date.UTC(2026, 11, 12, 4)) });
assert.deepEqual(parseShown({ mode: "on" }, now), { shownMode: "on", shownUntil: new Date(Date.UTC(2026, 11, 11, 22)) });
// Turned on at 10:30 PM: tomorrow's 10 PM. Exactly 10 PM counts as past.
assert.equal(nextSitterClear(Date.UTC(2026, 11, 12, 4, 30), "America/Chicago").toISOString(), "2026-12-13T04:00:00.000Z");
assert.equal(nextSitterClear(Date.UTC(2026, 11, 12, 4), "America/Chicago").toISOString(), "2026-12-13T04:00:00.000Z");
// Across a clock change (US DST starts 2027-03-14): 10 PM CDT is 03:00 UTC.
assert.equal(nextSitterClear(Date.UTC(2027, 2, 14, 12), "America/Chicago").toISOString(), "2027-03-15T03:00:00.000Z");
assert.equal(nextSitterClear(now, "Not/AZone").toISOString(), "2026-12-11T22:00:00.000Z");
assert.equal(isShown({ shownMode: "on", shownUntil: null }, now), true, "older 'on' rows with no end stay on");
assert.equal(isShown({ shownMode: "on", shownUntil: new Date(now - 1) }, now), false, "past 10 PM: off");
const tomorrow = new Date(now + 12 * 3600_000);
assert.deepEqual(parseShown({ mode: "until", until: tomorrow.toISOString() }, now), { shownMode: "until", shownUntil: tomorrow });
assert.throws(() => parseShown({ mode: "until", until: new Date(now - 1).toISOString() }, now));
assert.throws(() => parseShown({ mode: "until", until: new Date(now + SHOW_UNTIL_MAX_MS + 1).toISOString() }, now));
assert.throws(() => parseShown({ mode: "until", until: "soon" }, now));
assert.throws(() => parseShown({ mode: "always" }, now));
assert.equal(isShown({ shownMode: "until", shownUntil: tomorrow }, now), true);
assert.equal(isShown({ shownMode: "until", shownUntil: tomorrow }, tomorrow.getTime()), false);
assert.equal(isShown({ shownMode: "off", shownUntil: tomorrow }, now), false);

// Phone numbers for tel: links.
assert.equal(telNumber("(612) 555-0134"), "6125550134");
assert.equal(telNumber("+1 612.555.0134"), "+16125550134");
assert.equal(telNumber("612-555-0134 ext. 12"), "6125550134");
assert.equal(telNumber("call me"), null);
assert.equal(telNumber(""), null);
assert.equal(telNumber(null), null);

// The wall screen's view: nothing at all while off.
const info: BabysitterInfo = {
  ...EMPTY_BABYSITTER_INFO,
  sections: [{ key: "bedtime", text: "8pm" }],
  contacts: [{ personId: 1, label: "Mom" }, { personId: 2, label: "Next door" }, { personId: 9, label: "Gone" }, { personId: 3, label: "No phone" }],
};
const people = [
  { id: 1, name: "Anna", phone: "612-555-0101" },
  { id: 2, name: "Joe Neighbor", phone: "(612) 555-0102" },
  { id: 3, name: "No Phone", phone: null },
];
assert.deepEqual(kioskBabysitterView(info, people, now), { on: false, until: null, sections: [], contacts: [] });
const view = kioskBabysitterView({ ...info, shownMode: "until", shownUntil: tomorrow }, people, now);
assert.equal(view.on, true);
assert.equal(view.until, tomorrow.toISOString());
assert.deepEqual(view.sections, [{ key: "bedtime", title: "Bedtimes", text: "8pm" }]);
assert.deepEqual(view.contacts.map(contact => contact.key), ["911", "poison", "c0", "c1"]);
assert.equal(view.contacts[3].tel, "6125550102");
// Only name, label, phone: nothing else about a person leaks.
assert.deepEqual(Object.keys(view.contacts[2]).sort(), ["key", "kind", "label", "name", "phone", "tel"]);
const bare = kioskBabysitterView({ ...info, shownMode: "on", show911: false, showPoisonControl: false }, people, now);
assert.deepEqual(bare.contacts.map(contact => contact.key), ["c0", "c1"]);

// Tonight's check-in notes: plain text capped at 300, times as HH:MM, chips from a fixed list.
const kidIds = new Set([11, 12]);
const tonight = parseTonight({
  bedtimes: [{ memberId: "11", time: "20:30" }, { memberId: 12, flexible: true }, { memberId: 99, time: "19:00" }, { memberId: 11, time: "" }],
  screenChoice: "one_show", screenNote: "  then books\r\n ", food: "Pizza in the freezer", where: "Dinner downtown", homeAt: "23:00", notes: "",
}, kidIds);
assert.deepEqual(tonight.bedtimes, [{ memberId: 11, time: "20:30", flexible: false }, { memberId: 12, time: null, flexible: true }],
  "a blank entry says nothing, and other households' kids are dropped");
assert.equal(tonight.screenNote, "then books");
assert.equal(tonight.homeAt, "23:00");
assert.equal(parseTonight({ food: "x".repeat(TONIGHT_TEXT_MAX) }, kidIds).food.length, TONIGHT_TEXT_MAX);
for (const field of ["screenNote", "food", "where", "notes"]) {
  assert.throws(() => parseTonight({ [field]: "x".repeat(TONIGHT_TEXT_MAX + 1) }, kidIds), undefined, `${field} is capped`);
  assert.throws(() => parseTonight({ [field]: 5 }, kidIds));
}
assert.throws(() => parseTonight({ screenChoice: "all_night" }, kidIds), undefined, "chips are a fixed list");
assert.throws(() => parseTonight({ homeAt: "11pm" }, kidIds));
assert.throws(() => parseTonight({ homeAt: "24:00" }, kidIds));
assert.throws(() => parseTonight({ bedtimes: [{ memberId: 11, time: "8:30" }] }, kidIds));
assert.throws(() => parseTonight({ bedtimes: "8pm" }, kidIds));
assert.equal(parseTonight({ notes: "a\u0007b\n\n\n\nc" }, kidIds).notes, "a b\n\nc", "control characters and blank runs go");
// Left-out fields keep their value; "" and null clear one.
const merged = parseTonight({ food: "", homeAt: null, notes: "Dog out at 9" }, kidIds, tonight);
assert.equal(merged.food, "");
assert.equal(merged.homeAt, null);
assert.equal(merged.where, "Dinner downtown");
assert.equal(merged.screenChoice, "one_show");
assert.equal(isEmptyTonight(EMPTY_TONIGHT), true);
assert.equal(isEmptyTonight(merged), false);
assert.equal(storedTonight({ ...EMPTY_TONIGHT }), null);
assert.equal(storedTonight({ food: "x".repeat(TONIGHT_TEXT_MAX + 1) }), null, "a bad stored row reads as nothing");
assert.equal(formatClock("20:30"), "8:30 PM");
assert.equal(formatClock("00:05"), "12:05 AM");
assert.equal(formatClock("12:00"), "12 PM");

// The wall screen gets tonight only while sitter mode is on, kids by first name, oldest first.
const kids = [{ id: 12, name: "Holden Pettersen" }, { id: 11, name: "Daphne" }];
const full = parseTonight({ bedtimes: [{ memberId: 11, time: "20:00" }, { memberId: 12, flexible: true }], screenChoice: "none", screenNote: "", where: "The Larsons'", homeAt: "22:30" }, kidIds);
assert.equal(kioskTonightView({ shownMode: "off", shownUntil: null }, full, kids, now), null);
assert.equal(kioskTonightView({ shownMode: "until", shownUntil: tomorrow }, full, kids, tomorrow.getTime()), null, "nothing once until has passed");
assert.equal(kioskTonightView({ shownMode: "on", shownUntil: null }, null, kids, now), null);
assert.deepEqual(kioskTonightView({ shownMode: "until", shownUntil: tomorrow }, full, kids, now), {
  bedtimes: [{ name: "Holden", time: "Flexible" }, { name: "Daphne", time: "8 PM" }],
  screens: "No screens", food: null, where: "The Larsons'", homeAt: "10:30 PM", notes: null,
});
// A kid no longer in the household drops off; nothing left means no card.
assert.equal(kioskTonightView({ shownMode: "on", shownUntil: null }, parseTonight({ bedtimes: [{ memberId: 11, time: "20:00" }] }, kidIds), [], now), null);
assert.equal(kioskTonightView({ shownMode: "on", shownUntil: null }, parseTonight({ screenChoice: "until_8", screenNote: "PBS only" }, kidIds), kids, now)?.screens, "Until 8 PM · PBS only");



// Mom's and Dad's numbers: People → Family entries that match a parent's name.
{
  const parents = [{ id: 1, name: "AJ Pettersen" }, { id: 2, name: "Emily" }, { id: 3, name: "Nobody" }];
  const people = [
    { id: 10, name: "Emily Pettersen", phone: "952-555-0101" },
    { id: 11, name: "AJ", phone: "952-555-0100" },
    { id: 12, name: "AJ Pettersen", phone: "952 555 0199" },
    { id: 13, name: "Grandma Jo", phone: "952-555-0102" },
    { id: 14, name: "Nobody", phone: "no number" },
    { id: 15, name: "Emily Larson", phone: "952-555-0103" },
  ];
  assert.deepEqual(matchParentPhones(parents, people), [
    { personId: 12, name: "AJ Pettersen", phone: "952 555 0199" },
    { personId: 10, name: "Emily Pettersen", phone: "952-555-0101" },
  ], "full name first, then first name; never a non-parent or a number that doesn't dial");
  assert.deepEqual(matchParentPhones([{ id: 2, name: "Emily Pettersen" }], [{ id: 15, name: "Emily Larson", phone: "952-555-0103" }]), [], "a relative with a parent's first name and another surname isn't a parent");
  const on: BabysitterInfo = { ...EMPTY_BABYSITTER_INFO, shownMode: "on", shownUntil: null, contacts: [{ personId: 10, label: "Mom" }, { personId: 13, label: "Grandma" }] };
  const view = kioskBabysitterView(on, [people[0], people[3]], Date.now(), matchParentPhones(parents, people));
  assert.deepEqual(view.contacts.map(contact => [contact.kind, contact.name]), [
    ["emergency", "911"], ["poison", "Poison Control"], ["parent", "AJ Pettersen"], ["parent", "Emily Pettersen"], ["person", "Grandma Jo"],
  ], "parents after 911 and Poison Control, never twice");
  const off = kioskBabysitterView({ ...on, shownMode: "off" }, people, Date.now(), matchParentPhones(parents, people));
  assert.deepEqual(off.contacts, [], "nothing while sitter mode is off");
}

console.log("babysitter info tests passed");

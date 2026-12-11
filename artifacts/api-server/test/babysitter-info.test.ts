import assert from "node:assert/strict";
import {
  EMPTY_BABYSITTER_INFO, MAX_CONTACTS, SECTION_MAX_CHARS, SHOW_UNTIL_MAX_MS,
  isShown, kioskBabysitterView, parseContacts, parseSections, parseShown, telNumber,
  type BabysitterInfo,
} from "../src/lib/babysitterInfo";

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
assert.deepEqual(parseShown({ mode: "on" }, now), { shownMode: "on", shownUntil: null });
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

console.log("babysitter info tests passed");

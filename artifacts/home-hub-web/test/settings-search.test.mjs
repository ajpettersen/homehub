// Settings search (src/lib/settingsSearch.ts) over the real registry's words.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { normalize, searchSettingsIndex } from "../src/lib/settingsSearch.ts";

// The registry is TSX, so read its plain data with a few patterns rather than importing it.
const registry = await readFile(new URL("../src/components/settings/settingsRegistry.tsx", import.meta.url), "utf8");
const groups = Object.fromEntries([...registry.matchAll(/\{ id: "([a-z-]+)", title: "([^"]+)", description:/g)].map(m => [m[1], m[2]]));
const strings = text => [...(text ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1].replace(/\\"/g, '"'));
const sections = registry.split(/\n  \{ id: "/).slice(1).filter(chunk => /^[a-z-]+", group:/.test(chunk)).map(chunk => {
  const id = chunk.slice(0, chunk.indexOf('"'));
  const items = [...(chunk.match(/items: \[([\s\S]*?)\],[ \t]*\n/)?.[1] ?? "").matchAll(/\{ label: "([^"]+)"(?:, keywords: \[([^\]]*)\])?(?:, find: "((?:[^"\\]|\\.)*)")?/g)]
    .map(m => ({ label: m[1], keywords: strings(m[2]), find: m[3] }));
  return {
    id,
    group: chunk.match(/group: "([a-z-]+)"/)[1],
    title: chunk.match(/title: "((?:[^"\\]|\\.)*)"/)[1],
    description: chunk.match(/description: "((?:[^"\\]|\\.)*)"/)[1],
    keywords: strings(chunk.match(/keywords: \[([^\]]*)\]/)?.[1]),
    items,
  };
});
assert.ok(sections.length >= 25, "sections read");
assert.ok(sections.some(s => s.items.length > 0), "items read");
const search = query => searchSettingsIndex(query, sections, id => groups[id] ?? "");
const top = query => { const [first] = search(query); return first && (first.item ? `${first.section.id}/${first.item.label}` : first.section.id); };
const finds = (query, id) => search(query).some(match => match.section.id === id);

// The owner's examples, and a few more people will type.
assert.equal(top("PIN"), "exit-pin");
assert.equal(top("pin"), "exit-pin");
assert.ok(!finds("pin", "playlists"), "\"pin\" doesn't match \"shopping\" or other words that merely contain it");
assert.equal(top("Spotify"), "spotify");
assert.ok(finds("school", "school") && finds("school", "school-morning"));
assert.ok(search("breakfast").some(m => m.section.id === "school" && m.item?.label === "School breakfast"));
assert.ok(!search("lunch").some(m => m.section.id === "school"), "school lunch is gone (2026-12-17)");
assert.ok(search("recess").some(m => m.section.id === "school"));
assert.ok(finds("alarm", "hatch"));
// Settings search covers only what's in Settings: things that live on a tab (the bus, routines,
// family colours, stores) and settings that became fixed (timer alarm, tablet heat, explicit songs) aren't found.
for (const gone of ["departures", "reminders", "routines", "family-colors", "stores", "properties", "timer-alarm", "tablet-heat", "music-search", "display", "babysitter"]) {
  assert.ok(!sections.some(s => s.id === gone), `${gone} isn't in Settings`);
}
assert.equal(search("explicit").length, 0);
assert.equal(top("wake name"), "voice/Wake name");
// The Talk heading and its paragraphs left the Voice page (2026-12-21); searching for Talk still lands there.
assert.equal(search("talk")[0].section.id, "voice");
assert.ok(search("test voice").some(m => m.section.id === "voice" && m.item?.label === "Speaking voice"));
assert.equal(top("hype"), "voice/Homie's style");
assert.ok(search("announcer").some(m => m.section.id === "voice" && m.item?.label === "Homie's style"));
assert.ok(search("homie style").some(m => m.section.id === "voice" && m.item?.label === "Homie's style"));
assert.equal(top("sonos relay"), "sonos/Sonos relay");
assert.ok(finds("colour", "appearance") && finds("color", "appearance"), "both spellings");
assert.ok(finds("airbnb", "rental-calendars"));
assert.ok(finds("forgot password", "accounts"));
assert.ok(finds("hatch", "hatch") && finds("start here", "setup"));
// The wall screen's lettering (was "Clock font" until 2026-12-23): its old name still finds it.
assert.equal(top("font"), "clock-font");
assert.equal(top("clock font"), "clock-font");
assert.ok(finds("lettering", "clock-font") && finds("typeface", "clock-font"));
assert.equal(sections.find(section => section.id === "clock-font").title, "Font");
assert.equal(search("   ").length, 0);
assert.equal(search("zzzz qqq").length, 0);
// A setting needs one of the typed words in its own words: "voice" lands in Voice, and lists
// only settings with "voice" in their own words, not every setting inside Voice.
assert.equal(search("voice")[0].section.id, "voice");
assert.deepEqual(search("voice").filter(m => m.item && m.section.id === "voice").map(m => m.item.label), ["Speaking voice", "Where music plays by voice"]);

assert.equal(normalize("Kids’ Colour"), "kids color");

console.log("settings search tests passed");

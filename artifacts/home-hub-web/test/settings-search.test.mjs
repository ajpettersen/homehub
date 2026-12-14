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
assert.ok(sections.length >= 40, "sections read");
assert.ok(sections.some(s => s.items.length > 0), "items read");
const search = query => searchSettingsIndex(query, sections, id => groups[id] ?? "");
const top = query => { const [first] = search(query); return first && (first.item ? `${first.section.id}/${first.item.label}` : first.section.id); };
const finds = (query, id) => search(query).some(match => match.section.id === id);

// The owner's examples, and a few more people will type.
assert.equal(top("PIN"), "exit-pin");
assert.equal(top("pin"), "exit-pin");
assert.ok(!finds("pin", "kitchen-setup"), "\"pin\" doesn't match \"shopping\"");
assert.equal(top("Spotify"), "spotify");
assert.ok(finds("school", "school-calendar") && finds("school", "lunch") && finds("school", "departures"));
assert.ok(finds("alarm", "timer-alarm") && finds("alarm", "hatch"));
assert.equal(top("battery"), "tablet-heat");
assert.equal(top("bus"), "departures");
assert.equal(top("wake name"), "voice/Wake name");
assert.equal(top("explicit"), "music-search");
assert.equal(top("look things up"), "voice/Let Homie look things up online");
assert.ok(finds("colour", "family-colors") && finds("color", "family-colors"), "both spellings");
assert.ok(finds("airbnb", "rental-calendars"));
assert.ok(finds("forgot password", "accounts"));
assert.ok(search("timer sound").some(m => m.item?.label === "Timer sound"));
assert.equal(search("   ").length, 0);
assert.equal(search("zzzz qqq").length, 0);
// A setting needs one of the typed words in its own words: "voice" lands in Voice, and lists
// only settings with "voice" in their own words, not every setting inside Voice.
assert.equal(search("voice")[0].section.id, "voice");
assert.deepEqual(search("voice").filter(m => m.item && m.section.id === "voice").map(m => m.item.label), ["Speaking voice", "Where music plays by voice"]);

assert.equal(normalize("Kids’ Colour"), "kids color");

console.log("settings search tests passed");

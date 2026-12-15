import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Settings addresses stay in step with components/settings/settingsRegistry.tsx:
// every settingsLink(...) in the app, every connection's settingsSection on the
// server, and every older ?section= id still lands on a real section.

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "..", "src");
const registry = await readFile(path.join(src, "components/settings/settingsRegistry.tsx"), "utf8");

const groups = new Set([...registry.matchAll(/\{ id: "([a-z-]+)", title: "/g)].map(m => m[1]));
const sections = [...registry.matchAll(/\{ id: "([a-z-]+)", group: "([a-z-]+)"/g)].map(m => ({ id: m[1], group: m[2] }));
assert.ok(groups.size >= 6, "groups found");
assert.ok(sections.length >= 25, "sections found");
assert.equal(new Set(sections.map(s => s.id)).size, sections.length, "section ids are unique");
for (const section of sections) assert.ok(groups.has(section.group), `${section.id}'s group ${section.group} exists`);
const exists = (group, id) => groups.has(group) && (!id || sections.some(s => s.id === id && s.group === group));

// Links from other pages.
async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (/\.(tsx?|mjs)$/.test(entry.name)) yield full;
  }
}
let links = 0;
for await (const file of files(src)) {
  const text = await readFile(file, "utf8");
  assert.ok(!/["'`]\/settings\?section=/.test(text) || file.endsWith("Settings.tsx") || file.endsWith("settingsRegistry.tsx"),
    `${path.relative(src, file)} links to an old /settings?section= address; use settingsLink()`);
  for (const m of text.matchAll(/settingsLink\("([a-z-]+)"(?:, "([a-z-]+)")?\)/g)) {
    links += 1;
    assert.ok(exists(m[1], m[2]), `${path.relative(src, file)}: settingsLink("${m[1]}", "${m[2]}") isn't a registered section`);
  }
}
assert.ok(links >= 10, "found the app's links into Settings");

// The server's connection problems point at "<group>#<section>".
const health = await readFile(path.join(here, "../../api-server/src/lib/connectionHealth.ts"), "utf8");
const serverTargets = [...health.matchAll(/settingsSection: "([a-z-]+)#([a-z-]+)"/g)];
assert.ok(serverTargets.length >= 8, "found the server's connection targets");
for (const m of serverTargets) assert.ok(exists(m[1], m[2]), `connectionHealth.ts: ${m[1]}#${m[2]} isn't a registered section`);

// The household's things live on their tabs (components/settings/tabSections.tsx), not in Settings.
const tabFile = await readFile(path.join(src, "components/settings/tabSections.tsx"), "utf8");
const tabEntries = [...tabFile.matchAll(/\{ id: "([a-z-]+)", tab: "([^"]+)", href: "([^"]+)"/g)].map(m => ({ id: m[1], tab: m[2], href: m[3] }));
const moved = [...(tabFile.match(/const MOVED[^{]*\{([\s\S]*?)\n\};/)?.[1] ?? "").matchAll(/^\s*"?([a-z-]+)"?: "([^"]+)"/gm)].map(m => ({ id: m[1], href: m[2] }));
assert.ok(tabEntries.length >= 9, `found the sections that live on tabs (${tabEntries.length})`);
assert.ok(moved.length >= 5, "found the older ids that moved out of Settings");

// Settings holds only setup and connections: nothing in it only links to a tab or another page.
assert.doesNotMatch(registry, /\bhref: "|\bhome: \{|searchOnly|movedTo/, "a Settings section links out instead of drawing itself");
for (const { id } of [...tabEntries, ...moved]) {
  assert.ok(!sections.some(s => s.id === id), `${id} lives on a tab, so it must not also be in Settings`);
}

// Older /settings?section=<id> addresses (from before the groups, and kept in the activity feed) still land somewhere:
// a Settings section (by its id or a legacy id), or the tab the thing moved to.
const legacy = new Set([...registry.matchAll(/legacy: \[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/"([a-z-]+)"/g)].map(x => x[1])));
const OLD_IDS = ["family", "people", "family-colors", "wall-screen", "reminders", "routines", "leaving", "voice", "music", "calendar-weather",
  "stores", "kitchen-setup", "kids-chores", "kids-alarms", "fantasy", "properties", "thermostats", "security", "ring", "profile",
  "appearance", "notifications", "ai", "setup", "start-here", "school-calendar", "recess", "lunch", "departures", "countdowns",
  "kid-pictures", "family-members", "chores", "chores-quick-setup", "maintenance-quick-setup"];
const onTab = new Set([...tabEntries, ...moved].map(e => e.id));
for (const id of OLD_IDS) assert.ok(legacy.has(id) || sections.some(s => s.id === id) || onTab.has(id), `old ?section=${id} has a home`);

// Each tab section: the anchor is its own id, and some page draws it with <TabSection id="<id>" />.
const tabSections = new Map();
for await (const file of files(src)) {
  for (const m of (await readFile(file, "utf8")).matchAll(/<TabSection id="([a-z-]+)"/g)) tabSections.set(m[1], path.relative(src, file));
}
for (const { id, tab, href } of tabEntries) {
  assert.ok(href.endsWith(`#${id}`), `${id}'s home ${href} ends in #${id}`);
  assert.ok(tabSections.has(id), `${id} lives on the ${tab} tab, but no page draws <TabSection id="${id}" />`);
}
for (const id of tabSections.keys()) assert.ok(tabEntries.some(e => e.id === id), `<TabSection id="${id}" /> has no entry in tabSections.tsx`);

// "Chore & reward pictures" opens Kids → Routines, where the pictures are drawn (not Kids' chores).
const pictures = tabEntries.find(e => e.id === "kid-pictures");
assert.match(pictures.href, /^\/kids\?view=routines#kid-pictures$/);
assert.equal(tabSections.get("kid-pictures"), tabSections.get("routines"));

console.log("settings links tests passed");

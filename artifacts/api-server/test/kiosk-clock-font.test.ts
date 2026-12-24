import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// The module loads the database client, which wants a URL; nothing here connects.
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:1/none";
const { CLOCK_FONTS, DEFAULT_CLOCK_FONT, parseClockFont } = await import("../src/lib/kioskClockFont");

const root = path.resolve(import.meta.dirname, "../../..");
const web = path.join(root, "artifacts/home-hub-web");

// Only the fixed ids are accepted.
for (const id of CLOCK_FONTS) assert.equal(parseClockFont(id), id);
for (const bad of ["", "Block", "serif", "block ", null, undefined, 1, ["block"], { font: "block" }, "url(x)"]) {
  assert.equal(parseClockFont(bad), null, `refuses ${JSON.stringify(bad)}`);
}
assert.ok((CLOCK_FONTS as readonly string[]).includes(DEFAULT_CLOCK_FONT));

// The web app offers the same ids, the same default, and the migration allows exactly them.
const webList = readFileSync(path.join(web, "src/lib/kioskClockFonts.ts"), "utf8");
const webIds = [...webList.matchAll(/\{ id: "([a-z]+)", label:/g)].map(match => match[1]);
assert.deepEqual(webIds, [...CLOCK_FONTS], "web CLOCK_FONTS must match the server's, in order");
assert.match(webList, new RegExp(`DEFAULT_CLOCK_FONT: ClockFontId = "${DEFAULT_CLOCK_FONT}"`));
const migration = readFileSync(path.join(root, "lib/db/migrations/0128_kiosk_clock_font.sql"), "utf8");
assert.match(migration, new RegExp(`IN \\(${CLOCK_FONTS.map(id => `'${id}'`).join(", ")}\\)`));

// Bundled, never a CDN: every font is a clock face and a text face imported from the repo, each file has
// its own licence next to it, and a wall screen, which downloads only the family it wears, stays light.
const fontDir = path.join(web, "src/assets/kiosk-fonts");
const files = new Map([...webList.matchAll(/import (\w+) from "@\/assets\/kiosk-fonts\/([a-z-]+)\.woff2\?url"/g)].map(match => [match[1], match[2]]));
assert.equal(files.size, CLOCK_FONTS.length * 2, "a clock face and a text face for each font");
const licences = readdirSync(fontDir).filter(file => file.endsWith("-OFL.txt")).map(file => file.replace("-OFL.txt", ""));
for (const name of files.values()) {
  // The longest name that starts this file's: "atkinson-hyperlegible-next" has its own, not the older face's.
  const licence = licences.filter(stem => name === stem || name.startsWith(`${stem}-`)).sort((a, b) => b.length - a.length)[0];
  assert.ok(licence, `${name} has its OFL licence next to it`);
  assert.match(readFileSync(path.join(fontDir, `${licence}-OFL.txt`), "utf8"), /SIL Open Font License, Version 1\.1/);
}
const entries = webList.split(/\n  \{ id: "/).slice(1);
let total = 0;
for (const id of CLOCK_FONTS) {
  const entry = entries.find(chunk => chunk.startsWith(`${id}"`));
  assert.ok(entry, `${id} is in the web list`);
  const used = [...entry.matchAll(/url: (\w+)/g)].map(match => files.get(match[1]));
  assert.equal(used.length, 2, `${id} names a clock face and a text face`);
  assert.ok(used.every(Boolean) && used[0] !== used[1], `${id}'s two faces are two bundled files`);
  const bytes = used.reduce((sum, name) => sum + statSync(path.join(fontDir, `${name}.woff2`)).size, 0);
  assert.ok(bytes < 60_000, `${id}: what a wall screen downloads stays small (${bytes} bytes)`);
  total += bytes;
  // The text face really has every weight the wall screen uses (200 to 600, kioskSizes.ts): nothing faked bold.
  const weights = entry.match(/weights: \[(\d+), (\d+)\]/);
  assert.ok(weights && Number(weights[1]) <= 200 && Number(weights[2]) >= 600, `${id}'s text face covers 200 to 600`);
}
assert.ok(total < 220_000, `all four fonts stay small (${total} bytes)`);
assert.doesNotMatch(webList, /https?:\/\//, "no font is fetched from another host");

// The whole wall screen wears the text face, and clocks still wear the clock face (the later rule wins).
const css = readFileSync(path.join(web, "src/index.css"), "utf8");
const lettering = css.indexOf(":where([data-kiosk-lettering], [data-kiosk-root]");
assert.ok(lettering > 0 && /font-family: var\(--kiosk-font/.test(css.slice(lettering, lettering + 600)), "kiosk roots wear --kiosk-font");
assert.ok(css.indexOf(".kiosk-clock {") > lettering, ".kiosk-clock comes after the lettering rule");

// The summary hands the screen only the id, and so does the role check every screen makes (the gym screen too).
const kiosk = readFileSync(path.join(import.meta.dirname, "../src/routes/kiosk.ts"), "utf8");
assert.match(kiosk, /clockFont: await clockFont,/);
const screens = readFileSync(path.join(import.meta.dirname, "../src/routes/kioskWorkout.ts"), "utf8");
assert.match(screens, /clockFont: await getClockFont\(scope\.householdId\)/);

console.log("kiosk font tests passed");

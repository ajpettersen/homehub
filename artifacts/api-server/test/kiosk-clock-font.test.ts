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

// Bundled, never a CDN: every face is imported from the repo, each has its licence, and they stay small.
const fontDir = path.join(web, "src/assets/kiosk-fonts");
const imports = [...webList.matchAll(/from "@\/assets\/kiosk-fonts\/([a-z-]+)\.woff2\?url"/g)].map(match => match[1]);
assert.equal(imports.length, CLOCK_FONTS.length);
let total = 0;
for (const name of imports) {
  total += statSync(path.join(fontDir, `${name}.woff2`)).size;
  const licence = readdirSync(fontDir).find(file => file.endsWith("-OFL.txt") && name.startsWith(file.replace("-OFL.txt", "")));
  assert.ok(licence, `${name} has its OFL licence next to it`);
  assert.match(readFileSync(path.join(fontDir, licence), "utf8"), /SIL Open Font License, Version 1\.1/);
}
assert.ok(total < 120_000, `clock fonts stay small (${total} bytes)`);
assert.doesNotMatch(webList, /https?:\/\//, "no font is fetched from another host");

// The summary hands the screen only the id.
const kiosk = readFileSync(path.join(import.meta.dirname, "../src/routes/kiosk.ts"), "utf8");
assert.match(kiosk, /clockFont: await clockFont,/);

console.log("kiosk clock font tests passed");

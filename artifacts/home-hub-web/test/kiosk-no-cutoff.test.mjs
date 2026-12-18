// Nothing on the wall screen is cut off (owner, 2026-12-17): a new `truncate`,
// `line-clamp` or `text-ellipsis` in the wall screen's files fails here unless it
// is listed below with why. Readable text wraps and steps its type down
// (kioskTextFit.ts, useTextFit.ts), or gets smaller on one line and then wraps
// (FitText, FitBlock in KioskFitText.tsx). "…" is only a last resort after that.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const kiosk = join(web, "src/components/kiosk");
const files = [
  ...readdirSync(kiosk).filter(name => /\.tsx?$/.test(name)).map(name => join("src/components/kiosk", name)),
  "src/pages/Kiosk.tsx",
];

// How many lines with a cut-off each file may have, and why. Lower a count when you remove one.
const ALLOWED = {
  // Its own PR (#257) owns this view; listed in that PR's follow-ups.
  "src/components/kiosk/KioskMoney.tsx": { count: 21, why: "Kids → Money, changed by PR #257" },
  // FitText's own last resort, only with `oneLine` (a row whose height can't grow) at its smallest size.
  "src/components/kiosk/KioskFitText.tsx": { count: 1, why: "FitText oneLine: last resort at its smallest size" },
  // The calendar steps its type down to 15px and wraps first; "…" only for a title still too long (CLAUDE.md).
  "src/components/kiosk/KioskCalendar.tsx": { count: 4, why: "the week (after its type steps down), the portrait list and day sheet (past three lines), the no-calendar rows: last resort" },
  // Same: the School morning view's columns step down first; the date steps through its sizes first.
  "src/components/kiosk/KioskSchoolMorningView.tsx": { count: 2, why: "LINE_CLAMP and the date: last resort after stepping down" },
  "src/components/kiosk/KioskMealsTab.tsx": { count: 1, why: "CLAMP: the portrait week's rows (a row per day), last resort after the type steps down; the wide week uses FitBlock" },
  "src/components/kiosk/KioskTimeTile.tsx": { count: 1, why: "the time tile steps its type down first" },
  // planCamerasTile measures the names and picks lines and size before drawing.
  "src/components/kiosk/KioskHomeTiles.tsx": { count: 1, why: "cameras tile: planned to fit, last resort" },
  "src/components/kiosk/KioskCameraView.tsx": { count: 1, why: "camera picker: two lines, last resort" },
  // What Talk heard, echoed back while it answers: the person just said it.
  "src/components/kiosk/KioskVoice.tsx": { count: 2, why: "the words Talk heard (2 and 4 lines)" },
  // Secondary previews: a tap opens the whole text.
  "src/components/kiosk/KioskBabysitter.tsx": { count: 1, why: "a section's first-line preview; a tap opens all of it" },
  "src/components/kiosk/KioskSportsNews.tsx": { count: 1, why: "a headline's description under the whole headline" },
  // The old "now" strip shows nothing (HOME_NOW_SOURCES is empty); `truncate` there is overflow-hidden for a flex box.
  "src/components/kiosk/KioskHomeNow.tsx": { count: 3, why: "the empty now strip" },
  // The tab bar's fixed one-word labels, which fit; one agent at a time edits Kiosk.tsx.
  "src/pages/Kiosk.tsx": { count: 1, why: "tab bar labels" },
};

const CUT = /\b(truncate|line-clamp-\d|text-ellipsis)\b/;
const found = {};
for (const file of files) {
  const lines = readFileSync(join(web, file), "utf8").split("\n");
  let count = 0;
  lines.forEach(line => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments
    if (CUT.test(line)) count += 1;
  });
  if (count) found[file] = count;
}

const problems = [];
for (const [file, count] of Object.entries(found)) {
  const allowed = ALLOWED[file]?.count ?? 0;
  if (count > allowed) problems.push(`${file}: ${count} line(s) with a cut-off, ${allowed} allowed. Wrap the text or use FitText / FitBlock instead (see KioskFitText.tsx).`);
}
for (const [file, { count }] of Object.entries(ALLOWED)) {
  if ((found[file] ?? 0) < count) problems.push(`${file}: only ${found[file] ?? 0} now, ${count} allowed. Lower its count in this test.`);
}
assert.deepEqual(problems, [], problems.join("\n"));
console.log(`kiosk no cut-off: ok (${files.length} files)`);

// Every colour in the person palette must read: its text (dark or white,
// chosen in src/lib/personColors.ts) at 4.5:1 or better, and its "ink"
// (the colour as text on the page) at 4.5:1 on light and dark pages.
import assert from "node:assert/strict";
// Node 24 runs the TypeScript file as is (it only has erasable types).
const { PERSON_COLORS, contrast, textOn, inkFor, personVars, personStyle } = await import("../src/lib/personColors.ts");
{
  assert.ok(PERSON_COLORS.length >= 24, "plenty of choices");
  assert.equal(new Set(PERSON_COLORS.map(color => color.hex.toLowerCase())).size, PERSON_COLORS.length, "no repeats");
  for (const { hex, name } of PERSON_COLORS) {
    const text = textOn(hex);
    assert.ok(contrast(hex, text) >= 4.5, `${name} (${hex}) with ${text}: ${contrast(hex, text).toFixed(2)}`);
    assert.ok(contrast(inkFor(hex, "light"), "#FFFFFF") >= 4.5, `${name} ink on light`);
    assert.ok(contrast(inkFor(hex, "dark"), "#111827") >= 4.5, `${name} ink on dark`);
  }
  // Old or odd values still give something readable.
  for (const old of ["#E91E8C", "#607D8B"]) assert.ok(contrast(personStyle(old).backgroundColor, personStyle(old).color) >= 4.5, `legacy ${old}`);
  assert.deepEqual(personStyle("not a colour"), { backgroundColor: "#64748B", color: "#FFFFFF" });
  assert.ok(contrast("#ABCDEF", textOn("#ABCDEF")) >= 4.5);
  const vars = personVars(["#FACC15", "#1D4ED8"]);
  assert.equal(vars["--pc"], "#FACC15");
  assert.equal(vars["--pc-fg"], "#111827");
  assert.match(vars["--pc-stripes"], /^linear-gradient\(180deg, #FACC15 0% 50%, #1D4ED8 50% 100%\)$/);
  console.log(`person colour tests passed (${PERSON_COLORS.length} colours)`);
}

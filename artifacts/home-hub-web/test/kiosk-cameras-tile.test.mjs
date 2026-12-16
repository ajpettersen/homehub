// Home's Cameras tile never cuts a camera's name mid-word (src/components/kiosk/camerasTileFit.ts).
import assert from "node:assert/strict";
import { packCameraNames, planCamerasTile, wrapName } from "../src/components/kiosk/camerasTileFit.ts";

// A made-up measure: every character is half the font size wide.
const measure = (text, px) => text.length * px / 2;
const four = ["Front Door", "Driveway", "Cabin Lakeside Dock Camera", "Sport Court Upstairs"];
const eight = [...four, "Garage", "Back Yard", "Cabin Driveway", "Porch"];
const shownNames = plan => plan.lines.flat().filter(item => !/^\+\d+ more$/.test(item));

// Whole names only, in order, then "+N more".
{
  // 8 px a character: "Front Door · Driveway · +2 more" is 31 characters.
  assert.deepEqual(packCameraNames(four, 250, 1, measure), { lines: [["Front Door", "Driveway", "+2 more"]], hidden: 2 });
  assert.deepEqual(packCameraNames(four, 200, 1, measure), { lines: [["Front Door", "+3 more"]], hidden: 3 });
  // Two lines: the long name starts the second line rather than being split.
  assert.deepEqual(packCameraNames(four, 300, 2, measure), { lines: [["Front Door", "Driveway"], ["Cabin Lakeside Dock Camera", "+1 more"]], hidden: 1 });
  // "+N more" can start a line of its own (it is never dropped).
  assert.deepEqual(packCameraNames(four, 180, 2, measure), { lines: [["Front Door", "Driveway"], ["+2 more"]], hidden: 2 });
  for (const width of [120, 160, 200, 250, 300, 400]) for (const lines of [1, 2]) {
    const packed = packCameraNames(eight, width, lines, measure);
    if (!packed) continue;
    assert.ok(packed.lines.length <= lines);
    for (const line of packed.lines) assert.ok(measure(line.join(" · "), 16) <= width, `${line.join(" · ")} fits ${width}`);
    if (packed.hidden) assert.equal(packed.lines.at(-1).at(-1), `+${packed.hidden} more`);
  }
  // Nothing fits: null (the tile shows a count instead).
  assert.equal(packCameraNames(["Cabin Lakeside Dock Camera", "Porch"], 100, 1, measure), null);
}

// A name wider than a line is never placed.
{
  const packed = packCameraNames(four, 210, 2, measure);
  for (const line of packed.lines) assert.ok(measure(line.join(" · "), 16) <= 210 || line.length === 1);
  assert.ok(!packed.lines.flat().includes("Cabin Lakeside Dock Camera") || packed.lines.some(line => line.length === 1));
}

// Several cameras on a landscape row tile (102 px of words: two name lines under "Who's out there?").
{
  const wide = planCamerasTile({ names: four, size: "row", width: 600, height: 102, narrow: false, measure });
  assert.equal(wide.kind, "many");
  assert.deepEqual(shownNames(wide), four, "a wide tile shows every name");
  assert.equal(wide.hidden, 0);
  assert.ok(wide.pill, "and keeps the Look pill");

  const eightNames = planCamerasTile({ names: eight, size: "row", width: 330, height: 102, narrow: false, measure });
  assert.ok(eightNames.hidden > 0, "eight don't all fit");
  assert.deepEqual(shownNames(eightNames), eight.slice(0, eight.length - eightNames.hidden), "the first ones, whole, in order");
  assert.ok(eightNames.lines.length <= 2);

  // Compact row (54 px): one name line.
  const compact = planCamerasTile({ names: eight, size: "row", width: 330, height: 54, narrow: false, measure });
  assert.equal(compact.lines.length, 1);

  // Too narrow for one name plus "+N more": a count, never a cut name.
  const tiny = planCamerasTile({ names: ["Cabin Lakeside Dock Camera", "Sport Court Upstairs"], size: "row", width: 160, height: 54, narrow: true, measure });
  assert.deepEqual(tiny.lines, []);
  assert.equal(tiny.count, "2 cameras");
  const roomy = planCamerasTile({ names: ["Cabin Lakeside Dock Camera", "Sport Court Upstairs"], size: "row", width: 200, height: 54, narrow: true, measure });
  assert.equal(roomy.count, "2 cameras · tap to pick");
}

// The Look pill goes only when it costs a name.
{
  const keep = planCamerasTile({ names: ["Front Door", "Driveway"], size: "row", width: 400, height: 102, narrow: false, measure });
  assert.ok(keep.pill);
  const drop = planCamerasTile({ names: ["Cabin Lakeside Dock Camera", "Sport Court Upstairs"], size: "row", width: 330, height: 54, narrow: false, measure });
  assert.equal(drop.pill, false);
  assert.ok(drop.lines.length > 0, "dropping the pill made room for a name");
  const narrow = planCamerasTile({ names: ["Front Door", "Driveway"], size: "row", width: 400, height: 102, narrow: true, measure });
  assert.equal(narrow.pill, false, "a narrow tile never has it");
}

// One camera: one line, then two, then smaller, and "…" only as the last resort.
{
  const plain = planCamerasTile({ names: ["Front Door"], size: "row", width: 400, height: 102, narrow: false, measure });
  assert.deepEqual({ ...plain }, { kind: "one", font: "lg", pill: true, subtitle: true, lines: ["Front Door"], clamped: false });

  const twoLines = planCamerasTile({ names: ["Cabin Lakeside Dock Camera"], size: "row", width: 300, height: 102, narrow: false, measure });
  assert.equal(twoLines.font, "lg");
  assert.ok(twoLines.lines.length === 2 && !twoLines.clamped);
  assert.equal(twoLines.lines.join(" "), "Cabin Lakeside Dock Camera");

  // Compact (54 px): two big lines don't fit; the name keeps the room, the smaller size, no "…".
  const compact = planCamerasTile({ names: ["Cabin Lakeside Dock Camera"], size: "row", width: 200, height: 54, narrow: true, measure });
  assert.equal(compact.clamped, false);
  assert.equal(compact.lines.join(" "), "Cabin Lakeside Dock Camera");
  assert.ok(compact.lines.length * (compact.font === "lg" ? 28 : 24) + (compact.subtitle ? 24 : 0) <= 54);

  // Slim (portrait): one big line, else two smaller ones.
  const slim = planCamerasTile({ names: ["Cabin Lakeside Dock Camera"], size: "slim", width: 190, height: 64, narrow: false, measure });
  assert.equal(slim.font, "base");
  assert.equal(slim.lines.length, 2);

  // A short slim tile (68 px, 44 for words): two lines at the base size, closer together.
  const short = planCamerasTile({ names: ["Cabin Lakeside Dock Camera"], size: "slim", width: 190, height: 44, narrow: false, measure });
  assert.deepEqual([short.font, short.lines.length, short.clamped], ["tight", 2, false]);

  // Truly no room: the last line ends in "…", and every word is still there to truncate.
  const last = planCamerasTile({ names: ["Cabin Lakeside Dock Camera"], size: "slim", width: 60, height: 44, narrow: false, measure });
  assert.equal(last.clamped, true);
  assert.equal(last.lines.join(" "), "Cabin Lakeside Dock Camera");
  assert.ok(last.lines.length <= 2);
}

assert.deepEqual(wrapName("Sport Court Upstairs", 100, 16, measure), ["Sport Court", "Upstairs"]);
assert.equal(wrapName("Supercalifragilistic", 100, 16, measure), null);

console.log("kiosk-cameras-tile: ok");

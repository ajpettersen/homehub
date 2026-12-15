// Pictures for chores and rewards on the wall screen (lib/kidPictures.ts):
// guessed from the title by plain word rules, a parent's pick wins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROUTINE_ICONS } from "../src/lib/kidRoutines";
import { guessPicture, isPictureIcon, pictureFor, pictureTitleKey } from "../src/lib/kidPictures";

const chores: Array<[string, string]> = [
  ["Make your bed", "bed"],
  ["Pick up toys", "tidy"],
  ["Clean your room", "tidy"],
  ["Feed the dog", "pet"],
  ["Brush the dog", "pet"],
  ["Walk Max", "star"],
  ["Take out the trash", "trash"],
  ["Recycling to the curb", "trash"],
  ["Unload the dishwasher", "dishes"],
  ["Set the table", "dishes"],
  ["Help make dinner", "dinner"],
  ["Fold laundry", "laundry"],
  ["Put clothes in the hamper", "laundry"],
  ["Brush teeth", "toothbrush"],
  ["Read 20 minutes", "book"],
  ["Homework", "homework"],
  ["Piano practice", "practice"],
  ["Water the plants", "plant"],
  ["Shovel the driveway", "outside"],
  ["Rake leaves", "outside"],
  ["Pack your backpack", "backpack"],
  ["Vacuum the living room", "tidy"],
  ["Be kind to your sister", "hug"],
  ["Something new", "star"],
];
for (const [title, icon] of chores) assert.equal(guessPicture("chore", title), icon, `chore "${title}"`);

const rewards: Array<[string, string]> = [
  ["Pick Friday movie", "movie"],
  ["30 min screen time", "game"],
  ["Minecraft hour", "game"],
  ["Ice cream trip", "treat"],
  ["Pick dinner", "dinner"],
  ["Pizza night", "dinner"],
  ["Stay up 30 min late", "moon"],
  ["Trip to the zoo", "outside"],
  ["New Lego set", "gift"],
  ["$5 at Target", "gift"],
  ["Date with Dad", "hug"],
  ["Something special", "gift"],
];
for (const [title, icon] of rewards) assert.equal(guessPicture("reward", title), icon, `reward "${title}"`);

// Every guess is a picture the screen has.
for (const [title] of [...chores, ...rewards]) {
  assert.ok(isPictureIcon(guessPicture("chore", title)));
  assert.ok(isPictureIcon(guessPicture("reward", title)));
}
const webIcons = readFileSync(path.resolve("../home-hub-web/src/components/kiosk/routineIcons.ts"), "utf8");
for (const icon of ROUTINE_ICONS) assert.ok(webIcons.includes(`"${icon}":`), `web has a picture for ${icon}`);
assert.equal(isPictureIcon("https://example.com/x.png"), false, "no links");
assert.equal(isPictureIcon("<svg>"), false);

// Titles match loosely (case, spaces); a parent's pick wins over the guess.
assert.equal(pictureTitleKey("  Make   your Bed "), "make your bed");
const choices = new Map([["chore:make your bed", "star" as const]]);
assert.equal(pictureFor(choices, "chore", "Make your BED"), "star");
assert.equal(pictureFor(choices, "reward", "Make your bed"), guessPicture("reward", "Make your bed"), "a chore's pick isn't a reward's");
assert.equal(pictureFor(choices, "chore", "Feed the dog"), "pet");

console.log("kid pictures tests passed");

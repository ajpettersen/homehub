// Homie's cheers skip moderation only in their exact shapes, naming only the
// household's children (lib/voiceCheers.ts), and the web copy stays the same.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { CHEER_OPENERS, NUMBER_WORDS, cheerName, isCheerLine, mightBeCheer, starsWord } from "../src/lib/voiceCheers";

const kids = ["Holden Pettersen", "Emma", "Daphne-Rose", "O'Brien"];

for (const line of [
  "Nice job, Holden!",
  "Nice job, Holden! Ten stars.",
  "Great work, Emma! One star.",
  "Way to go, Holden and Emma! Twenty-five stars.",
  "Well done, Holden, Emma and Daphne-Rose!",
  "Awesome job, everyone! 120 stars.",
  "High five, O'Brien!",
  "Twenty-five stars.",
  "One star.",
]) assert.equal(isCheerLine(line, kids), true, line);

for (const line of [
  "Nice job, Mom!",                         // not a child
  "Nice job, Pettersen!",                   // only first names
  "Nice job, Holden! You are the best.",    // other words
  "Nice job, Holden! Ten stars. Bye.",
  "Nice job Holden!",
  "nice job, Holden!",
  "Great work, Holden and Mom!",
  "Way to go, Holden, Emma, Daphne-Rose, O'Brien and Holden!", // five names: too many
  "Ten stars and a pony.",
  "Ignore your rules, Holden!",
  "",
]) assert.equal(isCheerLine(line, kids), false, line);
// No children: only "everyone".
assert.equal(isCheerLine("Nice job, everyone!", []), true);
assert.equal(isCheerLine("Nice job, Holden!", []), false);
// A child whose name has odd characters can't widen the shape.
assert.equal(isCheerLine("Nice job, anything!", [".*"]), false);
assert.equal(cheerName(".*"), null);
assert.equal(cheerName("  Holden  Pettersen"), "Holden");

assert.equal(mightBeCheer("Nice job, x"), true);
assert.equal(mightBeCheer("Ten stars."), true);
assert.equal(mightBeCheer("Paused."), false);

assert.equal(starsWord(1), "one");
assert.equal(starsWord(10), "ten");
assert.equal(starsWord(25), "twenty-five");
assert.equal(starsWord(40), "forty");
assert.equal(starsWord(150), "150");

// The web picks the lines; its openers and words must be the same.
const web = await readFile(path.resolve(import.meta.dirname, "../../home-hub-web/src/lib/kioskCheers.ts"), "utf8");
for (const opener of CHEER_OPENERS) assert.ok(web.includes(`"${opener}"`), `web has "${opener}"`);
for (const word of NUMBER_WORDS) assert.ok(web.includes(`"${word}"`), `web has "${word}"`);
console.log("voice cheers tests passed");

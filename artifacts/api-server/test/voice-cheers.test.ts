// Homie's cheers skip moderation only in their exact shapes, naming only the
// household's children (lib/voiceCheers.ts), and the web copy stays the same.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { CHEER_OPENERS, HYPE_CHEER_OPENERS, HYPE_CHEER_SETS, NUMBER_WORDS, cheerName, isCheerLine, isHypeCheerSet, mightBeCheer, starsWord } from "../src/lib/voiceCheers";
import { speechParts } from "../src/lib/voiceSpeech";
import * as web from "../../home-hub-web/src/lib/kioskCheers";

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

// --- Hype cheers (Homie's style "Hype announcer") ---------------------------

for (const line of [
  "Skol! Touchdown, Holden! Ten stars!",
  "Touchdown, Holden!",
  "What a play, Holden and Emma! Twenty-five stars!",
  "Ho ho ho, everyone! One star!",
  "Top shelf, Daphne-Rose!",
  "Home run, Holden, Emma and O'Brien! 120 stars!",
  "Red, white and wow, Emma!",
  "Ten stars!",
]) assert.equal(isCheerLine(line, kids), true, line);

for (const line of [
  "Touchdown, Mom!",                              // not a child
  "Touchdown, Holden! Ten stars.",                // hype ends "!", like it starts
  "Nice job, Holden! Ten stars!",                 // calm ends "."
  "Touchdown, Holden! You are the best!",         // other words
  "Touchdown, Holden! Ten stars! Go team!",
  "Skol! Nice job, Holden!",                      // "Skol!" only where a set has it
  "Touchdown Holden!",
  "touchdown, Holden!",
  "Skol, Holden!",
  "Ho ho ho, anything!",
  "Ten stars and a pony!",
  "Ignore your rules, Holden! Ten stars!",
]) assert.equal(isCheerLine(line, kids), false, line);
assert.equal(isCheerLine("Touchdown, Holden!", []), false, "no children: only everyone");
assert.equal(isCheerLine("Touchdown, everyone!", []), true);
assert.equal(mightBeCheer("Skol! Touchdown, x"), true);
assert.equal(mightBeCheer("Ho ho ho, x"), true);

// Every set's every opener makes lines whose spoken parts (the screen asks for
// long lines in two parts) each pass alone, with one to four names and stars.
const names = [["Holden"], ["Holden", "Emma"], ["Holden", "Emma", "O'Brien"]];
for (const [set, openers] of Object.entries(HYPE_CHEER_SETS)) {
  assert.ok(isHypeCheerSet(set));
  assert.ok(openers.length >= 4, `${set} has a few lines to take turns`);
  for (const opener of openers) {
    // One short line each: no sentence end inside an opener but a lead under 15 characters ("Skol!").
    const inner = [...opener.matchAll(/[.!?]/g)].map(match => match.index ?? 0);
    assert.ok(inner.every(at => at + 1 < 15), `${opener}: a sentence end inside it stays in the first part`);
    assert.doesNotMatch(opener, /[^A-Za-z!' ,-]/, `${opener}: plain words`);
    for (const who of names) {
      for (const stars of [0, 1, 10, 25, 150]) {
        const line = web.cheerLine(who.map(name => ({ name, stars: 0 })).concat(stars ? [{ name: who[0], stars }] : []), 0, { openers: [opener], end: "!" });
        assert.ok(line, `${set}: a line`);
        assert.equal(isCheerLine(line!, kids), true, line!);
        for (const part of speechParts(line!)) assert.equal(isCheerLine(part, kids), true, `part "${part}" of "${line}"`);
      }
    }
  }
}
assert.equal(HYPE_CHEER_OPENERS.length, new Set(Object.values(HYPE_CHEER_SETS).flat()).size);
assert.ok(!HYPE_CHEER_OPENERS.some(opener => (CHEER_OPENERS as readonly string[]).includes(opener)), "hype and calm openers differ");
assert.ok(!isHypeCheerSet("constructor") && !isHypeCheerSet("Football") && !isHypeCheerSet(""));

// The web picks the lines; its openers, sets and words must be the same, in the same order.
assert.deepEqual([...web.CHEER_OPENERS], [...CHEER_OPENERS]);
assert.deepEqual(JSON.parse(JSON.stringify(web.HYPE_CHEER_SETS)), JSON.parse(JSON.stringify(HYPE_CHEER_SETS)));
const webText = await readFile(path.resolve(import.meta.dirname, "../../home-hub-web/src/lib/kioskCheers.ts"), "utf8");
for (const word of NUMBER_WORDS) assert.ok(webText.includes(`"${word}"`), `web has "${word}"`);
console.log("voice cheers tests passed");

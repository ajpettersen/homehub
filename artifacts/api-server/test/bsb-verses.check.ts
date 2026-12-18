// Checks every verse the wall screen can show (lib/kioskVerses.ts, lib/kioskVerseSeasons.ts) word for word against
// the Berean Standard Bible's official text file. Not part of the ordinary tests, since it needs the file (4 MB):
//   curl -o /tmp/bsb/bsb.txt https://bereanbible.com/bsb.txt      (linked from https://berean.bible/downloads.htm)
//   BSB_TXT=/tmp/bsb/bsb.txt pnpm --filter @workspace/api-server run check:bsb-verses
// The file is one verse a line, "Book C:V<tab>text", after three header lines; a range ("Galatians 5:22-23") is its
// verses joined with one space, which is how the lists were made. Prints references only, never a verse's words.
import { readFileSync } from "node:fs";
import { VERSES, type Verse } from "../src/lib/kioskVerses";
import { DAY_VERSES, SEASON_VERSES } from "../src/lib/kioskVerseSeasons";

const file = process.env.BSB_TXT;
if (!file) {
  console.error("Set BSB_TXT to a copy of https://bereanbible.com/bsb.txt (see the top of this file).");
  process.exit(1);
}

const bible = new Map<string, string>();
for (const line of readFileSync(file, "utf8").replace(/^﻿/, "").split(/\r?\n/)) {
  const match = /^((?:[1-3] )?[A-Z][A-Za-z]+(?: of [A-Z][a-z]+)?) (\d+):(\d+)\t(.*)$/.exec(line);
  if (match) bible.set(`${match[1]} ${match[2]}:${match[3]}`, match[4]);
}
if (bible.size !== 31_102) {
  console.error(`Expected the BSB's 31,102 verses in ${file}, found ${bible.size}.`);
  process.exit(1);
}

const all: Array<[where: string, verse: Verse]> = [
  ...VERSES.map((verse): [string, Verse] => ["general", verse]),
  ...Object.entries(DAY_VERSES).map(([day, verse]): [string, Verse] => [day, verse]),
  ...Object.entries(SEASON_VERSES).flatMap(([pool, verses]) => verses.map((verse): [string, Verse] => [pool, verse])),
];
const wrong: string[] = [];
for (const [where, [reference, text]] of all) {
  const [, chapter, from, to] = /^(.+ \d+):(\d+)(?:-(\d+))?$/.exec(reference) ?? [];
  const parts: string[] = [];
  for (let verse = Number(from); chapter && verse <= Number(to ?? from); verse++) {
    const words = bible.get(`${chapter}:${verse}`);
    if (words === undefined) { parts.length = 0; break; }
    parts.push(words);
  }
  if (!parts.length) wrong.push(`${reference} (${where}): not in the file`);
  else if (parts.join(" ") !== text) wrong.push(`${reference} (${where}): words differ from the file`);
}

if (wrong.length) {
  console.error(wrong.join("\n"));
  process.exit(1);
}
console.log(`All ${all.length} verses match the BSB word for word (${VERSES.length} general, ` +
  `${Object.keys(DAY_VERSES).length} days, ${all.length - VERSES.length - Object.keys(DAY_VERSES).length} in season pools).`);

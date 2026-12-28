import { CORRECTIONS, GROANS, THINKING } from "./kioskNewsBits.ts";
import { HYPE_SCRIPTS, hypeSentences, networkLine, HYPE_LINE_MAX } from "./kioskGameHype.ts";
import { NEWS_FIXED_LINES, newsOpening } from "./kioskNewsShow.ts";

// ── The shows' fixed lines ──────────────────────────────────────────────────
//
// The lines of the family news and the pregame show whose sound the wall
// tablet may keep for weeks (lib/kioskLineStore.ts), so it isn't bought again
// after every deploy. An explicit list, never a guess from the words: only
// whole lines written in this repo that say nothing about this household, plus
// the opening with the family's network name in it.
//
// Not here, on purpose:
// - any line with a gap that is filled in (a name, an event, the weather, a
//   meal, a chore, a team, a date), and anything supplied or sent in;
// - the news's own lines that say something about the day even without a gap
//   ("There is no school today!", "Nothing else is on the family calendar");
// - jokes, trivia, stories, interviews, challenges and Bo's forecasts: each
//   list is walked whole before anything returns, which takes longer than a
//   line is kept, so keeping one would never save anything.
//
// test/kiosk-line-store.test.mjs checks every line of many shows against it.

/** The runs of whole sentences a script can be cut into (hypeLines), without the ones that name the team. */
function scriptLines(script: string): string[] {
  const sentences = hypeSentences(script);
  const lines: string[] = [];
  for (let from = 0; from < sentences.length; from++) {
    let line = "";
    for (let to = from; to < sentences.length && !/[{}]/.test(sentences[to]!); to++) {
      line = line ? `${line} ${sentences[to]}` : sentences[to]!;
      if (line.length > HYPE_LINE_MAX && to > from) break;
      lines.push(line);
    }
  }
  return lines;
}

const FIXED: ReadonlySet<string> = new Set([
  ...NEWS_FIXED_LINES,
  ...CORRECTIONS,
  ...[...GROANS, ...THINKING].map(([, text]) => text),
  // The Vikings' closing chant.
  "Skol!",
  ...Object.values(HYPE_SCRIPTS).flat().flatMap(scriptLines),
].filter(line => !/[{}]/.test(line)));

/** Every fixed line, for the test and the savings simulation. */
export function showFixedLines(): readonly string[] {
  return [...FIXED];
}

/** Whether this exact line is one of ours to keep; `familyName` is the summary's, for the network's opening line. */
export function isShowFixedLine(text: string, familyName?: string | null): boolean {
  if (FIXED.has(text)) return true;
  const name = familyName?.trim() || undefined;
  return text === networkLine(name, "Sports") || text === newsOpening(name);
}

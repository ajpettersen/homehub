import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeClock, stopKeywordLines, STOP_THRESHOLD, normalizeWakeName, wakeKeywordLine, wakeNameAdvice, wakePieces, wakeSpellings, wakeTuning, WAKE_SENSITIVITY_EAGER } from "../src/lib/wakeWord";

test("splits words the way the model's own tokenizer does", () => {
  // Reference splits shipped with the gigaspeech keyword model (keywords.txt, test_keywords.txt).
  const expected: Record<string, string> = {
    "HELLO WORLD": "▁HE LL O ▁WORLD",
    "HI GOOGLE": "▁HI ▁GO O G LE",
    "HEY SIRI": "▁HE Y ▁S I RI",
    "ALEXA": "▁A LE X A",
    "LOVE AND PEACE": "▁LOVE ▁AND ▁P E A CE",
    "LIGHT UP": "▁ L IGHT ▁UP",
    "LOVELY CHILD": "▁LOVE LY ▁CHI L D",
    "FOREVER": "▁FOR E VER",
  };
  for (const [text, pieces] of Object.entries(expected)) assert.equal(wakePieces(text)?.join(" "), pieces, text);
});

test("any typed name becomes pieces, case and hyphens ignored", () => {
  assert.deepEqual(wakePieces("hey-siri"), wakePieces("HEY SIRI"));
  assert.ok(wakePieces("Hey Homie"));
  assert.ok(wakePieces("Jarvis"));
  assert.equal(wakePieces("héllo"), null);
});

test("cleans up and limits wake names", () => {
  assert.equal(normalizeWakeName("  Hey   Homie "), "Hey Homie");
  assert.equal(normalizeWakeName("O’Malley"), "O'Malley");
  assert.equal(normalizeWakeName("ab"), null);
  assert.equal(normalizeWakeName("a".repeat(33)), null);
  assert.equal(normalizeWakeName("hey 123"), null);
  assert.equal(normalizeWakeName("one two three four five"), null);
  assert.equal(normalizeWakeName("hey <script>"), null);
  assert.equal(normalizeWakeName("hey\nyou"), "hey you");
  assert.equal(normalizeWakeName(42), null);
});

test("keyword lines carry the tuning and a safe label", () => {
  const lines = (wakeKeywordLine("Hey Homie", 5) ?? "").split("\n");
  // The name's own split first, then sound-alike spellings, all the same wake.
  assert.equal(lines[0], "▁HE Y ▁HO M I E :1 #0.16 @HEY_HOMIE");
  assert.ok(lines.includes("▁HE Y ▁HOME Y :1 #0.16 @HEY_HOMIE"));
  assert.ok(lines.length <= 6);
  for (const line of lines) assert.match(line, /^(▁?[A-Z']+ )+:1 #0\.\d+ @HEY_HOMIE$/);
  // No spelling is a bare "▁" or drops a word.
  for (const line of lines) assert.equal(line.split(" ").filter(piece => piece.startsWith("▁")).length, 2);
  assert.deepEqual(wakeSpellings("Jarvis")?.[0], wakePieces("Jarvis"));
  // At 1–10 a boost above 1 made the model miss more (dev/wake-eval.mjs), so it stays 1.
  assert.equal(wakeTuning(10).boost, 1);
  // More sensitive = lower threshold.
  assert.ok(wakeTuning(10).threshold < wakeTuning(1).threshold);
  assert.ok(wakeTuning(10).threshold > 0);
  // 1–10 change only the threshold.
  for (let s = 1; s <= 10; s++) assert.deepEqual({ ...wakeTuning(s), threshold: 0 }, { threshold: 0, boost: 1, lift: 1, paths: 8 });
  // 11, "Eager": the levers that measured better (wider search, boost 2, quiet-speech lift).
  assert.deepEqual(wakeTuning(WAKE_SENSITIVITY_EAGER), { threshold: 0.05, boost: 2, lift: 3, paths: 32 });
  assert.deepEqual(wakeTuning(99), wakeTuning(WAKE_SENSITIVITY_EAGER));
  assert.match(wakeKeywordLine("Hey Homie", WAKE_SENSITIVITY_EAGER)!.split("\n")[0], / :2 #0\.05 @HEY_HOMIE$/);
  // What the worker accepts.
  for (let s = 1; s <= WAKE_SENSITIVITY_EAGER; s++) {
    const { lift, paths } = wakeTuning(s);
    assert.ok(lift >= 1 && lift <= 16 && Number.isInteger(paths) && paths >= 4 && paths <= 32);
  }
});

test("advice on names", () => {
  assert.equal(wakeNameAdvice("Hey Homie").length, 0);
  assert.ok(wakeNameAdvice("Bob").length > 0);
  assert.ok(wakeNameAdvice("hey mom").some(line => /Everyday/.test(line)));
});

test("clock times", () => {
  assert.equal(normalizeClock("22:30"), "22:30");
  assert.equal(normalizeClock("7:30"), null);
  assert.equal(normalizeClock("24:00"), null);
});

test("the ringing-timer stop lines carry only the STOP label and the fixed threshold", () => {
  const lines = stopKeywordLines().split("\n");
  assert.ok(lines.length >= 2);
  for (const line of lines) assert.match(line, new RegExp(` :1 #${STOP_THRESHOLD} @STOP_1$`));
  assert.ok(lines.some(line => line.startsWith("▁ST O P ")));
  // A wake name's own lines never use the STOP label, so a stop is never a wake.
  assert.ok(!(wakeKeywordLine("Stop", 5) ?? "").includes("@STOP_1"));
});

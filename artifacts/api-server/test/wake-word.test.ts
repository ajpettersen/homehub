import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeClock, normalizeWakeName, wakeKeywordLine, wakeNameAdvice, wakePieces, wakeTuning } from "../src/lib/wakeWord";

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

test("keyword line carries the tuning and a safe label", () => {
  const line = wakeKeywordLine("Hey Homie", 5);
  assert.match(line ?? "", /^▁HE Y ▁HO\S* .*:\d(\.\d+)? #0\.\d+ @HEY_HOMIE$/);
  assert.ok(!(wakeKeywordLine("Hey Homie", 5) ?? "").includes("\n"));
  // More sensitive = lower threshold.
  assert.ok(wakeTuning(10).threshold < wakeTuning(1).threshold);
  assert.ok(wakeTuning(10).threshold > 0);
  assert.deepEqual(wakeTuning(99), wakeTuning(10));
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

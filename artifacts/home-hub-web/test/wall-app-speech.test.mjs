// Homie's voice on the tablet itself: the messages the page and the wall
// screen app trade (src/lib/wallAppSpeech.ts; TabletSpeech.java is the app's
// side), the copy of the server's own-line shapes, and the rule in
// src/lib/kioskAudio.ts that a voice the server didn't make never says a line
// the server hasn't cleared.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_SPEECH_HELLO, APP_SPEECH_STOP, parseAppSpeech, speakMessage, speechRate, tabletText } from "../src/lib/wallAppSpeech.ts";
import { isOwnLine } from "../src/lib/kioskOwnLines.ts";

// --- Messages to the app ---
assert.equal(APP_SPEECH_HELLO, "tts:hello");
assert.equal(APP_SPEECH_STOP, "tts:stop");
assert.equal(speakMessage("h1", 1.1, "Timer set for 10 minutes."), "tts:speak:h1:1.1:Timer set for 10 minutes.");
assert.equal(speakMessage("h2", 0.95, "Step 1. Preheat the oven to 350."), "tts:speak:h2:0.95:Step 1. Preheat the oven to 350.");
assert.equal(speakMessage("h3", 1, "It's 5:30 PM."), "tts:speak:h3:1:It's 5:30 PM.", "colons in the words are fine: the text is last");
assert.equal(speakMessage("h4", 1, "  "), null, "nothing to say");
assert.equal(speakMessage("bad id", 1, "Hi"), null);
assert.equal(speakMessage("h5", 1, "x".repeat(501)), null, "the app takes 500 characters at most");
assert.equal(speakMessage("h6", 1, `${"x".repeat(499)}\n`), `tts:speak:h6:1:${"x".repeat(499)}`);
// Markup can't reach the engine (some read SSML), nor control characters or line separators.
assert.equal(tabletText("<speak>Hi</speak>\u0000\u2028there"), "speak Hi /speak there");
// Zero-width and other format characters (Cf) are dropped, as the server's clipForSpeech and the app do.
assert.equal(tabletText("fl\u200Bag\u00AD th\u2060is\uFEFF a\u202Eb\u200Dc o\u{E0041}k"), "flag this abc ok");
// Rates the app accepts: 0.5 to 2, at most two decimals, never "1e-7" or "NaN".
assert.equal(speechRate(1.1), "1.1");
assert.equal(speechRate(0.95), "0.95");
assert.equal(speechRate(3), "2");
assert.equal(speechRate(0.1), "0.5");
assert.equal(speechRate(Number.NaN), "1");
assert.equal(speechRate(1.104), "1.1");
for (const rate of [0.5, 0.75, 0.95, 1, 1.1, 1.25, 1.333, 2]) assert.match(speechRate(rate), /^[0-2](\.\d{1,2})?$/);

// --- Events from the app ---
assert.deepEqual(parseAppSpeech("tts:ready:com.google.android.tts:1"), { kind: "ready", engine: "com.google.android.tts", voice: true });
assert.deepEqual(parseAppSpeech("tts:ready:none:0"), { kind: "ready", engine: "none", voice: false });
assert.deepEqual(parseAppSpeech("tts:start:h1"), { kind: "start", id: "h1" });
assert.deepEqual(parseAppSpeech("tts:done:h1"), { kind: "done", id: "h1" });
assert.deepEqual(parseAppSpeech("tts:error:h1:not_ready"), { kind: "error", id: "h1", code: "not_ready" });
for (const bad of [null, 42, "", "tts:", "tts:ready", "tts:ready:x:2", "tts:ready:a b:1", "tts:start", "tts:start:a b",
  "tts:done:h1:x", "tts:error:h1", "tts:error:h1:Not Ready", "battery:{}", "warn:113", "night:on:8", `tts:done:${"a".repeat(25)}`]) {
  assert.equal(parseAppSpeech(bad), null, String(bad));
}

// --- The server's own wording, copied for the screen: must stay identical ---
{
  const shapes = source => source.slice(source.indexOf("const DURATION"));
  const server = readFileSync(new URL("../../api-server/src/lib/voiceOwnLines.ts", import.meta.url), "utf8");
  const here = readFileSync(new URL("../src/lib/kioskOwnLines.ts", import.meta.url), "utf8");
  assert.equal(shapes(here), shapes(server), "src/lib/kioskOwnLines.ts must match api-server lib/voiceOwnLines.ts from `const DURATION` on");
  assert.equal(isOwnLine("Paused."), true);
  assert.equal(isOwnLine("Timer set for 10 minutes."), true);
  assert.equal(isOwnLine("Pasta timer set for 10 minutes."), false, "a label is household text");
  assert.equal(isOwnLine("Holden, take your library book."), false);
}

// --- kioskAudio: no device voice without the server's say-so ---
{
  const audio = readFileSync(new URL("../src/lib/kioskAudio.ts", import.meta.url), "utf8");
  const count = (text, word) => text.split(word).length - 1;
  // The browser's speechSynthesis and the app's voice are reached only through sayOnDevice.
  assert.equal(count(audio, "speakWithDevice("), 2, "defined once, called once (in sayOnDevice)");
  assert.equal(count(audio, "sayOnTablet("), 1, "called once (in sayOnDevice)");
  const speakNow = audio.slice(audio.indexOf("async function speakNow("), audio.indexOf("\n}\n", audio.indexOf("async function speakNow(")));
  const calls = [...speakNow.matchAll(/sayOnDevice\(line/g)].map(match => match.index);
  assert.ok(calls.length >= 4);
  for (const at of calls) {
    const statement = speakNow.slice(speakNow.lastIndexOf("\n", speakNow.lastIndexOf("\n", at) - 1), at);
    const guarded = /clearedForDevice\(line\)|clearedText\(line\.parts\[i\]\)/.test(statement);
    assert.ok(guarded, `a device voice in speakNow must be cleared first: …${statement.trim().slice(-120)}`);
  }
  // A part the server refused is never handed to a device voice.
  assert.match(speakNow, /outcome === "failed" && !streams\[i\]\.refused &&/);
  assert.match(audio, /part\.refused = response\.status === 422;/);
  // Recipe steps are checked like everything else; only the alarm preview's fixed line isn't.
  assert.match(audio, /if \(!fixed && deviceVoiceAvailable\(\)\) line\.pieceChecks = parts\.map\(clearedText\);/);
  assert.match(audio, /export function speakOnDevice\(text: string, owner: string \| null = null\): Promise<void> \{\n  return queueOnDevice\(text, owner, false\);/);
  assert.deepEqual([...audio.matchAll(/queueOnDevice\(([^)]*), true\)/g)].map(match => match[1]), ['"Your timer is done.", "alarm-preview"']);
  // Each line asks the server at most once, and only its own wording skips the ask.
  assert.match(audio, /line\.cleared = clearedText\(clipForSpeech\(line\.text\)\)/);
  const clearedText = audio.slice(audio.indexOf("function clearedText("), audio.indexOf("\n}\n", audio.indexOf("function clearedText(")));
  // (Not on the gym screen, whose routes say no fixed wording: lib/kioskSpeechRoutes.ts.)
  assert.match(clearedText, /if \(speechRoutes\(\)\.ownLinesFree && isOwnLine\(text\)\) return Promise\.resolve\(true\);/);
  assert.match(clearedText, /if \(ok\) \{/, "only a pass is remembered");
  // A refused or unanswered check is a no.
  assert.match(audio, /if \(!response\.ok\) return false;/);
  // Stopping the screen's speech stops the app's voice too.
  assert.match(audio, /if \(current\.onTablet\) stopTablet\(\);/);
}

console.log("wall app speech tests passed");

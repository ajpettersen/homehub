// The screen's copies of lines it already said (src/lib/kioskSpeechMemory.ts).
import assert from "node:assert/strict";
import { MEMORY_MAX_CHARS, noteSpeechVoice, rememberSpeech, rememberedSpeech, resetSpeechMemory, speechMemorySize } from "../src/lib/kioskSpeechMemory.ts";

const sound = (seconds) => [new Float32Array(Math.round(24_000 * seconds))];

resetSpeechMemory();
rememberSpeech("Paused.", "marin", sound(0.6), 0);
assert.ok(rememberedSpeech("Paused.", 1_000), "kept");
assert.equal(rememberedSpeech("Playing.", 1_000), null, "never said");

// No voice named by the server: not kept.
rememberSpeech("Skipping.", null, sound(0.6), 0);
assert.equal(rememberedSpeech("Skipping.", 1_000), null);

// Long lines aren't kept.
const long = "x".repeat(MEMORY_MAX_CHARS + 1);
rememberSpeech(long, "marin", sound(3), 0);
assert.equal(rememberedSpeech(long, 1_000), null);

// A line in another voice drops everything kept in the old one.
noteSpeechVoice("cedar");
assert.equal(rememberedSpeech("Paused.", 1_000), null, "voice changed");
rememberSpeech("Paused.", "cedar", sound(0.6), 0);
assert.ok(rememberedSpeech("Paused.", 1_000));
rememberSpeech("Playing.", "marin", sound(0.6), 0);
assert.equal(rememberedSpeech("Paused.", 1_000), null, "a line kept in another voice clears the rest");

// Kept an hour at most.
resetSpeechMemory();
rememberSpeech("Paused.", "marin", sound(0.6), 0);
assert.equal(rememberedSpeech("Paused.", 61 * 60 * 1000), null, "too old");

// Bounded: at most 40 lines, oldest unused first.
resetSpeechMemory();
for (let i = 0; i < 50; i++) rememberSpeech(`Volume ${i}.`, "marin", sound(0.5), 0);
assert.equal(speechMemorySize().lines, 40);
assert.equal(rememberedSpeech("Volume 0.", 0), null);
assert.ok(rememberedSpeech("Volume 49.", 0));
assert.ok(speechMemorySize().samples <= 24_000 * 80);

console.log("kiosk speech memory: ok");

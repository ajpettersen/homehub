// The screen's copies of lines it already said (src/lib/kioskSpeechMemory.ts).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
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

// Homie's style: the server names the sound as voice+style ("marin+hype"), so a
// calm line kept on the screen is never played in hype, or the other way round.
resetSpeechMemory();
rememberSpeech("Paused.", "marin", sound(0.6), 0);
noteSpeechVoice("marin+hype");
assert.equal(rememberedSpeech("Paused.", 1_000), null, "calm copy dropped in hype");
rememberSpeech("Paused.", "marin+hype", sound(0.6), 0);
assert.ok(rememberedSpeech("Paused.", 1_000));
rememberSpeech("Playing.", "marin", sound(0.6), 0);
assert.equal(rememberedSpeech("Paused.", 1_000), null, "back to calm drops the hype copies");

// The minute's /api/kiosk/voice/speech answer (lib/kioskSpeechStyle.ts) drops them at once,
// before any new line comes back from the server.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { kioskCheerSets, kioskSpeechStyle, noteSpeechChoice, resetSpeechStyle } = await import("../src/lib/kioskSpeechStyle.ts");
resetSpeechMemory();
resetSpeechStyle();
noteSpeechChoice({ tablet: false, style: "calm", sound: "marin" });
rememberSpeech("Paused.", "marin", sound(0.6), 0);
assert.equal(kioskSpeechStyle(), "calm");
noteSpeechChoice({ tablet: false, style: "hype", sound: "marin+hype", cheers: ["football-skol", "hockey", "nope", 3] });
assert.equal(kioskSpeechStyle(), "hype");
assert.deepEqual([...kioskCheerSets()], ["football-skol", "hockey"], "unknown set ids are dropped");
assert.equal(rememberedSpeech("Paused.", 1_000), null, "switching to hype forgets the calm copy at once");
// An answer without a style (an older server, or a failed read) changes nothing.
noteSpeechChoice({ tablet: false });
assert.equal(kioskSpeechStyle(), "hype");
noteSpeechChoice({ style: "calm", sound: "marin", cheers: ["hockey"] });
assert.equal(kioskSpeechStyle(), "calm");
assert.deepEqual([...kioskCheerSets()], [], "calm has no hype sets");
// Only a plain voice name (and style) is taken as a sound.
rememberSpeech("Paused.", "marin", sound(0.6), 0);
noteSpeechChoice({ style: "calm", sound: "<b>x</b>" });
assert.ok(rememberedSpeech("Paused.", 1_000), "an odd sound name is ignored");

console.log("kiosk speech memory: ok");

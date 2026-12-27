// The wall screen speaking with the tablet's own voice, end to end in Node:
// the real src/lib/kioskAudio.ts, deviceSpeech.ts and wallAppBridge.ts, a
// fake wall screen app on the other end of a real MessageChannel (it answers
// as TabletVoice.java does) and a fake server. What it proves:
// - with "Tablet's own voice" chosen, every line goes to the app and the
//   server makes no audio (no /speak-stream);
// - the server's own wording is said at once, anything else only after the
//   server cleared it (/speak-check), and a refused line is said by no voice;
// - recipe steps are read as shown, slower;
// - stopping speech stops the app; the screen counts as talking until the
//   app says the line is done, plus the echo tail;
// - without the choice, a line the OpenAI voice can't play falls back to the
//   tablet only once cleared.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// "@/lib/x" → src/lib/x.ts, as Vite resolves it.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

// --- A browser-ish page inside the wall screen app ---
const listeners = new Map();
const on = (type, handler) => listeners.set(type, [...(listeners.get(type) ?? []), handler]);
globalThis.window = globalThis;
globalThis.addEventListener = on;
globalThis.location = { search: "?app=wall" };
globalThis.document = { visibilityState: "visible", addEventListener: () => undefined };

// --- The server ---
let tabletChosen = true;
const asked = [];
globalThis.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null;
  asked.push({ url: String(url), text: body?.text, body });
  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  // Asked with the screen's time zone (hype cheers' seasonal sets go by its date).
  if (String(url).startsWith("/api/kiosk/voice/speech?timezone=")) return json(200, { tablet: tabletChosen, style: "calm", sound: "marin" });
  if (url === "/api/kiosk/voice/speak-check") {
    await new Promise(resolve => setTimeout(resolve, 5));
    return /flagme/.test(body.text) ? json(422, { ok: false }) : json(200, { ok: true });
  }
  if (url === "/api/kiosk/voice/speak-stream") {
    // Moderation said no (or couldn't check): 422. "refuseme" is refused here only, never by
    // /speak-check, so a test can tell the part's own refusal from the device check.
    if (/flagme|refuseme/.test(body.text)) return json(422, { error: "That line can't be spoken in this voice." });
    return json(502, { error: "Couldn't make that voice just now." });
  }
  return json(404, {});
};

// --- The app (TabletVoice.java's answers) ---
const said = [];
const app = new MessageChannel();
let stops = 0;
let holdDone = false;
let pendingDone = null;
app.port1.onmessage = ({ data }) => {
  if (data === "tts:hello") return app.port1.postMessage("tts:ready:com.google.android.tts:1");
  if (data === "tts:stop") {
    stops++;
    if (pendingDone) {
      app.port1.postMessage(`tts:error:${pendingDone}:stopped`);
      pendingDone = null;
    }
    return;
  }
  const match = /^tts:speak:([A-Za-z0-9_-]+):([0-9.]+):(.*)$/.exec(data);
  if (!match) return;
  const [, id, rate, text] = match;
  said.push({ text, rate });
  app.port1.postMessage(`tts:start:${id}`);
  if (holdDone) pendingDone = id;
  else setTimeout(() => app.port1.postMessage(`tts:done:${id}`), 20);
};

const { startWallAppBridge } = await import("../src/lib/wallAppBridge.ts");
startWallAppBridge();
// The app offers its end of the channel once the page has loaded.
for (const handler of listeners.get("message") ?? []) handler({ data: "homehub-wall", ports: [app.port2], source: null });

const audio = await import("../src/lib/kioskAudio.ts");
const device = await import("../src/lib/deviceSpeech.ts");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, what) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await wait(5);
  }
  assert.fail(`timed out waiting for ${what}`);
};

// The page says hello on the channel; the app answers ready; the screen then asks what Settings chose.
await until(() => device.tabletVoiceInUse(), "the tablet voice to be ready and chosen");
assert.equal(audio.kioskSpeakAhead(), "check", "the server only checks replies ahead, makes no audio");

// The server's own wording: straight to the tablet, nothing asked.
asked.length = 0;
await audio.speak("Paused.");
assert.deepEqual(said.at(-1), { text: "Paused.", rate: "1.1" });
assert.deepEqual(asked, [], "own wording needs no check and no audio");

// Household words: cleared by the server first, then said whole.
await audio.speak("Holden, take your library book. The bus comes in ten minutes, so put on your coat.");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-check"]);
assert.equal(said.at(-1).text, "Holden, take your library book. The bus comes in ten minutes, so put on your coat.");

// Refused: no voice says it, and nothing falls back to the OpenAI voice either.
const before = said.length;
asked.length = 0;
await audio.speak("please flagme now");
assert.equal(said.length, before, "a refused line is never said");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-check"]);

// Recipe steps: the household's (or an AI's) words, so checked like everything else, then read unhurried.
asked.length = 0;
await audio.speakOnDevice("Step 1. Preheat the oven to 350.", "cooking");
assert.deepEqual(said.at(-1), { text: "Step 1. Preheat the oven to 350.", rate: "0.95" });
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-check"]);
// Read again: the screen remembers the server cleared it, so no second check (or slot).
asked.length = 0;
await audio.speakOnDevice("Step 1. Preheat the oven to 350.", "cooking");
assert.equal(said.at(-1).text, "Step 1. Preheat the oven to 350.");
assert.deepEqual(asked, []);
// A step the server refuses isn't read.
let before2 = said.length;
await audio.speakOnDevice("Step 2. flagme the onions.", "cooking");
assert.equal(said.length, before2, "a refused step is never read");
// A long step goes in pieces the server checks whole (at most 450 characters each), in order.
const longStep = `Step 3. ${"Stir the sauce gently and keep the heat low. ".repeat(14)}Serve warm.`;
asked.length = 0;
before2 = said.length;
await audio.speakOnDevice(longStep, "cooking");
const pieces = said.slice(before2).map(item => item.text);
assert.ok(pieces.length >= 2, "split into pieces");
assert.ok(pieces.every(piece => piece.length <= 450));
assert.equal(pieces.join(" "), longStep.replace(/\s+/g, " ").trim(), "every word read, once, in order");
assert.deepEqual(asked.map(item => item.text), pieces, "each piece checked exactly as it's said");

// While the app talks the screen is "making sound" (the wake listener ignores it), and
// knows what it's saying (a line with the wake name can't wake it); stop reaches the app.
holdDone = true;
const talking = audio.speak("Okay.");
await until(() => said.at(-1)?.text === "Okay.", "the app to start the line");
assert.equal(audio.kioskMakingSound(), true);
assert.equal(audio.kioskSpeakingText(), "Okay.");
audio.stopSpeaking();
await talking;
await until(() => stops >= 1, "the app to be told to stop");
assert.equal(audio.kioskSpeakingText(), null);
assert.equal(audio.kioskMakingSound(), true, "the room's echo still counts for a moment");
await wait(750);
assert.equal(audio.kioskMakingSound(), false);
holdDone = false;

// Settings back on an OpenAI voice: the server's voice first, and the screen's backup voice
// (the tablet's, here) says only what the server cleared.
tabletChosen = false;
await device.readSpeechChoice();
assert.equal(device.tabletVoiceInUse(), false);
// Sound locked (no AudioContext yet): nothing to play the server's voice, so only check ahead.
assert.equal(audio.kioskSpeakAhead(), "check");
asked.length = 0;
let count = said.length;
await audio.speak("please flagme again");
assert.equal(said.length, count, "the backup voice never says a refused line");
await audio.speak("Dinner is tacos.");
assert.equal(said.at(-1).text, "Dinner is tacos.");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-check", "/api/kiosk/voice/speak-check"]);

// Sound on: the OpenAI voice is asked for first; it fails here, so the tablet says it once cleared.
globalThis.AudioContext = class { state = "running"; currentTime = 0; resume() { return Promise.resolve(); } };
assert.equal(audio.kioskSpeakAhead(), true);
asked.length = 0;
count = said.length;
await audio.speak("please flagme once more");
assert.equal(said.length, count, "refused: not by the OpenAI voice, not by the tablet");
await audio.speak("Soccer practice is at four.");
assert.equal(said.at(-1).text, "Soccer practice is at four.");
assert.deepEqual(asked.map(item => item.url), [
  "/api/kiosk/voice/speak-stream",
  "/api/kiosk/voice/speak-stream", "/api/kiosk/voice/speak-check",
], "a refused line isn't even offered to the device check; a failed one is");

// One part refused by /speak-stream, the other failed: the device says only the failed
// part (once that part itself is cleared), never the refused one, though /speak-check
// would have passed it.
asked.length = 0;
count = said.length;
const twoParts = "Here is the first sentence of it. And refuseme is in the second part here.";
const [firstPart, secondPart] = audio.speechParts(twoParts);
assert.ok(firstPart && secondPart && secondPart.includes("refuseme"));
await audio.speak(twoParts);
assert.deepEqual(said.slice(count).map(item => item.text), [firstPart]);
assert.deepEqual(asked.filter(item => item.url === "/api/kiosk/voice/speak-check").map(item => item.text), [firstPart], "only the failed part is checked, on its own");

// A supplied pregame show (speak's `role`): the screen asks for each line whole, by role, never by voice.
asked.length = 0;
const showLine = "What a day for football. The whole kitchen is ready to cheer for this one.";
assert.equal(audio.speechParts(showLine).length, 2, "an ordinary line would go in two parts");
await audio.speak(showLine, "hype", undefined, { purpose: "hype", role: "host" });
await audio.speak(showLine, "hype", undefined, { purpose: "hype", role: "cohost" });
assert.deepEqual(asked.filter(item => item.url.endsWith("speak-stream")).map(item => item.body), [
  { text: showLine, hype: true, role: "host" }, { text: showLine, hype: true, role: "cohost" },
]);
// With "Tablet's own voice" chosen, Homie is the tablet and the co-host is still the server's voice, so they differ.
tabletChosen = true;
await device.readSpeechChoice();
assert.equal(device.tabletVoiceInUse(), true);
asked.length = 0;
count = said.length;
await audio.speak("I have the snacks, partner.", "hype", undefined, { purpose: "hype", role: "host", prefetch: true });
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-check"], "the host: checked, then the tablet");
assert.equal(said.length, count + 1);
asked.length = 0;
await audio.speak("And I have the pompoms.", "hype", undefined, { purpose: "hype", role: "cohost", prefetch: true });
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-stream", "/api/kiosk/voice/speak-check"], "the co-host: the server's voice; it failed here, so the tablet, once cleared");
assert.equal(said.at(-1).text, "And I have the pompoms.");
count = said.length;
await audio.speak("refuseme, partner.", "hype", undefined, { purpose: "hype", role: "cohost", prefetch: true });
assert.equal(said.length, count, "a co-host line the server refused is said by no voice");

app.port1.close();
console.log("kiosk tablet voice tests passed");
process.exit(0);

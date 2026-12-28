// The gym screen's voice (the little Homie, AJ 2026-12-24), in Node:
// - lib/gymCheers.ts: a kid finishing is one line in the kitchen's cheer
//   shapes, batched, 15 s apart (a cheer in the gap waits for it rather than
//   being dropped), never over other sound, 30 a day;
// - lib/kioskSpeechRoutes.ts with the real kioskAudio.ts and deviceSpeech.ts:
//   on the gym screen every ask goes to /api/kiosk/gym/voice/* (never the
//   kitchen's), its own choice and style are read, and no line is said by a
//   device voice without the gym's check (not even the server's fixed
//   wording, which the kitchen says at once); switching back to the kitchen
//   forgets what the gym cleared and chose.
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

const cheers = await import("../src/lib/gymCheers.ts");
const { CHEERS_A_DAY, CHEER_BATCH_MS, CHEER_WAIT_MS } = await import("../src/lib/kioskCheers.ts");

// ---------------------------------------------------------------------------
// The queue, on a fake clock.
function harness({ style = "calm", sets = [] } = {}) {
  let now = Date.UTC(2026, 11, 24, 16, 0, 0);
  let timers = [];
  const state = { said: [], log: null, busy: false, muted: false, style, sets, today: "2026-12-24" };
  const queue = cheers.gymCheers({
    now: () => now,
    today: () => state.today,
    muted: () => state.muted,
    busy: () => state.busy,
    style: () => state.style,
    sets: () => state.sets,
    readLog: () => state.log,
    writeLog: value => { state.log = value; },
    say: line => state.said.push({ line, at: now }),
    setTimer: (fn, ms) => { const timer = { fn, at: now + ms }; timers.push(timer); return timer; },
    clearTimer: handle => { timers = timers.filter(timer => timer !== handle); },
  });
  /** Moves the clock on by `ms`, running each timer as its time comes. */
  const advance = ms => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      now = next.at;
      next.fn();
    }
    now = end;
  };
  return { queue, state, advance, at: () => now, pending: () => timers.length };
}

{
  // One kid: said after the batch wait, in the calm shapes.
  const { queue, state, advance } = harness();
  queue.add({ name: "Holden", stars: 1 });
  advance(CHEER_BATCH_MS - 1);
  assert.deepEqual(state.said, [], "waits for others finishing at the same time");
  advance(1);
  assert.deepEqual(state.said.map(item => item.line), ["Nice job, Holden! One star."]);
  // Two kids within the batch wait: one line, the stars added up.
  queue.add({ name: "Daphne", stars: 1 });
  advance(1_000);
  queue.add({ name: "Brody Pettersen", stars: 2 });
  advance(60_000);
  assert.equal(state.said.at(-1).line, "Great work, Daphne and Brody! Three stars.");
}
{
  // A second kid finishing 5 s after the first was said hears their own, once the 15 s gap is over.
  const { queue, state, advance } = harness();
  queue.add({ name: "Holden", stars: 1 });
  advance(CHEER_BATCH_MS);
  const firstAt = state.said[0].at;
  advance(5_000);
  queue.add({ name: "Daphne", stars: 1 });
  advance(2_000);
  // A third joins while the second waits for the gap.
  queue.add({ name: "Brody", stars: 1 });
  advance(30_000);
  assert.deepEqual(state.said.map(item => item.line), ["Nice job, Holden! One star.", "Great work, Daphne and Brody! Two stars."]);
  assert.equal(state.said[1].at - firstAt, cheers.GYM_CHEER_GAP_MS, "said the moment the gap is over");
  assert.ok(cheers.GYM_CHEER_GAP_MS < 60_000 && cheers.GYM_CHEER_GAP_MS >= 10_000);
}
{
  // Never over other sound: waits, then gives up after CHEER_WAIT_MS.
  const { queue, state, advance, pending } = harness();
  state.busy = true;
  queue.add({ name: "Holden", stars: 1 });
  advance(CHEER_BATCH_MS + 3_000);
  assert.deepEqual(state.said, []);
  state.busy = false;
  advance(500);
  assert.equal(state.said.length, 1, "said once the sound is over");
  state.busy = true;
  advance(cheers.GYM_CHEER_GAP_MS);
  queue.add({ name: "Daphne", stars: 1 });
  advance(CHEER_BATCH_MS + CHEER_WAIT_MS + 1_000);
  state.busy = false;
  advance(60_000);
  assert.equal(state.said.length, 1, "a cheer much later is dropped");
  assert.equal(pending(), 0);
}
{
  // Quiet hours or sound still locked: dropped at once, nothing waits.
  const { queue, state, advance, pending } = harness();
  state.muted = true;
  queue.add({ name: "Holden", stars: 1 });
  assert.equal(pending(), 0);
  advance(60_000);
  assert.deepEqual(state.said, []);
}
{
  // 30 a day per screen, then none until tomorrow; the log is the gym's own.
  const { queue, state, advance } = harness();
  for (let i = 0; i < CHEERS_A_DAY + 3; i++) {
    queue.add({ name: "Holden", stars: 1 });
    advance(cheers.GYM_CHEER_GAP_MS + CHEER_BATCH_MS);
  }
  assert.equal(state.said.length, CHEERS_A_DAY);
  assert.equal(JSON.parse(state.log).count, CHEERS_A_DAY);
  state.today = "2026-12-25";
  queue.add({ name: "Holden", stars: 1 });
  advance(CHEER_BATCH_MS);
  assert.equal(state.said.length, CHEERS_A_DAY + 1, "a new day starts again");
  assert.equal(cheers.GYM_CHEER_LOG_KEY, "homehub.gym.cheers", "not the kitchen's homehub.kiosk.cheers");
  assert.equal(cheers.gymCheerDueAt(JSON.parse(state.log), "2026-12-25", 0), Math.max(CHEER_BATCH_MS, JSON.parse(state.log).lastAt + cheers.GYM_CHEER_GAP_MS));
  assert.equal(cheers.gymCheerDueAt({ day: "2026-12-25", count: CHEERS_A_DAY, lastAt: 0 }, "2026-12-25", 0), null);
  assert.equal(cheers.gymCheerDueAt(null, "2026-12-25", 1_000), 1_000 + CHEER_BATCH_MS);
}
{
  // Hype style: the season's sets, ending "!". Stopping drops what's waiting.
  const { queue, state, advance, pending } = harness({ style: "hype", sets: ["hockey"] });
  queue.add({ name: "Holden", stars: 1 });
  advance(CHEER_BATCH_MS);
  assert.equal(state.said[0].line, "Goal, Holden! One star!");
  queue.add({ name: "Daphne", stars: 1 });
  queue.stop();
  assert.equal(pending(), 0);
  advance(60_000);
  assert.equal(state.said.length, 1);
}

{
  // A kid finishing (lib/gymKids.ts onKidFinished) becomes one cheer: first name only, once a day per kid and workout.
  let day = "2026-12-24";
  const got = [];
  const listen = cheers.finishCheerer(() => day, event => got.push(event));
  listen({ name: "Holden Pettersen", stars: 5, workout: "Hockey legs", kidColor: null, from: null });
  listen({ name: "Holden", stars: 0, workout: "Hockey legs" });
  listen({ name: "holden", stars: 5, workout: "hockey legs " });
  listen({ name: "Holden", stars: 2, workout: "Stretch" });
  listen({ name: "Daphne", stars: 1, workout: "Hockey legs" });
  listen({ name: "<b>", stars: 1, workout: "Hockey legs" });
  assert.deepEqual(got, [{ name: "Holden", stars: 5 }, { name: "Holden", stars: 2 }, { name: "Daphne", stars: 1 }]);
  day = "2026-12-25";
  listen({ name: "Holden", stars: 5, workout: "Hockey legs" });
  assert.equal(got.length, 4, "tomorrow again");
  // From the finish, the line is said 2.5 s later, while the 3.5 s congratulations card is still up.
  const { CONGRATS_MS } = await import("../src/lib/gymKids.ts");
  assert.ok(CHEER_BATCH_MS < CONGRATS_MS);
}

{
  // A cartoon character's line (lib/gymCharacters.ts) goes in place of that kid's cheer, never beside it.
  const { queue, state, advance, pending } = harness();
  let shown = 0;
  const come = () => { shown++; };
  assert.equal(queue.instead("Leo", come), false, "no cheer waiting: nothing extra is said");
  queue.add({ name: "Leo", stars: 1 });
  advance(300);
  assert.equal(queue.instead("Mia", come), false, "someone else's");
  assert.equal(queue.instead("Leo", come), true);
  assert.equal(pending(), 0);
  assert.equal(JSON.parse(state.log).count, 1, "it's one of the day's 30");
  advance(60_000);
  assert.deepEqual([shown, state.said.length], [1, 0], "one line for one finish");
  assert.equal(queue.instead("Leo", come), false, "not twice");

  // Another kid's cheer that was waiting is still said, once the gap is over.
  queue.add({ name: "Leo", stars: 1 });
  queue.add({ name: "Mia", stars: 1 });
  assert.equal(queue.instead("Leo", come), true);
  const before = state.said.length;
  advance(cheers.GYM_CHEER_GAP_MS - 1);
  assert.equal(state.said.length, before, "15 s apart, like any two");
  advance(1);
  assert.match(state.said.at(-1).line, /, Mia!/);

  // Inside the gap, over other sound, or after the day's 30: refused, and the cheer goes on as usual.
  queue.add({ name: "Will", stars: 1 });
  advance(100);
  assert.equal(queue.instead("Will", come), false, "a cheer a moment ago");
  advance(cheers.GYM_CHEER_GAP_MS);
  assert.match(state.said.at(-1).line, /, Will!/);
  advance(60_000);
  state.busy = true;
  queue.add({ name: "Will", stars: 1 });
  assert.equal(queue.instead("Will", come), false, "other sound");
  state.busy = false;
  state.muted = true;
  assert.equal(queue.instead("Will", come), false, "quiet hours, or sound still locked");
  state.muted = false;
  state.log = JSON.stringify({ ...JSON.parse(state.log), count: CHEERS_A_DAY });
  assert.equal(queue.instead("Will", come), false, "the day's 30 are said");
  queue.stop();
}
{
  // All three at once: in place of every cheer waiting.
  const { queue, state, advance, pending } = harness();
  queue.add({ name: "Leo", stars: 1 });
  queue.add({ name: "Mia", stars: 1 });
  assert.equal(queue.instead("all", () => undefined), true);
  assert.equal(pending(), 0);
  advance(60_000);
  assert.deepEqual(state.said, []);
  assert.equal(queue.instead("all", () => undefined), false);
}

// ---------------------------------------------------------------------------
// Speech on the gym screen, end to end with a fake app and a fake server.
let gymTablet = true;
const asked = [];
const bodies = [];
const CHEER = /^(Nice job|Great work|Way to go|Well done|Awesome job|High five|Goal), (Holden|Daphne)!( One star[.!])?$/;
globalThis.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null;
  asked.push({ url: String(url), text: body?.text });
  if (body) bodies.push(body);
  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  if (String(url).startsWith("/api/kiosk/voice/speech?timezone=")) return json(200, { tablet: true, style: "calm", sound: "marin" });
  if (String(url).startsWith("/api/kiosk/gym/voice/speech?timezone=")) {
    return json(200, gymTablet ? { tablet: true, style: "hype", sound: "cedar+hype", cheers: ["hockey"] } : { tablet: false, style: "calm", sound: "cedar" });
  }
  if (url === "/api/kiosk/voice/speak-check") return json(200, { ok: true });
  // The gym's check: cheers only (api-server routes/kioskGymSpeech.ts).
  if (url === "/api/kiosk/gym/voice/speak-check") return CHEER.test(body.text) ? json(200, { ok: true }) : json(422, { ok: false });
  if (url === "/api/kiosk/gym/voice/speak-stream") {
    if (!CHEER.test(body.text)) return json(422, { error: "The gym screen only says congratulations." });
    return json(502, { error: "Couldn't make that voice just now." });
  }
  return json(404, {});
};

const said = [];
const app = new MessageChannel();
app.port1.onmessage = ({ data }) => {
  if (data === "tts:hello") return app.port1.postMessage("tts:ready:com.google.android.tts:1");
  const match = /^tts:speak:([A-Za-z0-9_-]+):([0-9.]+):(.*)$/.exec(data);
  if (!match) return;
  const [, id, , text] = match;
  said.push(text);
  app.port1.postMessage(`tts:start:${id}`);
  setTimeout(() => app.port1.postMessage(`tts:done:${id}`), 10);
};

const { startWallAppBridge } = await import("../src/lib/wallAppBridge.ts");
startWallAppBridge();
for (const handler of listeners.get("message") ?? []) handler({ data: "homehub-wall", ports: [app.port2], source: null });

const routes = await import("../src/lib/kioskSpeechRoutes.ts");
const audio = await import("../src/lib/kioskAudio.ts");
const device = await import("../src/lib/deviceSpeech.ts");
const style = await import("../src/lib/kioskSpeechStyle.ts");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, what) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await wait(5);
  }
  assert.fail(`timed out waiting for ${what}`);
};

// The kitchen first (the default): its choice, and its own wording said at once.
await until(() => device.tabletVoiceInUse(), "the kitchen's tablet voice");
assert.equal(routes.speechRoutes(), routes.KITCHEN_SPEECH);
await audio.speak("Paused.");
assert.equal(said.at(-1), "Paused.");

// The gym screen opens: its own choice and style, asked of its own route at once.
asked.length = 0;
routes.setSpeechRoutes(routes.GYM_SPEECH);
await until(() => style.kioskSpeechStyle() === "hype", "the gym's style");
assert.deepEqual(style.kioskCheerSets(), ["hockey"]);
assert.ok(asked.some(item => item.url.startsWith("/api/kiosk/gym/voice/speech?timezone=")));
assert.equal(device.tabletVoiceInUse(), true);

// Nothing but a cheer is said there, not even the server's fixed wording; the gym's check decides.
let before = said.length;
asked.length = 0;
await audio.speak("Paused.");
assert.equal(said.length, before, "the gym says no fixed wording");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/gym/voice/speak-check"]);
asked.length = 0;
await audio.speak("Goal, Holden! One star!");
assert.equal(said.at(-1), "Goal, Holden! One star!");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/gym/voice/speak-check"]);
// Said again: remembered as cleared, no second check.
asked.length = 0;
await audio.speak("Goal, Holden! One star!");
assert.deepEqual(asked, []);

// The gym on an OpenAI voice with sound on: the gym's stream is asked; it fails here, so the
// tablet says the cheer only once the gym's check cleared it (a fresh line, never asked before).
gymTablet = false;
await device.readSpeechChoice();
assert.equal(device.tabletVoiceInUse(), false);
globalThis.AudioContext = class { state = "running"; currentTime = 0; resume() { return Promise.resolve(); } };
asked.length = 0;
await audio.speak("Way to go, Daphne!");
assert.equal(said.at(-1), "Way to go, Daphne!");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/gym/voice/speak-stream", "/api/kiosk/gym/voice/speak-check"]);
before = said.length;
asked.length = 0;
await audio.speak("Hello there, everyone.");
assert.equal(said.length, before, "refused by the gym's stream: no voice says it");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/gym/voice/speak-stream"]);
assert.ok(asked.every(item => !item.url.startsWith("/api/kiosk/voice/")));

// A character's line: asked whole, as its words alone (never a voice or a role), with "Tablet's own voice" too.
gymTablet = true;
await device.readSpeechChoice();
bodies.length = 0;
asked.length = 0;
const LINE = "Wow, Leo! I cheered so loud, my pencil fell off the desk!";
await audio.speak(LINE, "gym-character", undefined, { role: "host" });
assert.deepEqual(asked.map(item => [item.url, item.text]), [["/api/kiosk/gym/voice/speak-stream", LINE]], "refused by this fake: no voice says it");
assert.deepEqual(bodies.map(body => Object.keys(body)), [["text"]]);
gymTablet = false;
await device.readSpeechChoice();

// Back to the kitchen: its choice again (calm until its answer), and what the gym cleared isn't kept.
delete globalThis.AudioContext;
asked.length = 0;
routes.setSpeechRoutes(routes.KITCHEN_SPEECH);
assert.equal(style.kioskSpeechStyle(), "calm");
await until(() => device.tabletVoiceInUse(), "the kitchen's tablet voice again");
assert.ok(asked.some(item => item.url.startsWith("/api/kiosk/voice/speech?timezone=")));
asked.length = 0;
await audio.speak("Paused.");
assert.equal(said.at(-1), "Paused.", "the kitchen's own wording, at once");
assert.deepEqual(asked, []);
await audio.speak("Goal, Holden! One star!");
assert.deepEqual(asked.map(item => item.url), ["/api/kiosk/voice/speak-check"], "asked again, of the kitchen");

app.port1.close();
console.log("kiosk gym voice tests passed");
process.exit(0);

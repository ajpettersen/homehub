// Saved cartoon shows (lib/savedShowRules.ts): the screen may only name lines, everything else it sends is refused;
// the sound made small stays close to the original on the page's own reader; tokens, limits, and what the shared page may load.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SHOW_CUES, createLimit, encodeAdpcm, newShareToken, parsePlayedShow, shareTokenHash, shareUntil, showLineId, trimQuiet } from "../src/lib/savedShowRules";
import { WATCH_HEADERS, setWatchHeaders } from "../src/lib/watchPage";
import { cutClips, decodeAdpcm } from "../../home-hub-web/src/lib/showReplay.ts";
import { GAME_SOUND_MS } from "../../home-hub-web/src/lib/kioskGameSounds.ts";

const now = Date.parse("2027-01-11T13:00:00Z");
const id = (n: number) => n.toString(16).padStart(32, "0");
const good = () => ({
  kind: "news", ms: 60_000, jumps: [100], cues: [{ name: "news-open", at: 0, ms: 3000 }],
  lines: [{ ids: [id(1)], who: "host", lineup: true, at: 3000, ms: 2000 }, { ids: [id(2), id(3)], who: "all", at: 6000, ms: 4000 }],
});
assert.deepEqual(parsePlayedShow(good(), now), { ...good(), team: null, startsAt: null });
// Words, sound, links or markup sent along are never carried on.
const extra = parsePlayedShow({ ...good(), familyName: "<b>x</b>", font: "x", lines: good().lines.map(line => ({ ...line, text: "<script>", audio: "AAAA", url: "https://example.com" })), cues: [{ ...good().cues[0], src: "https://example.com" }] }, now);
assert.deepEqual(extra, { ...good(), team: null, startsAt: null });
const bad: Array<[string, unknown]> = [
  ["nothing", null], ["text", "x"], ["list", []], ["kind", { ...good(), kind: "movie" }], ["too short", { ...good(), ms: 4000 }], ["too long", { ...good(), ms: 3_600_000 }],
  ["one line", { ...good(), lines: good().lines.slice(1) }], ["81 lines", { ...good(), lines: Array(81).fill(good().lines[0]) }],
  ["a made-up name", { ...good(), lines: [good().lines[0], { ...good().lines[1], ids: ["Hello there"] }] }],
  ["capitals", { ...good(), lines: [good().lines[0], { ...good().lines[1], ids: ["A".repeat(32)] }] }],
  ["no names", { ...good(), lines: [good().lines[0], { ...good().lines[1], ids: [] }] }],
  ["four names", { ...good(), lines: [good().lines[0], { ...good().lines[1], ids: [1, 2, 3, 4].map(id) }] }],
  ["who", { ...good(), lines: [good().lines[0], { ...good().lines[1], who: "narrator" }] }],
  ["backwards", { ...good(), lines: [...good().lines].reverse() }], ["a fraction", { ...good(), lines: [good().lines[0], { ...good().lines[1], at: 6000.5 }] }],
  ["past its end", { ...good(), lines: [good().lines[0], { ...good().lines[1], at: 61_000 }] }], ["null line", { ...good(), lines: [null, good().lines[0]] }],
  ["cue", { ...good(), cues: [{ name: "https://example.com/a.mp3", at: 0, ms: 1 }] }], ["prototype cue", { ...good(), cues: [{ name: "constructor", at: 0, ms: 1 }] }],
  ["jump", { ...good(), jumps: ["1"] }], ["31 jumps", { ...good(), jumps: Array(31).fill(1) }], ["game with no team", { ...good(), kind: "game", startsAt: new Date(now).toISOString() }],
  ["yesterday's game", { ...good(), kind: "game", team: "Wolves", startsAt: new Date(now - 86_400_000).toISOString() }],
];
for (const [why, body] of bad) assert.equal(parsePlayedShow(body, now), null, why);
assert.equal(parsePlayedShow({ ...good(), kind: "game", team: "Wolves", startsAt: new Date(now + 60_000).toISOString() }, now)?.team, "Wolves");
assert.deepEqual([...SHOW_CUES].sort(), [...Object.keys(GAME_SOUND_MS), "claps"].filter(name => (SHOW_CUES as readonly string[]).includes(name)).sort(), "every cue is one the page can make");

// A line's name is the household's, the voice's and the words' alone.
const name = showLineId("s", 1, "coral+booth-host", "Hello.");
assert.match(name, /^[0-9a-f]{32}$/);
assert.equal(new Set([name, showLineId("t", 1, "coral+booth-host", "Hello."), showLineId("s", 2, "coral+booth-host", "Hello."), showLineId("s", 1, "cedar+booth-cohost", "Hello."), showLineId("s", 1, "coral+booth-host", "Hello!")]).size, 5);

// Sound: a voice-like mix, half a second of quiet at each end.
{
  const rate = 24_000;
  const voice = Array.from({ length: rate * 2 }, (_, i) => {
    const t = i / rate;
    const swell = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
    return 9000 * swell * (Math.sin(2 * Math.PI * 180 * t) + 0.5 * Math.sin(2 * Math.PI * 900 * t) + 0.25 * Math.sin(2 * Math.PI * 2600 * t)) / 1.75;
  });
  const pcm = Buffer.alloc((rate * 3) * 2);
  voice.forEach((sample, i) => pcm.writeInt16LE(Math.round(sample), (i + rate / 2) * 2));
  const words = trimQuiet(pcm);
  assert.ok(Math.abs(words.length / 2 - rate * 2.1) < rate * 0.06, "the quiet at its ends is gone but for 50 ms");
  const { audio, samples } = encodeAdpcm(words);
  assert.equal(audio.length, Math.ceil(samples / 2), "4 bits a sample: a quarter");
  const back = decodeAdpcm(audio, samples);
  let signal = 0; let noise = 0;
  for (let i = 0; i < samples; i++) { const was = words.readInt16LE(i * 2) / 32768; signal += was * was; noise += (was - back[i]) ** 2; }
  const db = 10 * Math.log10(signal / noise);
  assert.ok(db > 20, `${db.toFixed(1)} dB of signal over noise`);
  assert.equal(trimQuiet(Buffer.alloc(4800)).length, 0);
  const odd = encodeAdpcm(words.subarray(0, 6));
  assert.deepEqual(cutClips(Buffer.concat([odd.audio, audio]), [3, 0, samples]).map(clip => clip?.length ?? 0), [3, 0, samples]);
  console.log(`sound: ${db.toFixed(1)} dB, ${(audio.length / (samples / rate) / 1000).toFixed(0)} KB a second`);
}

// Links.
const token = newShareToken();
assert.match(token, /^[A-Za-z0-9_-]{43}$/);
assert.notEqual(newShareToken(), token);
assert.match(shareTokenHash(token)!, /^[0-9a-f]{64}$/);
for (const wrong of [undefined, null, "", 7, [token], token + "A", token.slice(1), `${token.slice(0, 42)}/`]) assert.equal(shareTokenHash(wrong), null);
const made = new Date("2027-01-01T00:00:00Z");
assert.equal(shareUntil(made, made).toISOString(), "2027-01-08T00:00:00.000Z");
assert.equal(shareUntil(made, new Date("2027-01-12T00:00:00Z")).toISOString(), "2027-01-15T00:00:00.000Z", "never past the show itself");
const limit = createLimit(2, 1000);
assert.deepEqual([limit("a", 0), limit("a", 1), limit("a", 2), limit("b", 2), limit("a", 1001)], [true, true, false, true, true]);

// The page a link opens.
{
  const set: Record<string, string> = {};
  setWatchHeaders({ setHeader: (name: string, value: string) => { set[name] = value; } } as never);
  assert.deepEqual(set, WATCH_HEADERS);
  assert.match(readFileSync("src/app.ts", "utf8"), /watch\.html`\)\) \{\s+setWatchHeaders\(res\);/, "the static files send them too, for an odd spelling of the address");
}
const policy = WATCH_HEADERS["Content-Security-Policy"];
assert.match(policy, /default-src 'none'/);
assert.match(policy, /frame-ancestors 'none'/);
assert.doesNotMatch(policy, /unsafe|https?:|\*|data:|blob:/);
assert.equal(WATCH_HEADERS["Referrer-Policy"], "no-referrer");
assert.match(WATCH_HEADERS["Cache-Control"], /no-store/);
assert.match(WATCH_HEADERS["X-Robots-Tag"], /noindex/);

// Nothing here makes or buys speech, and nothing logs what was said, who, or a link.
const source = (file: string) => readFileSync(path.resolve(process.cwd(), "src", file), "utf8");
for (const file of ["lib/savedShows.ts", "lib/savedShowRules.ts", "routes/savedShows.ts", "routes/sharedShow.ts", "routes/kioskShows.ts", "lib/watchPage.ts"]) {
  const text = source(file);
  assert.doesNotMatch(text, /from "[^"]*(voiceSpeech|openai|moderation|voiceAi)[^"]*"/i, `${file} can't make speech`);
  for (const [, logged] of text.matchAll(/log\.(?:info|warn|error)\((\{[^}]*\})/g)) assert.doesNotMatch(logged, /text|name:|team|token|hash|\burl\b|familyName|\berr\b(?! as )/, `${file}: ${logged}`);
}
assert.match(source("routes/sharedShow.ts"), /req\.body/);
assert.doesNotMatch(source("routes/sharedShow.ts"), /req\.(params|query|url)/, "a token never comes in an address");
console.log("saved shows rules passed");

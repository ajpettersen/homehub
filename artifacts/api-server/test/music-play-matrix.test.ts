// "Play X" should just work: a replayed set of requests against a fake Sonos and a
// scripted Spotify, one per way playing used to fail, each checking that HomeHub
// recovers on its own where it can, and otherwise says a plain reason with what to do.
import assert from "node:assert/strict";
import { resetSpotifyLimit } from "../src/lib/spotifyLimit";
import { PLAY_RETRY, forgetMusicCache, getMusicState, runMusicCommand } from "../src/lib/kioskMusic";
import { pickBestResult } from "../src/lib/musicSearch";
import { forgetSonosCache, getSonosState } from "../src/lib/kioskSonos";
import { SpotifyError, problemMessage, type SpotifyTokenStore } from "../src/lib/spotifyClient";
import type { SonosTokenStore } from "../src/lib/sonosClient";
import { personalSpeakerReply, playsInHouse, runMusicInRooms, voiceMusicProblem, type MusicLinks } from "../src/lib/voicePlaces";
// @ts-expect-error plain JS test helper
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, startFakeSonos } from "./fake-sonos.mjs";

PLAY_RETRY.gapMs = 1;
let failures = 0;
async function test(name: string, run: () => unknown) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures++;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}

// ── a scripted Spotify ─────────────────────────────────────────────────────────
type Answer = () => Response;
const ok204: Answer = () => new Response(null, { status: 204 });
const noDevice: Answer = () => Response.json({ error: { status: 404, message: "Player command failed: No active device found", reason: "NO_ACTIVE_DEVICE" } }, { status: 404 });
const premium: Answer = () => Response.json({ error: { status: 403, message: "Player command failed: Premium required", reason: "PREMIUM_REQUIRED" } }, { status: 403 });
const busy: Answer = () => Response.json({ error: { status: 503, message: "Service unavailable" } }, { status: 503 });
const slowDown: Answer = () => new Response(JSON.stringify({ error: { status: 429, message: "API rate limit exceeded" } }), { status: 429, headers: { "Retry-After": "2" } });

/** Answers in order per path (the last one repeats); every call is recorded. */
let script: Record<string, Answer[]> = {};
const calls: string[] = [];
const devices = [{ id: "sp-sport", name: "Sport Court", type: "Speaker", is_active: false, volume_percent: 30 }];
const original = globalThis.fetch;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/^\/v1/, "");
  const key = `${init?.method ?? "GET"} ${path}`;
  calls.push(`${key}${parsed.search}`);
  const queue = script[key];
  if (queue?.length) return (queue.length > 1 ? queue.shift()! : queue[0])();
  if (key === "GET /me/player/devices") return Response.json({ devices });
  if (key === "GET /me/player") return new Response(null, { status: 204 });
  if (key === "GET /me/playlists") return Response.json({ items: [{ id: "dinner1", name: "Dinner", tracks: { total: 10 } }] });
  if (key === "GET /search") {
    return Response.json({
      tracks: { items: [{ type: "track", id: "heresun", name: "Here Comes the Sun", explicit: false, uri: "spotify:track:heresun", artists: [{ id: "beatles", name: "The Beatles" }], album: { images: [] } }] },
      artists: { items: [] }, albums: { items: [] }, playlists: { items: [] },
    });
  }
  return ok204();
}) as typeof fetch;

const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s-rt", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const spotifyConfig = { clientId: "s", clientSecret: "s", redirectUri: "https://x" };
let household = 100;
const fresh = (answers: Record<string, Answer[]> = {}) => {
  household++;
  // Spotify's limit is the app's, not a household's: one test's 429 mustn't hold up the next.
  resetSpotifyLimit();
  script = answers;
  calls.length = 0;
};
const plays = () => calls.filter(call => call.startsWith("PUT /me/player/play"));

try {
  // ── a Spotify speaker (Spotify Connect) ──
  await test("asleep for Spotify (404 no active device): made the active speaker, then played once more", async () => {
    fresh({ "PUT /me/player/play": [noDevice, ok204] });
    await runMusicCommand(household, { kind: "play", playlistId: null, deviceId: "sp-sport" }, spotifyConfig, spotifyStore);
    assert.deepEqual(calls, ["PUT /me/player/play?device_id=sp-sport", "PUT /me/player", "PUT /me/player/play?device_id=sp-sport"]);
  });

  await test("still not answering after that: a plain 'off or asleep', with what to do", async () => {
    fresh({ "PUT /me/player/play": [noDevice], "PUT /me/player": [noDevice] });
    await assert.rejects(runMusicCommand(household, { kind: "play", playlistId: null, deviceId: "sp-sport" }, spotifyConfig, spotifyStore),
      (error: unknown) => error instanceof SpotifyError && error.problem === "speaker_asleep");
    assert.match(voiceMusicProblem("speaker_asleep"), /off or asleep.*then try again/);
    assert.equal(plays().length, 1, "no second play when the speaker couldn't be woken");
  });

  await test("no speaker named and none active: no blind transfer (voice then tries the house's place)", async () => {
    fresh({ "PUT /me/player/play": [noDevice] });
    await assert.rejects(runMusicCommand(household, { kind: "play", playlistId: null, deviceId: null }, spotifyConfig, spotifyStore),
      (error: unknown) => error instanceof SpotifyError && error.problem === "no_device");
    assert.ok(!calls.includes("PUT /me/player"));
  });

  await test("Premium and 'slow down' aren't retried, and say why", async () => {
    fresh({ "PUT /me/player/play": [premium] });
    await assert.rejects(runMusicCommand(household, { kind: "play", playlistId: null, deviceId: "sp-sport" }, spotifyConfig, spotifyStore),
      (error: unknown) => error instanceof SpotifyError && error.problem === "premium");
    assert.equal(plays().length, 1);
    assert.match(problemMessage("premium"), /Premium/);
    fresh({ "PUT /me/player/play": [slowDown] });
    await assert.rejects(runMusicCommand(household, { kind: "play", playlistId: null, deviceId: "sp-sport" }, spotifyConfig, spotifyStore),
      (error: unknown) => error instanceof SpotifyError && error.problem === "rate_limited");
    assert.equal(plays().length, 1);
  });

  await test("a tap on the current, paused speaker (no speaker id sent): that speaker is woken and played", async () => {
    fresh({ "GET /me/player": [() => Response.json({ is_playing: false, item: null, device: { id: "sp-den", name: "Den Echo", type: "Speaker", is_active: true, volume_percent: 30 } })], "PUT /me/player/play": [noDevice, ok204] });
    await getMusicState(household, spotifyConfig, spotifyStore);
    await runMusicCommand(household, { kind: "play", playlistId: null, deviceId: null }, spotifyConfig, spotifyStore);
    assert.deepEqual(calls.filter(call => call.startsWith("PUT")), ["PUT /me/player/play", "PUT /me/player", "PUT /me/player/play?device_id=sp-den"]);
  });

  await test("the wake and second play cost a command of their own (a made-up speaker can't double the calls)", async () => {
    fresh({ "PUT /me/player/play": [noDevice], "PUT /me/player": [noDevice] });
    let refused = 0;
    for (let i = 0; i < 25; i++) {
      await runMusicCommand(household, { kind: "play", playlistId: null, deviceId: "made-up" }, spotifyConfig, spotifyStore)
        .catch((error: unknown) => { if (error instanceof SpotifyError && error.problem === "rate_limited") refused++; });
    }
    assert.equal(refused, 5, "20 tries use the 40 commands a minute; the rest are refused before calling Spotify");
    assert.equal(calls.length, 40, "each allowed try: one play, one wake");
  });

  await test("'play the beatles' is the artist, not one song (a dropped 'the' still matches)", () => {
    const item = (type: string, name: string) => ({ type, id: name, name, subtitle: "", imageUrl: null, explicit: false }) as never;
    const results = { tracks: [item("track", "Here Comes the Sun")], artists: [item("artist", "The Beatles")], albums: [], playlists: [], hiddenExplicit: 0 } as never;
    assert.equal(pickBestResult("beatles", results)?.type, "artist");
    assert.equal(pickBestResult("the beatles", results)?.type, "artist");
  });

  await test("no place and only someone's phone: never played there", () => {
    const phone = { name: "Emily's iPhone", type: "Smartphone" };
    const base = { action: "music.playlist" as const, placeNamed: false, housePlaceFound: false, speaker: phone, playing: true };
    assert.equal(personalSpeakerReply(base)?.why, "playing_elsewhere", "playing on the phone: left alone, and said");
    assert.match(personalSpeakerReply(base)!.reply, /left it alone/);
    assert.equal(personalSpeakerReply({ ...base, playing: false })?.why, "ask_place", "an old, paused session: asks where");
    assert.equal(personalSpeakerReply({ ...base, housePlaceFound: true }), null, "the house's place was used");
    assert.equal(personalSpeakerReply({ ...base, speaker: { name: "Den Echo", type: "Speaker" } }), null, "a speaker in the house is fine");
    assert.equal(personalSpeakerReply({ ...base, placeNamed: true }), null, "a phone named out loud is fine");
    assert.equal(personalSpeakerReply({ ...base, action: "other" }), null, "pause, skip, resume: not this rule");
  });

  // ── where "play X" with no place goes ──
  await test("no place named: the house's place unless Spotify is really playing somewhere", () => {
    const base = { startsMusic: true, placeNamed: false, spotifyAnswered: true, spotifyPlaying: false };
    assert.equal(playsInHouse(base), true, "a phone's old, paused session doesn't win");
    assert.equal(playsInHouse({ ...base, spotifyPlaying: true }), false, "music playing on a phone: never taken over");
    assert.equal(playsInHouse({ ...base, placeNamed: true }), false, "a place said is used as said");
    assert.equal(playsInHouse({ ...base, spotifyAnswered: false }), false, "can't tell if a phone plays: not guessed");
    assert.equal(playsInHouse({ ...base, startsMusic: false }), false, "pause, skip, volume: what's playing");
  });

  // ── Sonos rooms, through Spotify Connect (against the fake Sonos) ──
  const SPORT = "RINCON_SPORT01400";
  const fakeState = createFakeSonosState([[SPORT, "Sport Court"]]);
  const fake = await startFakeSonos({ state: fakeState });
  process.env.SONOS_LOGIN_URL = fake.loginUrl;
  process.env.SONOS_API_URL = fake.apiUrl;
  // Sonos rotates its refresh token: keep the new one, like the real store.
  let sonosRow = { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false };
  const sonosStore: SonosTokenStore = {
    async load() { return { ...sonosRow }; },
    async saveRefreshToken(_household, token) { sonosRow = { ...sonosRow, refreshToken: token }; },
    async markNeedsReconnect() {},
  };
  const sonosConfig = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };
  const inRooms = async (name: string) => {
    forgetSonosCache(household);
    forgetMusicCache(household);
    const state = await getSonosState(household, sonosConfig, sonosStore);
    const links: MusicLinks = { householdId: household, spotify: { config: spotifyConfig, store: spotifyStore }, sonos: { config: sonosConfig, store: sonosStore }, allowExplicit: async () => true };
    return runMusicInRooms({ type: "music.playlist", name, speaker: "sport court", prefer: null }, state.rooms, state.groups, links);
  };

  try {
    await test("'play the Beatles in the Sport Court' plays", async () => {
      fresh();
      const result = await inRooms("here comes the sun");
      assert.equal(result.done, true);
      assert.equal(result.why, "ok:ready");
      assert.deepEqual(plays().at(-1), "PUT /me/player/play?device_id=sp-sport");
    });

    await test("Spotify slow to say what's playing: the search still runs and it plays (was 'couldn't find it')", async () => {
      fresh({ "GET /me/player": [busy] });
      const result = await inRooms("here comes the sun");
      assert.equal(result.done, true, `${result.reply} ${JSON.stringify(calls)}`);
      assert.ok(calls.some(call => call.startsWith("GET /search")));
    });

    await test("Spotify down altogether: says Spotify isn't available, never 'I couldn't find it'", async () => {
      fresh({ "GET /me/player": [busy], "GET /search": [busy] });
      const result = await inRooms("here comes the sun");
      assert.equal(result.done, false);
      assert.doesNotMatch(result.reply, /couldn't find/);
      assert.match(result.reply, /Spotify isn't available/);
      assert.equal(result.why, "spotify:unavailable");
    });

    await test("the room asleep for Spotify: woken by a transfer, played once more", async () => {
      fresh({ "PUT /me/player/play": [noDevice, ok204] });
      const result = await inRooms("here comes the sun");
      assert.equal(result.done, true, result.reply);
      assert.equal(plays().length, 2);
    });

    await test("Premium: said plainly, and the log code says so", async () => {
      fresh({ "PUT /me/player/play": [premium] });
      const result = await inRooms("here comes the sun");
      assert.equal(result.done, false);
      assert.match(result.reply, /Premium/);
      assert.equal(result.why, "spotify:premium");
    });

    await test("nothing by that name anywhere: 'couldn't find', with the reason code", async () => {
      fresh({ "GET /search": [() => Response.json({ tracks: { items: [] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } })] });
      const result = await inRooms("zzzz qqqq");
      assert.equal(result.done, false);
      assert.match(result.reply, /couldn't find/);
      assert.equal(result.why, "not_found");
    });
  } finally {
    await fake.close();
  }
} finally {
  globalThis.fetch = original;
}

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("music play matrix: all passed");

// How often HomeHub asks Spotify, and what it does when Spotify says to slow down
// (src/lib/spotifyLimit.ts, src/lib/kioskMusic.ts). Dec 29, 2026: the kitchen screen asked
// every 4 s all day and Spotify answered 429. Against the fake Spotify over real HTTP, with
// a clock this test moves by hand.
import assert from "node:assert/strict";
import { fakeTrack, startFakeSpotify } from "./fake-spotify.mjs";

const fake = await startFakeSpotify();
process.env.SPOTIFY_ACCOUNTS_URL = fake.url;
process.env.SPOTIFY_API_URL = fake.apiUrl;
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;
const pass = (ms: number) => { ahead += ms; };

const { MUSIC_POLL, calmForScreen, forgetMusicCache, forgetPlayerCache, getMusicState, runMusicCommand, spotifyPausedHere } = await import("../src/lib/kioskMusic");
const { musicPoll } = await import("../src/lib/kioskMusicPoll");
const { controlPlayback, controlPlaybackIn, pickPlaybackSource } = await import("../src/lib/musicControl");
const { cleanRelayGroups, forgetRelayGroups, noteRelayGroups } = await import("../src/lib/sonosRelayNowPlaying");
const { forgetPlaybackHolds, PLAYBACK_HOLD } = await import("../src/lib/playbackHold");
const { SpotifyError, forgetSpotifySession, spotifySession } = await import("../src/lib/spotifyClient");
const { parseRetryAfter, reportSpotifyTrafficTo, resetSpotifyLimit, spotifyLimited, spotifyWaitMs } = await import("../src/lib/spotifyLimit");
const { duckMusic, duckReading, resetDucks, restoreMusic } = await import("../src/lib/voiceDuck");
const { noteMusicChanged } = await import("../src/lib/musicChanged");

const config = { clientId: "id", clientSecret: "secret", redirectUri: "https://home.test/api/spotify/callback" };
const store = { async load() { return { refreshToken: "rt", needsReconnect: false }; }, async saveRefreshToken() {}, async markNeedsReconnect() {} } as never;
const deps = { spotify: { config, store }, sonos: null };
const { state } = fake;
const events: Array<Record<string, unknown>> = [];
reportSpotifyTrafficTo(info => events.push(info));

const song = (id: string, progress = 10_000, isPlaying = true) => ({
  is_playing: isPlaying, progress_ms: progress, currently_playing_type: "track",
  device: { id: "sp-kitchen", name: "Kitchen", type: "Speaker", is_active: true, volume_percent: 30, supports_volume: true },
  item: { ...fakeTrack(id, `Title ${id}`, false, [["a1", "Band"]]), duration_ms: 200_000 },
});
const kitchen = () => getMusicState(1, config, store, musicPoll({}));
const gym = () => getMusicState(1, config, store, musicPoll({ idle: "1" }));
const screen = async () => calmForScreen(await kitchen());
/** Spotify refuses every read from now on, and the shared look has found out. Commands still work. */
const limit = async (seconds: number) => {
  state.refuse = Infinity; state.retryAfter = seconds; state.refuseOnly = (method: string) => method === "GET";
  pass(MUSIC_POLL.playingMs + 5_000);
  assert.equal((await kitchen()).error?.problem, "rate_limited");
  state.calls.length = 0;
};
const count = (path: string) => state.calls.filter((call: string) => call.split("?")[0] === path).length;
const fresh = () => {
  for (const id of [1, 2]) { forgetMusicCache(id); forgetSpotifySession(id); }
  forgetPlaybackHolds(); forgetRelayGroups(); resetSpotifyLimit();
  Object.assign(state, { player: song("one"), playlists: [{ id: "abc", name: "Dinner", images: [], tracks: { total: 5 } }], refuse: 0, retryAfter: null, refuseOnly: null, refuseReason: null, hold: null, down: null });
  state.calls.length = 0; events.length = 0;
};
let failed = 0;
async function test(name: string, body: () => Promise<void> | void) {
  fresh();
  try { await body(); console.log(`ok - ${name}`); } catch (error) { failed++; console.error(`not ok - ${name}\n`, error); }
}
const isLimited = (error: unknown) => error instanceof SpotifyError && error.problem === "rate_limited";
/** An hour of a screen asking every `everyMs`: the calls that reached Spotify. */
async function hour(ask: () => Promise<unknown>, everyMs: number): Promise<number> {
  state.calls.length = 0;
  for (let at = 0; at < 3_600_000; at += everyMs) { await ask(); pass(everyMs); }
  return state.calls.length;
}

await test("two screens asking at once, and voice's warm-up, share one read", async () => {
  await Promise.all([kitchen(), gym(), kitchen(), getMusicState(1, config, store, { poll: true })]);
  assert.deepEqual([count("GET /me/player"), count("GET /me/player/devices"), count("GET /me/playlists")], [1, 1, 1]);
  pass(4_000);
  const seen = await gym();
  assert.equal(state.calls.length, 3, "a few seconds later the same look still serves");
  assert.ok(seen.nowPlaying!.progressMs! >= 14_000, "with the song moved on");
});

await test("an hour of polling, before: about 1,800 calls; now a fraction", async () => {
  state.player = song("long"); (state.player as { item: { duration_ms: number } }).item.duration_ms = 9e6;
  const playing = await hour(kitchen, 5_000);
  const playingIdle = await hour(gym, 30_000);
  const both = await hour(async () => { await kitchen(); await gym(); }, 5_000);
  state.player = null; fresh(); state.player = null;
  const stopped = await hour(kitchen, 10_000);
  const resting = await hour(gym, 60_000);
  console.log(`   calls an hour: in use, playing ${playing}; resting, playing ${playingIdle}; two screens ${both}; in use, nothing on ${stopped}; resting, nothing on ${resting}`);
  assert.ok(playing <= 400 && playingIdle <= 135 && stopped <= 215 && resting <= 75, "slower when nothing plays or nobody's there");
  assert.ok(both <= playing + 5, "a second screen costs nothing");
});

await test("Retry-After is kept in full, for every household, across polls and a reconnect", async () => {
  assert.equal(parseRetryAfter("7"), 7_000);
  assert.equal(parseRetryAfter("nonsense"), null);
  assert.ok(Math.abs(parseRetryAfter(new Date(Date.now() + 90_000).toUTCString())! - 90_000) <= 1_000, "a date works too");
  await kitchen();
  state.refuse = Infinity; state.retryAfter = 7_200;
  pass(60_000);
  await kitchen();
  assert.ok(spotifyLimited());
  assert.equal(events.filter(event => event.event === "spotify_limited").length, 1);
  assert.equal(events[0].waitSeconds, 7_200);
  state.calls.length = 0;
  forgetSpotifySession(1);
  for (let i = 0; i < 100; i++) { pass(60_000); await kitchen(); await getMusicState(2, config, store, { poll: true }); await getMusicState(1, config, store); }
  assert.equal(state.calls.length, 0, "100 minutes of a two-hour wait: not one call");
  state.refuse = 0;
  pass(21 * 60_000);
  assert.equal((await kitchen()).error, null, "and then it asks again");
  assert.equal(spotifyWaitMs(1, "background"), 0);
});

await test("no Retry-After: half a minute, doubling while Spotify goes on refusing", async () => {
  state.refuse = Infinity;
  await kitchen();
  assert.equal(Math.round(spotifyWaitMs(1, "background") / 1000), 30);
  pass(31_000); await kitchen();
  assert.equal(Math.round(spotifyWaitMs(1, "background") / 1000), 60);
});

await test("while limited the last look stays up, with no problem to show", async () => {
  await kitchen();
  state.refuse = Infinity; state.retryAfter = 3_600;
  pass(20_000);
  const raw = await kitchen();
  assert.equal(raw.error?.problem, "rate_limited");
  assert.deepEqual([raw.nowPlaying, raw.speakers], [null, []], "nobody acting on it takes the last look for the truth");
  assert.equal(raw.lastLook?.nowPlaying?.title, "Title one");
  const shown = calmForScreen(raw);
  assert.equal(shown.error, null);
  assert.equal(shown.limited, true);
  assert.equal(shown.nowPlaying?.title, "Title one");
  assert.ok(shown.nowPlaying!.progressMs! >= 30_000);
  assert.deepEqual([shown.speakers.map(speaker => speaker.name), shown.playlists.map(playlist => playlist.name)], [["Kitchen"], ["Dinner"]]);
  // Long after the song ended it isn't claimed to be on; places and playlists stay.
  pass(10 * 60_000);
  const later = calmForScreen(await kitchen());
  assert.equal(later.nowPlaying, null);
  assert.equal(later.error, null);
  assert.equal(later.speakers.length, 1);
  // Nothing at all to show (just restarted): the screen is told.
  forgetMusicCache(1);
  assert.equal(calmForScreen(await kitchen()).error?.problem, "rate_limited");
});

await test("a tap may still try while limited, carefully, and polling goes on waiting", async () => {
  await kitchen();
  state.refuse = Infinity; state.retryAfter = 600; state.refuseOnly = (method: string) => method === "GET";
  pass(20_000); await kitchen();
  state.calls.length = 0;
  const went = await controlPlayback(1, { kind: "pause" }, deps);
  assert.equal(went.via, "spotify");
  assert.deepEqual(state.calls, ["PUT /me/player/pause"], "the pause goes by the last look; only the command is sent");
  assert.equal((await screen()).nowPlaying?.isPlaying, false, "and shows at once");
  assert.ok(spotifyLimited(), "polling still waits");
  // Refused too: each next try waits longer.
  state.refuseOnly = null; state.calls.length = 0;
  for (let i = 0; i < 60; i++) { await runMusicCommand(1, { kind: "next" }, config, store).then(() => assert.fail("refused"), error => assert.ok(isLimited(error))); pass(2_000); }
  assert.ok(state.calls.length <= 5, `${state.calls.length} tries in two minutes`);
  // A search doesn't use up a tap's tries.
  assert.equal(spotifyWaitMs(1, "search"), 0);
});

await test("Pause while limited with nothing known: sent, not 'paused already'", async () => {
  state.refuse = Infinity; state.retryAfter = 600; state.refuseOnly = (method: string) => method === "GET";
  await kitchen();
  await controlPlayback(1, { kind: "pause" }, deps);
  assert.equal(count("PUT /me/player/pause"), 1);
});

await test("a Pause sticks, and what really happened shows within seconds of a change", async () => {
  await kitchen();
  await controlPlayback(1, { kind: "pause" }, deps);
  // Spotify hasn't noticed yet.
  assert.equal((await gym()).nowPlaying?.isPlaying, false);
  state.player = song("one", 12_000, false);
  pass(PLAYBACK_HOLD.ms + 500);
  assert.equal((await gym()).nowPlaying?.isPlaying, false, "past the hold: read again meanwhile, though this screen is idle");
  // A Sonos or relay command tells the shared look too.
  pass(60_000); await gym(); state.player = song("two");
  noteMusicChanged(1);
  assert.equal((await gym()).nowPlaying?.title, "Title two");
});

await test("the relay seeing another song or a stop: looked at again, even by an idle screen", async () => {
  const report = (playing: boolean, id: string) => noteRelayGroups(1, cleanRelayGroups([{ uuid: "RINCON_AAAAAAAAAAAA01400", state: playing ? "PLAYING" : "PAUSED_PLAYBACK", trackUri: `x-sonos-spotify:spotify%3atrack%3a${id}?sid=12`, title: "T", artist: "A" }])!, null, Date.now());
  await report(true, "A".repeat(22)); await gym();
  state.calls.length = 0;
  pass(5_000); await report(true, "A".repeat(22)); await gym();
  assert.equal(state.calls.length, 0);
  pass(5_000); await report(true, "B".repeat(22)); state.player = song("two");
  assert.equal((await gym()).nowPlaying?.title, "Title two");
});

await test("an outage isn't retried by every poll; a tap or voice still asks", async () => {
  state.down = 503;
  for (let i = 0; i < 5; i++) { assert.equal((await kitchen()).error?.problem, "unavailable"); pass(2_000); }
  assert.equal(state.calls.length, 1);
  state.down = null;
  assert.equal((await getMusicState(1, config, store)).error, null);
});

await test("a track Spotify can't say isn't looked up on every relay report", async () => {
  const groups = cleanRelayGroups([{ uuid: "RINCON_AAAAAAAAAAAA01400", state: "PLAYING", trackUri: `x-sonos-spotify:spotify%3atrack%3a${"C".repeat(22)}?sid=12` }])!;
  let looks = 0;
  for (let i = 0; i < 24; i++) { await noteRelayGroups(1, groups, async () => { looks++; throw new Error("no"); }, Date.now()); pass(5_000); }
  assert.equal(looks, 1, "two minutes of reports, one look");
});

await test("the speaker list is read again while someone picks a place", async () => {
  await kitchen(); state.devices = [...state.devices, { id: "sp-den", name: "Den", type: "Speaker", is_active: false, volume_percent: 20 }];
  pass(MUSIC_POLL.speakersLookMs + 1_000);
  assert.equal((await kitchen()).speakers.length, 1);
  assert.equal((await getMusicState(1, config, store, musicPoll({ choosing: "1" }))).speakers.length, 2);
});

await test("the hourly count is numbers only", async () => {
  await kitchen(); pass(61 * 60_000); await kitchen();
  const line = events.find(event => event.event === "spotify_requests")!;
  assert.ok(line);
  assert.ok(Object.entries(line).every(([key, value]) => key === "event" || typeof value === "number"));
  assert.equal(line.player, 1);
});

await test("limited, past the hold: a Pause and a Play stay as they were made, and a Pause is always sent", async () => {
  await kitchen(); await limit(3_600);
  await controlPlayback(1, { kind: "pause" }, deps);
  const paused = (await screen()).nowPlaying!;
  assert.equal(paused.isPlaying, false);
  pass(PLAYBACK_HOLD.ms + 1_000);
  assert.equal((await screen()).nowPlaying?.isPlaying, false, "still paused, 9 s on");
  assert.equal((await screen()).nowPlaying?.progressMs, paused.progressMs, "and standing still");
  // Someone may have started it from a phone: the last look says paused, the Pause goes out anyway.
  const trace: { outcome?: string } = {};
  await controlPlayback(1, { kind: "pause" }, deps, trace);
  assert.equal(trace.outcome, "ok");
  assert.equal(count("PUT /me/player/pause"), 2);
  await controlPlayback(1, { kind: "play" }, deps);
  assert.equal(count("PUT /me/player/play"), 1);
  pass(PLAYBACK_HOLD.ms + 1_000);
  const playing = (await screen()).nowPlaying!;
  assert.equal(playing.isPlaying, true, "playing, 9 s on");
  assert.ok(playing.progressMs! >= paused.progressMs! + 9_000);
  await controlPlayback(1, { kind: "pause" }, deps);
  assert.equal(count("PUT /me/player/pause"), 3);
});

await test("limited: a volume shows as it was set; another song, a play, a move or a Sonos or relay play isn't guessed at", async () => {
  await kitchen(); await limit(3_600);
  await runMusicCommand(1, { kind: "volume", percent: 12 }, config, store);
  const seen = await screen();
  assert.deepEqual([seen.nowPlaying?.speaker?.volumePercent, seen.speakers[0].volumePercent], [12, 12]);
  const changes: Array<() => Promise<unknown> | void> = [
    () => runMusicCommand(1, { kind: "next" }, config, store),
    () => runMusicCommand(1, { kind: "previous" }, config, store),
    () => runMusicCommand(1, { kind: "transfer", deviceId: "sp-den" }, config, store),
    () => runMusicCommand(1, { kind: "play", playlistId: "abc", deviceId: null }, config, store, true),
    () => runMusicCommand(1, { kind: "play_item", item: { type: "album", id: "D".repeat(22) }, deviceId: null }, config, store, true),
    () => noteMusicChanged(1), // what every Sonos command, favorite and relay play calls
  ];
  for (const [at, change] of changes.entries()) {
    fresh(); await kitchen(); await limit(3_600);
    assert.ok((await screen()).nowPlaying);
    await change();
    const after = await screen();
    assert.equal(after.nowPlaying, null, `change ${at}`);
    assert.deepEqual([after.speakers.length > 0, after.speakers.some(speaker => speaker.isActive), after.error], [true, false, null]);
  }
});

await test("limited: a last look says nothing about where a control goes, or whether a Play may start", async () => {
  state.player = { ...song("one"), device: { id: "sp-phone", name: "Phone", type: "Smartphone", is_active: true, volume_percent: 60, supports_volume: true } };
  await kitchen(); await limit(3_600);
  const answer = await getMusicState(1, config, store);
  const room = { id: "R1", name: "Kitchen" };
  const group = { id: "G1", coordinatorId: "R1", roomIds: ["R1"], playback: "playing", volume: 30, nowPlaying: null };
  const sonos = (playback: string) => ({ rooms: [room], groups: [{ ...group, playback }] }) as never;
  assert.deepEqual(pickPlaybackSource({ kind: "pause" }, answer, sonos("playing")), { via: "sonos", roomId: "R1", groupId: "G1" });
  assert.deepEqual(pickPlaybackSource({ kind: "pause" }, answer, sonos("paused"), ["R1"]), { via: "spotify" }, "nothing on Sonos: Spotify's to pause");
  // playIn's "Spotify is playing on …" refusal and voice's read this:
  assert.equal(answer.nowPlaying, null);
});

await test("limited, one place only: a Pause goes to that place's own speaker, and nowhere else", async () => {
  await kitchen(); await limit(3_600);
  await controlPlayback(1, { kind: "pause" }, deps);
  await controlPlaybackIn(1, { roomIds: ["R1"], roomNames: ["Kitchen"] }, { kind: "pause" }, deps);
  assert.deepEqual(state.calls, ["PUT /me/player/pause", "PUT /me/player/pause?device_id=sp-kitchen"], "sent though the last look says paused");
  const trace: { outcome?: string } = {};
  await controlPlaybackIn(1, { roomIds: ["R2"], roomNames: ["Den"] }, { kind: "pause" }, deps, trace);
  assert.equal(trace.outcome, "already_paused");
  assert.equal(state.calls.length, 2, "music somewhere else isn't touched");
});

await test("limited: voice neither lowers nor puts back by an old volume", async () => {
  const ops = {
    read: async () => duckReading(await getMusicState(1, config, store, { speakersMs: 60_000 }), null),
    setSpotifyVolume: (percent: number) => runMusicCommand(1, { kind: "volume", percent }, config, store),
    setSonosVolume: async () => {},
  };
  resetDucks();
  state.player.device.volume_percent = 60;
  await kitchen(); await limit(3_600);
  await runMusicCommand(1, { kind: "volume", percent: 20 }, config, store);
  assert.deepEqual(await duckMusic(1, ops), { ducked: false, needsPause: false });
  await restoreMusic(1);
  assert.deepEqual(state.calls.filter((call: string) => call.includes("volume")), ["PUT /me/player/volume?volume_percent=20"], "20 stays 20");
  assert.equal((await screen()).nowPlaying?.speaker?.volumePercent, 20);
  // Lowered from a real look, and the limit came meanwhile: put back to what it really was.
  fresh(); resetDucks(); state.player.device.volume_percent = 60;
  assert.equal((await duckMusic(1, ops)).ducked, true);
  state.player.device.volume_percent = 21;
  await kitchen(); await limit(3_600);
  await restoreMusic(1);
  assert.deepEqual(state.calls, ["PUT /me/player/volume?volume_percent=60"]);
  // A speaker without volume control: not a reason to pause and later resume it, either.
  fresh(); resetDucks(); state.player.device.supports_volume = false;
  await kitchen(); await limit(3_600);
  assert.equal((await duckMusic(1, ops)).needsPause, false);
});

await test("two households: one's refused taps don't hold up the other's, but together they stay few", async () => {
  await kitchen();
  state.refuse = Infinity; state.retryAfter = 600;
  pass(20_000); await kitchen();
  const next = (id: number) => runMusicCommand(id, { kind: "next" }, config, store);
  for (let i = 0; i < 4; i++) { await assert.rejects(next(1), isLimited); pass(spotifyWaitMs(1, "command")); }
  await assert.rejects(next(1), isLimited);
  assert.ok(spotifyWaitMs(1, "command") > 60_000);
  assert.equal(spotifyWaitMs(2, "command"), 0);
  state.refuse = 0; state.calls.length = 0;
  await next(2);
  assert.equal(count("POST /me/player/next"), 1);
  // Many households at once.
  pass(31_000); state.refuse = Infinity; state.calls.length = 0;
  for (let id = 10; id < 40; id++) await assert.rejects(next(id), isLimited);
  assert.ok(state.calls.length <= 12, `${state.calls.length} tries`);
});

await test("people's requests working for minutes end the limit: polling is back, slowly; refused again, it's waited out", async () => {
  await kitchen(); await limit(7_200);
  for (let i = 0; i < 4; i++) { await runMusicCommand(1, { kind: "volume", percent: 30 + i }, config, store); assert.ok(spotifyLimited()); pass(50_000); await kitchen(); }
  assert.equal(state.calls.filter((call: string) => call.startsWith("GET")).length, 0, "no probing meanwhile");
  state.refuse = 0;
  await runMusicCommand(1, { kind: "volume", percent: 40 }, config, store);
  assert.ok(!spotifyLimited());
  assert.equal((await screen()).limited, false);
  const slow = await hour(kitchen, 5_000);
  console.log(`   calls an hour just after: ${slow}`);
  assert.ok(slow <= 135);
  // Not over after all.
  state.refuse = Infinity; state.retryAfter = 1;
  pass(61_000); await kitchen();
  assert.ok(spotifyWaitMs(1, "background") > 40 * 60_000, "Spotify's first word counts again");
  state.refuseOnly = (method: string) => method === "GET"; state.calls.length = 0;
  for (let i = 0; i < 10; i++) { pass(60_000); await runMusicCommand(1, { kind: "volume", percent: 30 }, config, store); await kitchen(); }
  assert.equal(state.calls.length, 10, "ten minutes of working taps, and this time no polling");
});

await test("one account's own player limit: its commands wait, and nobody's reading stops", async () => {
  await kitchen();
  state.refuse = 1; state.retryAfter = 40; state.refuseReason = "RATE_LIMITED"; state.refuseOnly = (method: string) => method !== "GET";
  await assert.rejects(runMusicCommand(1, { kind: "next" }, config, store), isLimited);
  assert.ok(!spotifyLimited());
  assert.equal(spotifyWaitMs(1, "command"), 40_000);
  pass(12_000);
  assert.equal((await kitchen()).error, null);
  await assert.rejects(runMusicCommand(1, { kind: "next" }, config, store), isLimited);
  assert.equal(count("POST /me/player/next"), 1, "not sent again early");
  await runMusicCommand(2, { kind: "next" }, config, store);
  pass(30_000);
  await runMusicCommand(1, { kind: "next" }, config, store);
  assert.equal(count("POST /me/player/next"), 3);
});

await test("one account's limit of a day: a tap still gets another try within five minutes", async () => {
  await kitchen();
  state.refuse = 1; state.retryAfter = 86_400; state.refuseReason = "RATE_LIMITED"; state.refuseOnly = (method: string) => method !== "GET";
  await assert.rejects(runMusicCommand(1, { kind: "next" }, config, store), isLimited);
  assert.equal(spotifyWaitMs(1, "command"), 5 * 60_000);
  pass(5 * 60_000 + 1);
  await controlPlayback(1, { kind: "pause" }, deps);
  assert.equal(count("PUT /me/player/pause"), 1);
});

await test("one account's refusal starts the 'it's over' count again", async () => {
  await kitchen(); await limit(7_200);
  const volume = () => runMusicCommand(1, { kind: "volume", percent: 30 }, config, store);
  for (let i = 0; i < 3; i++) { await volume(); pass(50_000); }
  Object.assign(state, { refuseReason: "RATE_LIMITED", retryAfter: 1, refuseOnly: null });
  await assert.rejects(volume(), isLimited);
  state.refuseOnly = (method: string) => method === "GET";
  pass(40_000);
  await volume();
  assert.ok(spotifyLimited(), "over three minutes since the first one that worked, but one was refused since");
  for (let i = 0; i < 4; i++) { pass(50_000); await volume(); }
  assert.ok(!spotifyLimited());
});

await test("one household gets half of the shared tries, so another's tap still goes out", async () => {
  await kitchen(); await limit(3_600);
  let sent = 0;
  for (let i = 0; i < 9; i++) await runMusicCommand(1, { kind: "volume", percent: 30 }, config, store).then(() => { sent++; }, error => assert.ok(isLimited(error)));
  assert.equal(sent, 6);
  // Household 2 has no token yet: its refresh is one of its tries too.
  await runMusicCommand(2, { kind: "pause" }, config, store);
  assert.equal(count("PUT /me/player/pause"), 1);
  pass(30_001);
  await runMusicCommand(1, { kind: "volume", percent: 30 }, config, store);
});

await test("limited, after HomeHub paused Spotify: Play, Next and volume go there, not to a group paused on Sonos", async () => {
  const room = { id: "R1", name: "Den" };
  const sonos = (playback: string) => ({ rooms: [room], groups: [{ id: "G1", coordinatorId: "R1", roomIds: ["R1"], playback, volume: 30, nowPlaying: { title: "Old" } }] }) as never;
  const toSonos = { via: "sonos", roomId: "R1", groupId: "G1" };
  const where = async (control: Parameters<typeof pickPlaybackSource>[0], playback = "paused") =>
    pickPlaybackSource(control, { ...await getMusicState(1, config, store), pausedHere: spotifyPausedHere(1) }, sonos(playback), ["R1"]);
  await kitchen(); await limit(3_600);
  assert.deepEqual(await where({ kind: "play" }), toSonos, "nothing paused from here: as always");
  await controlPlayback(1, { kind: "pause" }, deps);
  for (const control of [{ kind: "play" }, { kind: "next" }, { kind: "volume", percent: 20 }] as const) assert.deepEqual(await where(control), { via: "spotify" }, control.kind);
  assert.deepEqual(await where({ kind: "volume", percent: 20 }, "playing"), toSonos, "a group playing still comes first");
  await controlPlayback(1, { kind: "volume", percent: 20 }, deps);
  assert.deepEqual(await where({ kind: "play" }), { via: "spotify" }, "a volume in between changes nothing");
  noteMusicChanged(1); // a Sonos command since
  assert.deepEqual(await where({ kind: "play" }), toSonos);
  await controlPlaybackIn(1, { roomIds: ["R9"], roomNames: ["Kitchen"] }, { kind: "pause" }, deps);
  assert.deepEqual(await where({ kind: "play" }), toSonos, "the gym's own Pause is the gym's");
  // Spotify can be asked: its own answer decides, as before.
  await controlPlayback(1, { kind: "pause" }, deps); resetSpotifyLimit(); state.refuse = 0; state.player = null;
  assert.deepEqual(await where({ kind: "play" }), toSonos);
});

await test("a slow command that finishes after something newer doesn't bring the old song back", async () => {
  for (const newer of [() => runMusicCommand(1, { kind: "next" }, config, store), () => noteMusicChanged(1)]) {
    fresh(); await kitchen(); await limit(3_600);
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    state.hold = (path: string) => (path === "/me/player/volume" ? held : null);
    const slow = runMusicCommand(1, { kind: "volume", percent: 25 }, config, store);
    while (!count("PUT /me/player/volume")) await new Promise(resolve => setTimeout(resolve, 5));
    await newer();
    release(); await slow;
    assert.equal((await screen()).nowPlaying, null);
  }
});

await test("another account connected while a look is under way: the old one's song and speakers aren't kept", async () => {
  for (const path of ["/me/player", "/me/player/devices"]) {
    fresh();
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    state.hold = (asked: string) => (asked === path ? held : null);
    const under = kitchen();
    while (!count(`GET ${path}`)) await new Promise(resolve => setTimeout(resolve, 5));
    forgetSpotifySession(1); forgetMusicCache(1);
    // Spotify refuses everything after it, so only what was kept can show.
    state.hold = null; state.refuse = Infinity; state.retryAfter = 600;
    release();
    await under;
    forgetPlayerCache(1);
    const answer = await kitchen();
    assert.equal(answer.error?.problem, "rate_limited", path);
    assert.deepEqual(answer.lastLook, { nowPlaying: null, speakers: [] }, path);
  }
});

// A search's own lane still stops at a refusal.
await test("lanes: background waits, a command and a search each get their own tries", async () => {
  state.refuse = 1; state.retryAfter = 60;
  await assert.rejects(spotifySession(1, config, store).request("GET", "/me/player"), isLimited);
  await assert.rejects(spotifySession(1, config, store).request("GET", "/me/player"), isLimited);
  assert.equal(state.calls.length, 1);
  await spotifySession(1, config, store, "search").request("GET", "/search?q=x&type=track");
  await spotifySession(1, config, store, "command").request("PUT", "/me/player/pause");
  assert.equal(state.calls.length, 3);
});

await fake.close();
Date.now = realNow;
if (failed) { console.error(`${failed} test(s) failed`); process.exit(1); }
console.log("spotify calm tests passed");
process.exit(0);

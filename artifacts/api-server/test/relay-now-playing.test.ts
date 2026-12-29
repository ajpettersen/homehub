// Music the Sonos relay started shows in the wall screen's player, and shuffle
// and repeat reach what's playing (lib/sonosRelayNowPlaying.ts, lib/musicControl.ts).
// The relay's reports are untrusted text from a device on the Wi-Fi.
import assert from "node:assert/strict";
import {
  cleanRelayGroups,
  forgetRelayGroups,
  mergeRelayGroups,
  noteRelayGroups,
  relayGroups,
  RELAY_NOW_PLAYING_FRESH_MS,
} from "../src/lib/sonosRelayNowPlaying";
import { controlPlayback, modesAfter, pickPlaybackSource } from "../src/lib/musicControl";
import { forgetMusicCache, parseMusicCommand, shuffled } from "../src/lib/kioskMusic";
import { forgetSonosCache, getSonosState } from "../src/lib/kioskSonos";
import { parseSonosPlayback, type SonosTokenStore } from "../src/lib/sonosClient";
import { parsePlayer, parseTrackInfo, type SpotifyTokenStore } from "../src/lib/spotifyClient";
import { validRelayCommand } from "../src/lib/sonosRelay";
import { parseVoiceCommand } from "../src/lib/voiceCommands";
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, startFakeSonos } from "./fake-sonos.mjs";

let failures = 0;
async function test(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}

const SPORT = "RINCON_SPORT01400";
const KITCHEN = "RINCON_KITCHEN01400";
const TRACK = "4uLU6hMCjMI75M1A2tKUQC";
const report = (extra: Record<string, unknown> = {}) => ({
  uuid: SPORT, state: "PLAYING", trackUri: `x-sonos-spotify:spotify%3atrack%3a${TRACK}?sid=12&flags=8224&sn=1`,
  title: "Never Gonna Give You Up", artist: "Rick Astley", album: "Whenever You Need Somebody",
  positionMs: 30_000, durationMs: 213_000, playMode: "NORMAL", ...extra,
});

// ── cleaning what the relay says ──
await test("a report is cleaned: Spotify track id from the link, plain short text, known states and modes only", () => {
  const [group] = cleanRelayGroups([report()])!;
  assert.deepEqual(group, {
    coordinatorId: SPORT, playback: "playing", spotifyTrackId: TRACK, title: "Never Gonna Give You Up", artist: "Rick Astley",
    album: "Whenever You Need Somebody", positionMs: 30_000, durationMs: 213_000, playModes: { shuffle: false, repeat: "off" },
  });
  const odd = cleanRelayGroups([
    report({ uuid: "192.168.1.5" }),
    report({ uuid: KITCHEN, state: "EXPLODING" }),
    report({ uuid: "RINCON_THIRD01400", title: "<img src=x onerror=alert(1)>\u0000Song\nTwo " + "x".repeat(300), trackUri: "https://evil.example/a.mp3",
      positionMs: 999_999_999, durationMs: -5, playMode: "PARTY", state: "PAUSED_PLAYBACK" }),
    "nonsense",
  ])!;
  assert.equal(odd.length, 1, "only the well-formed room is kept");
  assert.equal(odd[0].spotifyTrackId, null, "a non-Spotify link gives no id and is never kept");
  assert.ok(!/[<>\u0000\n]/.test(odd[0].title) && odd[0].title.length <= 100);
  assert.equal(odd[0].positionMs, null);
  assert.equal(odd[0].durationMs, null);
  assert.equal(odd[0].playModes, null);
  assert.equal(odd[0].playback, "paused");
  assert.equal(cleanRelayGroups("x"), null);
  assert.deepEqual(cleanRelayGroups([report({ playMode: "SHUFFLE_REPEAT_ONE" })])![0].playModes, { shuffle: true, repeat: "one" });
  assert.equal(cleanRelayGroups([report({ trackUri: `x-sonos-spotify:spotify%253atrack%253a${TRACK}` })])![0].spotifyTrackId, TRACK);
});

await test("Spotify's own answer for the track id is shown (only its image host); a failed look is tried again later", async () => {
  forgetRelayGroups();
  let calls = 0;
  const resolve = async (id: string) => {
    calls += 1;
    assert.equal(id, TRACK);
    return calls === 1 ? null : { title: "Never Gonna Give You Up", subtitle: "Rick Astley", imageUrl: "https://i.scdn.co/image/rick" };
  };
  await noteRelayGroups(1, cleanRelayGroups([report()])!, resolve);
  assert.equal(relayGroups(1).get(SPORT)?.track, null, "a failed look isn't cached");
  await noteRelayGroups(1, cleanRelayGroups([report()])!, resolve, Date.now() + 5_000);
  assert.equal(calls, 1, "nor tried again on the very next report");
  await noteRelayGroups(1, cleanRelayGroups([report()])!, resolve, Date.now() + 121_000);
  assert.equal(relayGroups(1).get(SPORT)?.track?.imageUrl, "https://i.scdn.co/image/rick");
  await noteRelayGroups(1, cleanRelayGroups([report()])!, resolve);
  assert.equal(calls, 2, "a known track isn't looked up again");
  assert.equal(parseTrackInfo({ type: "track", name: "X", artists: [{ name: "Y" }], album: { images: [{ url: "https://evil.example/a.jpg", width: 640 }] } })?.imageUrl, null);
  assert.equal(parseTrackInfo({ type: "episode", name: "X" }), null);
});

await test("new tracks looked up on Spotify are capped per household", async () => {
  forgetRelayGroups();
  let calls = 0;
  const resolve = async () => { calls += 1; return { title: "T", subtitle: "", imageUrl: null }; };
  for (let i = 0; i < 20; i++) {
    const id = `${String(i).padStart(2, "0")}${"A".repeat(20)}`;
    await noteRelayGroups(2, cleanRelayGroups([report({ trackUri: `x-sonos-spotify:spotify:track:${id}` })])!, resolve);
  }
  assert.ok(calls <= 12, `${calls} lookups`);
});

await test("merge: the relay's track fills a group the cloud has no title for; idle clears it; stale reports are ignored", async () => {
  forgetRelayGroups();
  await noteRelayGroups(3, cleanRelayGroups([report({ title: "Song from the queue" })])!, null, 1_000);
  const cloud = [{ id: "g", coordinatorId: SPORT, playback: "idle" as const, nowPlaying: null, playModes: null }];
  const [merged] = mergeRelayGroups(cloud, relayGroups(3, 1_000), 11_000);
  assert.equal(merged.playback, "playing");
  assert.equal(merged.nowPlaying?.title, "Song from the queue");
  assert.equal(merged.nowPlaying?.progressMs, 40_000, "the position moves on while it plays");
  assert.equal(relayGroups(3, 1_000 + RELAY_NOW_PLAYING_FRESH_MS + 1).size, 0);
  await noteRelayGroups(3, cleanRelayGroups([report({ state: "STOPPED" })])!, null, 2_000);
  const withCloud = [{ id: "g", coordinatorId: SPORT, playback: "playing" as const, nowPlaying: { title: "Cloud", subtitle: "", imageUrl: null, source: null }, playModes: null }];
  assert.equal(mergeRelayGroups(withCloud, relayGroups(3, 2_000), 2_000)[0].nowPlaying, null);
});

// ── modes and controls (the rule) ──
await test("shuffle/repeat: the other mode is kept; while paused they go to the paused group with music", () => {
  assert.deepEqual(modesAfter({ kind: "shuffle", on: true }, { shuffle: false, repeat: "one" }), { shuffle: true, repeat: "one" });
  assert.deepEqual(modesAfter({ kind: "repeat", mode: "all" }, { shuffle: true, repeat: "off" }), { shuffle: true, repeat: "all" });
  assert.equal(modesAfter({ kind: "pause" }, { shuffle: true, repeat: "off" }), null);
  const rooms = [{ id: SPORT, name: "Sport Court", groupId: "gS" }];
  const paused = [{ id: "gS", name: "Sport Court", coordinatorId: SPORT, roomIds: [SPORT], playback: "paused" as const, volume: 20, nowPlaying: { title: "T", subtitle: "", imageUrl: null, source: null }, playModes: null }];
  assert.deepEqual(pickPlaybackSource({ kind: "shuffle", on: true }, null, { rooms, groups: paused }), { via: "sonos", roomId: SPORT, groupId: "gS" });
  assert.deepEqual(pickPlaybackSource({ kind: "repeat", mode: "one" }, null, { rooms, groups: [] }), { via: "spotify" });
  assert.deepEqual(parseSonosPlayback({ playModes: { shuffle: true, repeat: true, repeatOne: true }, positionMillis: 5_000 }), { playModes: { shuffle: true, repeat: "one" }, positionMs: 5_000 });
  assert.deepEqual(parsePlayer({ is_playing: true, item: { type: "track", name: "S" }, shuffle_state: true, repeat_state: "context" })?.playModes, { shuffle: true, repeat: "all" });
});

await test("screen commands: shuffle/repeat validated; shuffle play only for playlists, albums and artists", () => {
  assert.deepEqual(parseMusicCommand("shuffle", { on: true }), { kind: "shuffle", on: true });
  assert.equal(parseMusicCommand("shuffle", { on: "yes" }), null);
  assert.deepEqual(parseMusicCommand("repeat", { mode: "one" }), { kind: "repeat", mode: "one" });
  assert.equal(parseMusicCommand("repeat", { mode: "forever" }), null);
  assert.deepEqual(parseMusicCommand("play", { playlistId: "abc", shuffle: true }), { kind: "play", playlistId: "abc", deviceId: null, shuffle: true });
  assert.deepEqual(parseMusicCommand("play", { shuffle: true }), { kind: "play", playlistId: null, deviceId: null });
  assert.equal((parseMusicCommand("play-item", { type: "track", id: TRACK, shuffle: true }) as { shuffle?: boolean }).shuffle, undefined);
  const list = Array.from({ length: 50 }, (_, i) => `spotify:track:${String(i).padStart(22, "0")}`);
  const mixed = shuffled(list);
  assert.deepEqual([...mixed].sort(), [...list].sort());
  assert.notDeepEqual(list, mixed);
  const play = { kind: "play" as const, rooms: [SPORT], links: [list[0]] };
  assert.ok(validRelayCommand({ ...play, shuffle: true }, [{ uuid: SPORT, name: "Sport Court" }]));
  assert.ok(!validRelayCommand({ ...play, shuffle: "yes" as never }, [{ uuid: SPORT, name: "Sport Court" }]));
});

await test("voice: shuffle a playlist (with a place), repeat this song / all / off; a bare \"repeat\" isn't repeat", () => {
  const context = { localTime: "12:00", roomNames: ["Sport Court", "Kitchen"] };
  const shuffle = parseVoiceCommand("shuffle Holden's playlist in the sport court", context);
  assert.equal(shuffle.type, "music.playlist");
  assert.equal((shuffle as { shuffle?: boolean }).shuffle, true);
  assert.match(String((shuffle as { speaker?: string }).speaker), /sport court/);
  assert.equal((parseVoiceCommand("play the dinner playlist on shuffle", context) as { shuffle?: boolean }).shuffle, true);
  assert.equal((parseVoiceCommand("play the dinner playlist", context) as { shuffle?: boolean }).shuffle, undefined);
  assert.deepEqual(parseVoiceCommand("repeat this song", context), { type: "music.repeat", mode: "one" });
  assert.deepEqual(parseVoiceCommand("put this song on repeat", context), { type: "music.repeat", mode: "one" });
  assert.deepEqual(parseVoiceCommand("repeat the playlist", context), { type: "music.repeat", mode: "all" });
  assert.deepEqual(parseVoiceCommand("stop repeating", context), { type: "music.repeat", mode: "off" });
  assert.deepEqual(parseVoiceCommand("shuffle on", context), { type: "music.shuffle", on: true });
  assert.notEqual(parseVoiceCommand("repeat", context).type, "music.repeat");
});

// ── against the fake Sonos: a relay-started queue the cloud has no title for ──
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [KITCHEN, "Kitchen"]]);
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const sonosStore: SonosTokenStore = {
  async load() { return { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const sonos = { config: { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" }, store: sonosStore };
const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s-rt", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const spotify = { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore };
const original = globalThis.fetch;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  // Spotify sees nothing: a LAN queue isn't Spotify Connect.
  if (new URL(url).pathname === "/v1/me/player/devices") return Response.json({ devices: [] });
  return new Response(null, { status: 204 });
}) as typeof fetch;
const sport = () => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(SPORT)) as { playback: string; playModes?: Record<string, boolean> };

try {
  // The relay's queue: Sonos says it plays, but its metadata has no title.
  fakeState.groups.clear();
  // (an untitled item: the queue items carry no title)
  fakeState.groups.set(`${SPORT}:q`, { coordinatorId: SPORT, playerIds: [SPORT], playback: "PLAYBACK_STATE_PLAYING", volume: 25, track: { name: "", artist: { name: "" }, album: { name: "" }, imageUrl: null } });
  fakeState.groups.set(`${KITCHEN}:i`, { coordinatorId: KITCHEN, playerIds: [KITCHEN], playback: "PLAYBACK_STATE_IDLE", volume: 20, track: null });

  await test("without the relay's report the group plays with no title (the owner's empty Now Playing)", async () => {
    forgetRelayGroups(); forgetSonosCache(1); forgetMusicCache(1);
    const untitled = (sport() as { track: unknown }).track;
    (sport() as { track: unknown }).track = null;
    const state = await getSonosState(1, sonos.config, sonos.store);
    (sport() as { track: unknown }).track = untitled;
    const group = state.groups.find(g => g.roomIds.includes(SPORT))!;
    assert.equal(group.playback, "playing");
    assert.equal(group.nowPlaying, null);
  });

  await test("with it, the Sonos state the screen polls has the song, cover, position and play modes", async () => {
    forgetSonosCache(1);
    await noteRelayGroups(1, cleanRelayGroups([report()])!, async () => ({ title: "Never Gonna Give You Up", subtitle: "Rick Astley", imageUrl: "https://i.scdn.co/image/rick" }));
    const group = (await getSonosState(1, sonos.config, sonos.store)).groups.find(g => g.roomIds.includes(SPORT))!;
    assert.equal(group.nowPlaying?.title, "Never Gonna Give You Up");
    assert.equal(group.nowPlaying?.imageUrl, "https://i.scdn.co/image/rick");
    assert.equal(group.nowPlaying?.durationMs, 213_000);
    assert.deepEqual(group.playModes, { shuffle: false, repeat: "off" });
  });

  await test("shuffle and repeat reach the group through Sonos and come back as the modes now in force", async () => {
    forgetSonosCache(1); forgetMusicCache(1);
    const shuffledOn = await controlPlayback(1, { kind: "shuffle", on: true }, { spotify, sonos });
    assert.equal(shuffledOn.via, "sonos");
    assert.deepEqual(shuffledOn.playModes, { shuffle: true, repeat: "off" });
    assert.equal(sport().playModes?.shuffle, true);
    assert.deepEqual(relayGroups(1).get(SPORT)?.playModes, { shuffle: true, repeat: "off" }, "the relay's older report doesn't flip it back");
    forgetSonosCache(1); forgetMusicCache(1);
    const repeatOne = await controlPlayback(1, { kind: "repeat", mode: "one" }, { spotify, sonos });
    assert.deepEqual(repeatOne.playModes, { shuffle: true, repeat: "one" });
    assert.equal(sport().playModes?.repeatOne, true);
    assert.equal(sport().playModes?.shuffle, true);
  });

  await test("a paused relay queue resumes through Sonos (resume used to need a title too)", async () => {
    forgetSonosCache(1); forgetMusicCache(1);
    sport().playback = "PLAYBACK_STATE_PAUSED";
    await noteRelayGroups(1, cleanRelayGroups([report({ state: "PAUSED_PLAYBACK" })])!, null);
    const source = await controlPlayback(1, { kind: "play" }, { spotify, sonos });
    assert.equal(source.via, "sonos");
    assert.equal(sport().playback, "PLAYBACK_STATE_PLAYING");
  });
} finally {
  globalThis.fetch = original;
  await fake.close();
}

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all relay now-playing tests passed");

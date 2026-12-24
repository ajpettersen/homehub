// Pause, play, skip and volume reach what's really playing (lib/musicControl.ts):
// the rule on its own, then against the fake Sonos with a stubbed Spotify that
// reports an old session (the owner's "pauses for a second, then keeps playing").
import assert from "node:assert/strict";
import { controlFailedMessage, controlPlayback, controlPlaybackIn, controlProblem, pickPlaybackSource, type ControlTrace } from "../src/lib/musicControl";
import { forgetSonosPlace } from "../src/lib/lastSonosPlace";
import { PLAYBACK_HOLD, forgetPlaybackHolds } from "../src/lib/playbackHold";
import { forgetMusicCache, getMusicState } from "../src/lib/kioskMusic";
import { forgetSonosCache, getSonosState, takeCommandSlot } from "../src/lib/kioskSonos";
import { SonosError, forgetSonosSession, type SonosTokenStore } from "../src/lib/sonosClient";
import { SpotifyError, type SpotifyTokenStore } from "../src/lib/spotifyClient";
import { relayPoll, resetRelays } from "../src/lib/sonosRelay";
import { cleanRelayGroups, forgetRelayGroups, noteRelayGroups } from "../src/lib/sonosRelayNowPlaying";
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, fakePlay, startFakeSonos } from "./fake-sonos.mjs";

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

// ── the rule ──────────────────────────────────────────────────────────────────
const rooms = [{ id: "S", name: "Sport Court", groupId: "gS" }, { id: "K", name: "Kitchen", groupId: "gK" }];
const group = (id: string, roomIds: string[], playback: "playing" | "paused" | "idle", title: string | null = "Song") => ({
  id, name: id, coordinatorId: roomIds[0], roomIds, playback, volume: 30,
  nowPlaying: title ? { title, subtitle: "", imageUrl: null, source: null } : null,
});
const speaker = (name: string) => ({ id: `sp-${name}`, name, type: "Speaker", isActive: true, volumePercent: 30, supportsVolume: true });
const now = (isPlaying: boolean, on: string | null) => ({
  title: "Old song", subtitle: "", imageUrl: null, isPlaying, progressMs: 0, durationMs: 1, canSkip: true, speaker: on ? speaker(on) : null,
});

await test("a Sonos group playing by itself gets pause, while Spotify still reports a song with no speaker", () => {
  const source = pickPlaybackSource({ kind: "pause" }, { nowPlaying: now(true, null) as never, speakers: [] }, { rooms, groups: [group("gS", ["S"], "playing")] as never });
  assert.deepEqual(source, { via: "sonos", roomId: "S", groupId: "gS" });
});

await test("Spotify paused on another Sonos room: pause still goes to the group that's playing", () => {
  const source = pickPlaybackSource({ kind: "pause" }, { nowPlaying: now(false, "Kitchen") as never, speakers: [] }, {
    rooms, groups: [group("gS", ["S"], "playing"), group("gK", ["K"], "paused")] as never,
  });
  assert.equal(source.via === "sonos" && source.groupId, "gS");
});

await test("Spotify playing on a phone: that's what pause and volume control", () => {
  const spotify = { nowPlaying: now(true, "AJ's phone") as never, speakers: [] };
  const sonos = { rooms, groups: [group("gS", ["S"], "playing")] as never };
  assert.deepEqual(pickPlaybackSource({ kind: "pause" }, spotify, sonos), { via: "spotify" });
  assert.deepEqual(pickPlaybackSource({ kind: "volume", percent: 20 }, spotify, sonos), { via: "spotify" });
});

await test("Spotify on a Sonos room that's grouped: the group, by Spotify's room", () => {
  const source = pickPlaybackSource({ kind: "next" }, { nowPlaying: now(true, "Kitchen + 1") as never, speakers: [] }, {
    rooms, groups: [group("gX", ["S"], "playing"), group("gK", ["K"], "playing")] as never,
  });
  assert.equal(source.via === "sonos" && source.groupId, "gK");
});

await test("play resumes a paused Sonos group with music on it; nothing paused anywhere means Spotify", () => {
  assert.deepEqual(pickPlaybackSource({ kind: "play" }, null, { rooms, groups: [group("gS", ["S"], "paused")] as never }), { via: "sonos", roomId: "S", groupId: "gS" });
  assert.deepEqual(pickPlaybackSource({ kind: "play" }, null, { rooms, groups: [group("gS", ["S"], "idle", null)] as never }), { via: "spotify" });
  assert.deepEqual(pickPlaybackSource({ kind: "play" }, { nowPlaying: now(false, "AJ's phone") as never, speakers: [] }, {
    rooms, groups: [group("gS", ["S"], "paused")] as never,
  }), { via: "spotify" });
});

await test("nothing on Sonos: Spotify, as before", () => {
  assert.deepEqual(pickPlaybackSource({ kind: "pause" }, { nowPlaying: now(true, "Kitchen") as never, speakers: [] }, { rooms, groups: [] }), { via: "spotify" });
  assert.deepEqual(pickPlaybackSource({ kind: "pause" }, null, null), { via: "spotify" });
});

await test("a refused control says what really went wrong", () => {
  assert.match(controlFailedMessage({ kind: "pause" }, new SonosError("failed", "x"))!, /wouldn't pause/);
  assert.doesNotMatch(controlFailedMessage({ kind: "pause" }, new SonosError("failed", "x"))!, /Pick some music/);
  assert.match(controlFailedMessage({ kind: "play" }, new SonosError("failed", "x"))!, /nothing paused/);
  assert.match(controlFailedMessage({ kind: "volume", percent: 3 }, new SpotifyError("restricted", "x"))!, /fixed/);
  assert.equal(controlFailedMessage({ kind: "pause" }, new SonosError("unavailable", "x")), null, "other problems keep their own message");
});

await test("log codes say which side and why, nothing else", () => {
  assert.equal(controlProblem(new SpotifyError("restricted", "Player command failed: Restriction violated")), "spotify:restricted");
  assert.equal(controlProblem(new SonosError("failed", "x")), "sonos:failed");
  assert.equal(controlProblem(new Error("secret")), "unknown");
});

// ── against the fake Sonos ─────────────────────────────────────────────────────
const SPORT = "RINCON_SPORT01400";
const KITCHEN = "RINCON_KITCHEN01400";
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [KITCHEN, "Kitchen"]]);
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
let sonosLogin = "rt-1";
const sonosStore: SonosTokenStore = {
  async load() { return { refreshToken: sonosLogin, sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false }; },
  async saveRefreshToken(_householdId, token) { sonosLogin = token; },
  async markNeedsReconnect() {},
};
const sonos = { config: { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" }, store: sonosStore };
const spotifyStore: SpotifyTokenStore = {
  async load() { return { refreshToken: "s-rt", needsReconnect: false, spotifyUserId: "me" }; },
  async saveRefreshToken() {},
  async markNeedsReconnect() {},
};
const spotify = { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore };

/** Spotify's view: an old session on a restricted Sport Court speaker, "playing"; its pause answers 204 and changes nothing. */
let player: unknown = {
  is_playing: true,
  item: { type: "track", name: "Old song", artists: [{ name: "Someone" }], album: { images: [] }, duration_ms: 200_000 },
  device: { id: "sp-sport", name: "Sport Court", type: "Speaker", is_active: true, is_restricted: true, volume_percent: 30 },
  actions: { disallows: {} },
};
let pauseAnswer: () => Response = () => new Response(null, { status: 204 });
const spotifyCalls: string[] = [];
const original = globalThis.fetch;
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
  if (!url.startsWith("https://api.spotify.com/")) return original(input, init);
  const path = new URL(url).pathname.replace(/^\/v1/, "");
  spotifyCalls.push(`${init?.method ?? "GET"} ${path}`);
  if (path === "/me/player") return player ? Response.json(player) : new Response(null, { status: 204 });
  if (path === "/me/player/devices") return Response.json({ devices: [] });
  if (path === "/me/player/pause") return pauseAnswer();
  return new Response(null, { status: 204 });
}) as typeof fetch;

const fresh = () => { forgetMusicCache(1); forgetSonosCache(1); spotifyCalls.length = 0; };
const sportGroup = () => [...fakeState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(SPORT)) as { playback: string; volume: number; track: { name: string } | null };

try {
  fakePlay(fakeState, [SPORT], "Sonos app song");

  await test("Sonos playing natively, Spotify reporting an old session: pause reaches Sonos and the music stops", async () => {
    fresh();
    const state = await getSonosState(1, sonos.config, sonos.store);
    assert.equal(state.groups.find(g => g.roomIds.includes(SPORT))?.playback, "playing");
    const source = await controlPlayback(1, { kind: "pause" }, { spotify, sonos });
    assert.equal(source.via, "sonos");
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PAUSED");
    assert.ok(!spotifyCalls.includes("PUT /me/player/pause"), "Spotify's pause isn't the one used");
  });

  await test("play resumes the same Sonos group", async () => {
    fresh();
    player = { ...(player as object), is_playing: false };
    assert.equal((await controlPlayback(1, { kind: "play" }, { spotify, sonos })).via, "sonos");
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PLAYING");
  });

  await test("next, previous and volume go to the Sonos group too", async () => {
    fresh();
    await controlPlayback(1, { kind: "next" }, { spotify, sonos });
    assert.match(sportGroup().track!.name, /\(next\)$/);
    forgetSonosCache(1);
    await controlPlayback(1, { kind: "previous" }, { spotify, sonos });
    assert.match(sportGroup().track!.name, /\(previous\)$/);
    forgetSonosCache(1);
    await controlPlayback(1, { kind: "volume", percent: 12 }, { spotify, sonos });
    assert.equal(sportGroup().volume, 12);
  });

  await test("a phone's old, paused Spotify session: Pause and then Play both reach the Sonos group (the owner's bug)", async () => {
    fresh();
    forgetSonosPlace(1);
    player = { ...(player as object), is_playing: false, device: { id: "phone", name: "AJ's phone", type: "Smartphone", is_active: true, volume_percent: 50 } };
    await getSonosState(1, sonos.config, sonos.store); // the screen's polling sees the group playing
    const trace: ControlTrace = {};
    assert.equal((await controlPlayback(1, { kind: "pause" }, { spotify, sonos }, trace)).via, "sonos");
    assert.deepEqual(trace, { via: "sonos", why: "playing_group", outcome: "ok", relay: false });
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PAUSED");
    fresh();
    const again: ControlTrace = {};
    assert.equal((await controlPlayback(1, { kind: "play" }, { spotify, sonos }, again)).via, "sonos", "not the phone");
    assert.equal(again.why, "last_group");
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PLAYING");
    assert.ok(!spotifyCalls.some(call => call.startsWith("PUT /me/player/play")), "Spotify's play isn't sent");
  });

  await test("Pause with nothing playing anywhere: it's paused already, nothing is sent", async () => {
    fresh();
    forgetSonosPlace(1);
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos });
    fresh();
    const trace: ControlTrace = {};
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos }, trace);
    assert.equal(trace.outcome, "already_paused");
    assert.ok(!spotifyCalls.includes("PUT /me/player/pause"));
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PAUSED");
  });

  await test("nothing on Sonos and Spotify refusing: the error comes back, nothing is pretended", async () => {
    fresh();
    fakeState.groups.clear();
    for (const id of [SPORT, KITCHEN]) fakeState.groups.set(`${id}:idle`, { coordinatorId: id, playerIds: [id], playback: "PLAYBACK_STATE_IDLE", volume: 20, track: null });
    player = { ...(player as object), is_playing: true, device: { id: "phone", name: "AJ's phone", type: "Smartphone", is_active: true, volume_percent: 50 } };
    pauseAnswer = () => Response.json({ error: { status: 403, message: "Player command failed: Restriction violated", reason: "UNKNOWN" } }, { status: 403 });
    await assert.rejects(controlPlayback(1, { kind: "pause" }, { spotify, sonos }), (error: unknown) => error instanceof SpotifyError && error.problem === "restricted");
  });

  // ── a pause sticks (AJ, 2026-12-15: "pressed pause, and it started playing again") ──
  // The relay (the wall screen app) reports what the speakers play every 5-15 s, and its report is laid over the
  // Sonos cloud's. A Pause that goes through the Sonos cloud isn't seen by the relay until its next look, so its
  // last "playing" report kept saying playing and the Music tab, reading it 600 ms after the Pause, flipped back.
  const relaySays = (state: string) => cleanRelayGroups([{ uuid: SPORT, state, title: "Relay song", artist: "Band", positionMs: 1_000, durationMs: 200_000, playMode: "NORMAL" }])!;
  const sportState = async () => (await getSonosState(1, sonos.config, sonos.store)).groups.find(g => g.roomIds.includes(SPORT))?.playback;

  await test("music the relay started: after Pause the player says paused, though the relay's last report says playing", async () => {
    fresh();
    forgetSonosPlace(1);
    forgetRelayGroups(1);
    forgetPlaybackHolds();
    pauseAnswer = () => new Response(null, { status: 204 });
    player = null;
    fakeState.groups.clear();
    fakePlay(fakeState, [SPORT], "Relay song");
    fakeState.groups.set(`${KITCHEN}:idle`, { coordinatorId: KITCHEN, playerIds: [KITCHEN], playback: "PLAYBACK_STATE_IDLE", volume: 20, track: null });
    await noteRelayGroups(1, relaySays("PLAYING"), null);
    assert.equal(await sportState(), "playing");
    const trace: ControlTrace = {};
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos }, trace);
    assert.equal(trace.via, "sonos");
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PAUSED", "the speaker paused");
    assert.equal(await sportState(), "paused", "the screen's next look says paused, not the relay's old report");
  });

  await test("a relay report read before the pause and arriving after it doesn't flip it back", async () => {
    await noteRelayGroups(1, relaySays("PLAYING"), null);
    forgetSonosCache(1);
    assert.equal(await sportState(), "paused");
    // Pause again: it's paused already, so nothing is sent (no second command, no "resume").
    const trace: ControlTrace = {};
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos }, trace);
    assert.equal(trace.outcome, "already_paused");
  });

  await test("after the hold, the speakers are believed again: a real Play from the Sonos app shows", async () => {
    const saved = PLAYBACK_HOLD.ms;
    PLAYBACK_HOLD.ms = 0;
    try {
      await noteRelayGroups(1, relaySays("PAUSED_PLAYBACK"), null);
      assert.equal(await sportState(), "paused");
      const group = sportGroup();
      group.playback = "PLAYBACK_STATE_PLAYING";
      forgetSonosCache(1);
      await noteRelayGroups(1, relaySays("PLAYING"), null);
      assert.equal(await sportState(), "playing");
    } finally {
      PLAYBACK_HOLD.ms = saved;
    }
  });

  await test("Play after Pause resumes the same group and shows playing at once", async () => {
    fresh();
    forgetPlaybackHolds();
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos });
    await noteRelayGroups(1, relaySays("PAUSED_PLAYBACK"), null);
    fresh();
    const trace: ControlTrace = {};
    assert.equal((await controlPlayback(1, { kind: "play" }, { spotify, sonos }, trace)).via, "sonos");
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PLAYING");
    // The relay hasn't looked yet: its report still says paused.
    assert.equal(await sportState(), "playing");
  });

  await test("Spotify on a phone: after Pause, a Spotify answer that still says playing doesn't flip it back", async () => {
    fresh();
    forgetSonosPlace(1);
    forgetRelayGroups(1);
    forgetPlaybackHolds();
    fakeState.groups.forEach((g: { track: unknown; playback: string }) => { g.track = null; g.playback = "PLAYBACK_STATE_IDLE"; });
    player = {
      is_playing: true,
      item: { type: "track", name: "Phone song", artists: [{ name: "Someone" }], album: { images: [] }, duration_ms: 200_000 },
      device: { id: "phone", name: "AJ's phone", type: "Smartphone", is_active: true, volume_percent: 50 },
      actions: { disallows: {} },
    };
    const trace: ControlTrace = {};
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos }, trace);
    assert.equal(trace.via, "spotify");
    assert.ok(spotifyCalls.includes("PUT /me/player/pause"));
    forgetMusicCache(1);
    // Spotify takes a moment: its next answer still says playing.
    const state = await getMusicState(1, spotify.config, spotify.store);
    assert.equal(state.nowPlaying?.isPlaying, false);
  });

  // ── Sonos refusing HomeHub (2026-12-24: 429 to every look) ──
  // The wall screen app's relay does it over the home network; without one, Spotify when it's what's playing;
  // else an honest error, never "paused already" with the music still on.
  const relayDid: Array<Record<string, unknown>> = [];
  const relayOn = async (run: () => Promise<void>) => {
    let on = true;
    const rooms = [{ uuid: SPORT, name: "Sport Court" }, { uuid: KITCHEN, name: "Kitchen" }];
    const loop = (async () => {
      let results: Array<{ id: string; ok: boolean }> = [];
      while (on) {
        const items = await relayPoll(1, 9, rooms, results, { waitMs: 20 });
        results = items.map(item => { relayDid.push(item.command as Record<string, unknown>); return { id: item.id, ok: true }; });
      }
    })();
    try { await run(); } finally { on = false; await loop; resetRelays(); }
  };
  const refusing = async (playing: boolean) => {
    fakeState.rateLimit = 0;
    forgetSonosSession(1);
    fresh();
    forgetSonosPlace(1);
    forgetRelayGroups(1);
    forgetPlaybackHolds();
    relayDid.length = 0;
    fakeState.groups.clear();
    if (playing) fakePlay(fakeState, [SPORT], "Relay song");
    fakeState.groups.set(`${KITCHEN}:idle`, { coordinatorId: KITCHEN, playerIds: [KITCHEN], playback: "PLAYBACK_STATE_IDLE", volume: 20, track: null });
    fakeState.rateLimit = 1000;
  };
  const place = { roomIds: [SPORT], roomNames: ["Sport Court"] };
  const spotifyOn = (name: string, restricted: boolean) => ({
    is_playing: true,
    item: { type: "track", name: "Song", artists: [{ name: "Someone" }], album: { images: [] }, duration_ms: 200_000 },
    device: { id: `sp-${name}`, name, type: name.includes("phone") ? "Smartphone" : "Speaker", is_active: true, is_restricted: restricted, volume_percent: 30 },
    actions: { disallows: {} },
  });

  await test("Sonos refusing: the relay pauses, skips and sets the volume, in the kitchen and in the gym's rooms", async () => {
    player = null;
    for (const gym of [false, true]) {
      await refusing(true);
      await relayOn(async () => {
        await noteRelayGroups(1, relaySays("PLAYING"), null);
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.equal(await sportState(), "playing", "the relay's rooms and report stand in");
        const send = (control: Parameters<typeof controlPlayback>[1], trace: ControlTrace = {}) =>
          (gym ? controlPlaybackIn(1, place, control, { spotify, sonos }, trace as never) : controlPlayback(1, control, { spotify, sonos }, trace)).then(() => trace);
        await send({ kind: "next" });
        await send({ kind: "volume", percent: 25 });
        await send({ kind: "repeat", mode: "one" });
        await send({ kind: "shuffle", on: true });
        const trace = await send({ kind: "pause" });
        assert.equal(trace.outcome, "ok");
        assert.equal(await sportState(), "paused", "and it shows paused");
      });
      assert.deepEqual(relayDid, [{ kind: "next", room: SPORT }, { kind: "volume", rooms: [SPORT], percent: 25 },
        { kind: "playmode", room: SPORT, mode: "REPEAT_ONE" }, { kind: "playmode", room: SPORT, mode: "SHUFFLE_REPEAT_ONE" }, { kind: "pause", room: SPORT }]);
    }
  });

  await test("Sonos refusing and no relay: Pause with music on says so, never that it's paused already", async () => {
    await refusing(false);
    player = null;
    fakeState.rateLimit = 0;
    fakePlay(fakeState, [SPORT], "Song");
    assert.equal(await sportState(), "playing");
    fakeState.rateLimit = 1000;
    for (const run of [() => controlPlayback(1, { kind: "pause" }, { spotify, sonos }), () => controlPlaybackIn(1, place, { kind: "pause" }, { spotify, sonos })]) {
      await assert.rejects(run, (error: unknown) => error instanceof SonosError && error.problem === "rate_limited");
    }
  });

  await test("rooms separated since Sonos's last answer: the gym's buttons name its own room, never the old leader", async () => {
    await refusing(false);
    player = null;
    fakeState.rateLimit = 0;
    fakeState.groups.clear();
    fakePlay(fakeState, [KITCHEN, SPORT], "Song");
    assert.equal(await sportState(), "playing");
    fakeState.groups.clear();
    fakePlay(fakeState, [KITCHEN], "Kitchen song");
    fakePlay(fakeState, [SPORT], "Gym song");
    fakeState.rateLimit = 1000;
    await relayOn(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
      await controlPlaybackIn(1, place, { kind: "next" }, { spotify, sonos });
      await controlPlaybackIn(1, place, { kind: "pause" }, { spotify, sonos });
    });
    assert.deepEqual(relayDid, [{ kind: "next", room: SPORT }, { kind: "pause", room: SPORT }]);
    // And with Spotify on the kitchen, still never the kitchen.
    player = spotifyOn("Kitchen", false);
    forgetMusicCache(1);
    forgetPlaybackHolds();
    spotifyCalls.length = 0;
    await controlPlaybackIn(1, place, { kind: "pause" }, { spotify, sonos }).catch(() => {});
    assert.ok(!spotifyCalls.some(call => call.startsWith("PUT")), "Spotify on the kitchen is left alone");
  });

  await test("a skip Sonos and the relay couldn't confirm is never sent to Spotify too", async () => {
    for (const run of [
      (trace: ControlTrace) => controlPlayback(1, { kind: "next" }, { spotify, sonos }, trace),
      (trace: ControlTrace) => controlPlaybackIn(1, place, { kind: "next" }, { spotify, sonos }, trace as never),
    ]) {
      await refusing(false);
      fakeState.rateLimit = 0;
      fakePlay(fakeState, [SPORT], "Song");
      player = spotifyOn("Sport Court", false);
      assert.equal(await sportState(), "playing");
      fakeState.rateLimit = 1000;
      await assert.rejects(() => run({}));
      assert.ok(!spotifyCalls.includes("POST /me/player/next"));
    }
  });

  await test("Sonos refusing, no relay: Pause goes to Spotify only when it's really on that room", async () => {
    for (const [speaker, restricted, works] of [["Sport Court", false, true], ["Sport Court", true, false], ["Old phone", false, false]] as const) {
      await refusing(false);
      fakeState.rateLimit = 0;
      fakePlay(fakeState, [SPORT], "Song");
      player = spotifyOn(speaker, restricted);
      assert.equal(await sportState(), "playing");
      fakeState.rateLimit = 1000;
      const trace: ControlTrace = {};
      const outcome = await controlPlayback(1, { kind: "pause" }, { spotify, sonos }, trace).then(() => "ok", (error: unknown) => controlProblem(error));
      // A phone that says it's playing is what the household is hearing on Spotify: it's asked itself, as before.
      if (speaker === "Old phone") { assert.equal(trace.via, "spotify"); continue; }
      assert.equal(outcome, works ? "ok" : "sonos:rate_limited", `${speaker} restricted=${restricted}`);
    }
  });

  await test("HomeHub's own command limit isn't passed on to Spotify", async () => {
    await refusing(false);
    fakeState.rateLimit = 0;
    fakePlay(fakeState, [SPORT], "Song");
    player = spotifyOn("Sport Court", false);
    assert.equal(await sportState(), "playing");
    try { for (let i = 0; i < 100; i += 1) takeCommandSlot(1); } catch { /* used up */ }
    spotifyCalls.length = 0;
    await assert.rejects(() => controlPlayback(1, { kind: "pause" }, { spotify, sonos }), (error: unknown) => error instanceof SonosError && error.ownLimit);
    assert.ok(!spotifyCalls.some(call => call.startsWith("PUT")));
    fresh();
  });

  await test("Sonos recovered while the polling still waits: Pause reaches Sonos at once", async () => {
    // Refused many times over, so the polling's hold is minutes long; Sonos's own pause is over.
    fakeState.rateLimit = 0;
    forgetSonosSession(1);
    await controlPlayback(1, { kind: "pause" }, { spotify, sonos });
    assert.equal(sportGroup().playback, "PLAYBACK_STATE_PAUSED");
  });
} finally {
  globalThis.fetch = original;
  await fake.close();
}

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all music control tests passed");

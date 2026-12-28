// Sonos rate-limiting HomeHub (2026-12-14: 429s, and the wall screen's places had no Sonos rooms):
// one read serves every screen for STATE_FRESH_MS, a 429 holds every caller off for Sonos's pause,
// and the rooms never vanish meanwhile (the last good ones, or after a restart the relay's).
import assert from "node:assert/strict";
import { RATE_HOLD_MAX_MS, STATE_FRESH_MS, forgetSonosCache, getSonosState, rateHoldMs, reportSpeakerEventsTo, type SpeakerEvent } from "../src/lib/kioskSonos";
import { relayPoll, resetRelays } from "../src/lib/sonosRelay";
import type { SonosTokenStore } from "../src/lib/sonosClient";
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, startFakeSonos } from "./fake-sonos.mjs";

const SPORT = "RINCON_SPORT01400";
const SPORT2 = "RINCON_SPORT201400";
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [SPORT2, "Sport Court 2"]]);
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const config = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };
let row = { refreshToken: "rt-1", sonosHouseholdId: FAKE_HOUSEHOLD, needsReconnect: false };
const store: SonosTokenStore = {
  async load() { return { ...row }; },
  async saveRefreshToken(_h, token) { row = { ...row, refreshToken: token }; },
  async markNeedsReconnect() {},
};
const events: SpeakerEvent[] = [];
reportSpeakerEventsTo(info => events.push(info));
const groupReads = () => fakeState.calls.filter((call: string) => call.endsWith("/groups")).length;

try {
  assert.ok(STATE_FRESH_MS >= 10_000, "a 4 s screen poll is served from the cache");

  // Two screens polling at once: one upstream read.
  const [a, b] = await Promise.all([getSonosState(41, config, store), getSonosState(41, config, store)]);
  assert.equal(a.rooms.length, 2);
  assert.equal(b.rooms.length, 2);
  for (let i = 0; i < 5; i++) await getSonosState(41, config, store);
  assert.equal(groupReads(), 1, "one Sonos read for every poll inside the window");

  // 429 after the cache: the last good rooms are kept, and nobody asks Sonos again during the pause.
  forgetSonosCache(41);
  // forgetSonosCache also drops the last good rooms, so prime it again first.
  await getSonosState(41, config, store);
  const before = groupReads();
  // Force a fresh read with Sonos rate-limiting.
  fakeState.rateLimit = 50;
  const { forgetSonosStateCache } = await import("../src/lib/kioskSonos");
  forgetSonosStateCache(41);
  const limited = await getSonosState(41, config, store);
  assert.equal(limited.error?.problem, "rate_limited");
  assert.deepEqual(limited.rooms.map(room => room.name).sort(), ["Sport Court", "Sport Court 2"], "rooms don't vanish");
  const afterFirst = fakeState.calls.length;
  for (let i = 0; i < 10; i++) await getSonosState(41, config, store);
  assert.equal(fakeState.calls.length, afterFirst, "held off: no calls to Sonos during its pause");
  assert.ok(groupReads() - before <= 1);
  assert.ok(events.some(event => event.event === "sonos_state" && event.outcome === "rate_limited" && event.kept === "last"), "logged with a code");
  assert.equal(events.filter(event => event.event === "sonos_state").length, 1, "once a minute, not every poll");

  // A restart (nothing kept) while rate limited. Before the relay's first poll: nothing stands in.
  forgetSonosCache(42);
  resetRelays();
  fakeState.rateLimit = 50;
  const early = await getSonosState(42, config, store);
  assert.deepEqual(early.rooms, []);
  assert.equal(events.filter(event => event.event === "sonos_state" && event.householdId === 42).at(-1)?.kept, "none");
  // The relay polls again (it sends its rooms on every poll): its rooms stand in, and the log says so at once.
  void relayPoll(42, 9, [{ uuid: SPORT, name: "Sport Court" }, { uuid: SPORT2, name: "Sport Court 2" }], [], { waitMs: 1 });
  const cold = await getSonosState(42, config, store);
  assert.equal(events.filter(event => event.event === "sonos_state" && event.householdId === 42).at(-1)?.kept, "relay", "logged when it changes, not a minute later");
  assert.equal(cold.error?.problem, "rate_limited");
  assert.deepEqual(cold.rooms.map(room => room.id).sort(), [SPORT, SPORT2], "the relay's rooms, by Sonos player id");
  assert.equal(cold.groups.length, 2);

  // Anything but busy or down (a parent must reconnect) never shows the relay's rooms.
  forgetSonosCache(43);
  void relayPoll(43, 10, [{ uuid: SPORT, name: "Sport Court" }], [], { waitMs: 1 });
  const gone = await getSonosState(43, config, { ...store, async load() { return null; } });
  assert.equal(gone.error?.problem, "not_connected");
  assert.deepEqual(gone.rooms, []);
  // Sonos limits the token endpoint too: a fresh server (no access token yet) that gets 429 on the refresh
  // pauses that household; polls in the pause send nothing, to Sonos's login or its API.
  fakeState.rateLimit = 0;
  fakeState.tokenRateLimit = 5;
  const callsBefore = fakeState.calls.length;
  const tokenFail = await getSonosState(44, config, store);
  assert.equal(tokenFail.error?.problem, "rate_limited");
  for (let i = 0; i < 10; i++) await getSonosState(44, config, store);
  assert.equal(fakeState.tokenLimited, 1, "one token request, then held off");
  assert.equal(fakeState.calls.length, callsBefore, "and no API calls");

  // Refused again and again (2026-12-24, one try a minute): the polling waits twice as long each time, up to ten
  // minutes, never less than Sonos asked for.
  assert.deepEqual([1, 2, 3, 4, 5, 50].map(n => rateHoldMs(60_000, n) / 60_000), [1, 2, 4, 8, 10, 10]);
  assert.equal(rateHoldMs(undefined, 1), 20_000);
  assert.equal(rateHoldMs(RATE_HOLD_MAX_MS * 2, 3), RATE_HOLD_MAX_MS * 2);
  {
    const realNow = Date.now;
    try {
      fakeState.tokenRateLimit = 0;
      await getSonosState(45, config, store); // a token first, so what's counted is the groups read
      fakeState.rateLimit = 100;
      let clock = realNow();
      Date.now = () => clock;
      const tries: number[] = [];
      for (let second = 0; second < 40 * 60; second += 10) {
        clock += 10_000;
        const sent = fakeState.calls.length;
        await getSonosState(45, config, store);
        if (fakeState.calls.length > sent) tries.push(second);
      }
      assert.ok(tries.length >= 3 && tries.length <= 10, `40 minutes refused: ${tries.length} tries`);
      fakeState.rateLimit = 0;
      clock += RATE_HOLD_MAX_MS + 1_000;
      assert.equal((await getSonosState(45, config, store)).error, null, "read again once Sonos answers");
    } finally { Date.now = realNow; }
  }
  // A whole day of the kitchen screen polling every 4 s (2026-12-28: HomeHub used up what Sonos allows in a day).
  {
    const { DAILY_POLL_BUDGET, POLL_OVER_BUDGET_MS } = await import("../src/lib/kioskSonos");
    const { cleanRelayGroups, forgetRelayGroups, noteRelayGroups } = await import("../src/lib/sonosRelayNowPlaying");
    const { sonosRequestsToday } = await import("../src/lib/sonosClient");
    const realNow = Date.now;
    let clock = Date.UTC(2027, 0, 11, 0, 0, 0);
    Date.now = () => clock;
    const report = (household: number, state: string) => noteRelayGroups(household, cleanRelayGroups([
      { uuid: SPORT, state, title: "Song", trackUri: "x-sonos-spotify:spotify%3atrack%3aabcdefghijklmnopqrstuv?sid=12" },
      { uuid: SPORT2, state: "STOPPED" },
    ])!, async () => ({ title: "Song", subtitle: "Band", imageUrl: null }));
    const hours = async (household: number, length: number, relay: string | null) => {
      const sent = fakeState.calls.length;
      for (let second = 0; second < length * 3600; second += 4) {
        clock += 4_000;
        if (relay && second % 20 === 0) await report(household, relay);
        await getSonosState(household, config, store, { poll: true });
      }
      return fakeState.calls.length - sent;
    };
    try {
      const quiet = await hours(46, 4, "STOPPED");
      assert.ok(quiet <= 4 * 85, `four quiet hours: ${quiet} requests (over 2,500 before)`);
      // Someone presses Play in the Sonos app: the relay sees it, and the next poll looks within STATE_FRESH_MS.
      const group = ([...fakeState.groups.values()] as Array<{ coordinatorId: string; playback: string }>).find(item => item.coordinatorId === SPORT)!;
      group.playback = "PLAYBACK_STATE_PLAYING";
      await report(46, "PLAYING");
      clock += STATE_FRESH_MS + 1_000;
      const before = groupReads();
      const now = await getSonosState(46, config, store, { poll: true });
      assert.equal(groupReads(), before + 1, "looked at once, not a minute later");
      assert.equal(now.groups.find(item => item.coordinatorId === SPORT)?.nowPlaying?.title, "Song");
      const playing = await hours(46, 4, "PLAYING");
      assert.ok(playing <= 4 * 400, `four hours of music: ${playing} requests`);
      assert.ok(quiet / 4 * 10 + playing / 4 * 14 < DAILY_POLL_BUDGET / 1.5, "a day of both leaves plenty for taps and voice");
      // Voice and commands don't get the screen's older look.
      clock += STATE_FRESH_MS + 1_000;
      await getSonosState(46, config, store);
      const looks = groupReads();
      clock += STATE_FRESH_MS + 1_000;
      await getSonosState(46, config, store);
      assert.equal(groupReads(), looks + 1);
      // No relay: sooner looks, and past the day's budget only every five minutes, until the day (UTC) is over.
      forgetRelayGroups(46);
      const lone = await hours(46, 14, null);
      assert.ok(sonosRequestsToday(46) < DAILY_POLL_BUDGET + 300, `never far past the budget: ${sonosRequestsToday(46)}`);
      assert.ok(lone > 1_000);
      clock = Date.UTC(2027, 0, 12, 0, 0, 1) + POLL_OVER_BUDGET_MS;
      assert.equal(sonosRequestsToday(46), 0, "a new day");
      assert.equal((await getSonosState(46, config, store, { poll: true })).error, null);
    } finally {
      Date.now = realNow;
      forgetRelayGroups();
    }
  }
  // Volumes kept between polls never come back after a command, and voice never lowers or restores by them.
  {
    const { runSonosCommand } = await import("../src/lib/kioskSonos");
    const group = ([...fakeState.groups.values()] as Array<{ coordinatorId: string; playback: string; volume: number }>).find(item => item.coordinatorId === SPORT)!;
    const volume = async (poll: boolean) => (await getSonosState(47, config, store, { poll })).groups.find(item => item.coordinatorId === SPORT)?.volume;
    const realNow = Date.now;
    const realFetch = globalThis.fetch;
    let clock = realNow();
    Date.now = () => clock;
    try {
      for (const playback of ["PLAYBACK_STATE_IDLE", "PLAYBACK_STATE_PLAYING"]) {
        forgetSonosCache(47);
        group.playback = playback;
        group.volume = 77;
        assert.equal(await volume(true), 77);
        // Turned down in the Sonos app: polling may show the old one for a while, voice never does.
        group.volume = 15;
        clock += 31_000;
        assert.equal(await volume(true), 77, "kept for the screen");
        assert.equal(await volume(false), 15, `voice reads it afresh right after a poll that kept it (${playback})`);
        assert.equal(await volume(true), 15, "and the screen has it from then on");
      }
      // A poll that read the volume before a command, and finishes after it.
      forgetSonosCache(47);
      group.volume = 20;
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      let reached = () => {};
      const waiting = new Promise<void>(resolve => { reached = resolve; });
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if ((init?.method ?? "GET") === "GET" && String(input).endsWith("/groupVolume")) { reached(); await held; }
        return response;
      };
      const late = getSonosState(47, config, store, { poll: true });
      await waiting;
      await runSonosCommand(47, { kind: "volume", roomId: SPORT, percent: 60 }, config, store, null);
      release();
      await late;
      globalThis.fetch = realFetch;
      assert.equal(await volume(true), 60, "the late poll doesn't put the old volume back");
      clock += 40_000;
      assert.equal(await volume(true), 60);
    } finally {
      Date.now = realNow;
      globalThis.fetch = realFetch;
    }
  }
  console.log("sonos-state-limits: ok");
} finally {
  resetRelays();
  await fake.close();
}

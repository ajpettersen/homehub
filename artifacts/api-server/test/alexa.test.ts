// Alexa (Echos as music places), against a fake Amazon (test/fake-alexa.mjs)
// and a stubbed Spotify.
import assert from "node:assert/strict";
import {
  AlexaError,
  alexaSession,
  assertAllowed,
  cleanPhrase,
  codeFromLandingUrl,
  finishAlexaSignIn,
  parseEchos,
  startAlexaSignIn,
  COOKIE_REFRESH_MS,
  type AlexaLogin,
  type AlexaStore,
} from "../src/lib/alexaClient";
import { echoKey, groupFor, splitEchoPlaces } from "../src/lib/echoPlaces";
import { forgetAlexaCache, getEchoState, phraseFor, runEchoCommand } from "../src/lib/kioskAlexa";
import { forgetMusicCache } from "../src/lib/kioskMusic";
import { runMusicOnEchos } from "../src/lib/voiceEchos";
import type { SpotifyTokenStore } from "../src/lib/spotifyClient";
// @ts-expect-error plain JS test helper
import { createFakeAlexaState, fakeSignIn, startFakeAlexa } from "./fake-alexa.mjs";

// ── The sign-in address and what comes back ──
const { url: signInUrl, pending } = startAlexaSignIn();
const signIn = new URL(signInUrl);
assert.equal(signIn.origin + signIn.pathname, "https://www.amazon.com/ap/signin");
assert.equal(signIn.searchParams.get("openid.return_to"), "https://www.amazon.com/ap/maplanding");
assert.equal(signIn.searchParams.get("openid.oa2.code_challenge_method"), "S256");
assert.equal(signIn.searchParams.get("openid.oa2.client_id"), `device:${pending.clientId}`);
assert.ok(Buffer.from(pending.clientId, "hex").toString().endsWith("#A2IVLV5VM2W81"));
assert.ok(!signInUrl.includes(pending.verifier), "the verifier stays on the server");

assert.equal(codeFromLandingUrl("https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANabcdEFGH123&x=1"), "ANabcdEFGH123");
assert.equal(codeFromLandingUrl("  https://amazon.com/ap/maplanding?openid.oa2.authorization_code=ANabcdEFGH123 "), "ANabcdEFGH123");
assert.equal(codeFromLandingUrl("https://evil.example/ap/maplanding?openid.oa2.authorization_code=ANabcdEFGH123"), null);
assert.equal(codeFromLandingUrl("http://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANabcdEFGH123"), null);
assert.equal(codeFromLandingUrl("https://www.amazon.com/ap/signin?openid.oa2.authorization_code=ANabcdEFGH123"), null);
assert.equal(codeFromLandingUrl("https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=<script>"), null);
assert.equal(codeFromLandingUrl("not a url"), null);

// ── The allow-list: only music ──
assert.doesNotThrow(() => assertAllowed("GET", "/api/devices-v2/device?cached=true"));
assert.doesNotThrow(() => assertAllowed("POST", "/api/np/command?deviceSerialNumber=G0&deviceType=A3", { type: "PauseCommand" }));
for (const [method, path] of [
  ["GET", "/api/namedLists"], // shopping and to-do lists
  ["POST", "/api/phoenix/state"], // smart home
  ["GET", "/api/notifications"],
  ["POST", "/api/behaviors/v2/automations"],
  ["GET", "/api/devices-v2/device?cached=true&x=1"],
] as const) {
  assert.throws(() => assertAllowed(method, path, {}), /not allowed/, path);
}
assert.throws(() => assertAllowed("POST", "/api/np/command?deviceSerialNumber=G0&deviceType=A3", { type: "JumpCommand" }), /not allowed/);
assert.throws(() => assertAllowed("POST", "/api/behaviors/operation/validate", { type: "Alexa.Speak" }), /not allowed/);
const sequence = (type: string) => ({ behaviorId: "PREVIEW", status: "ENABLED", sequenceJson: JSON.stringify({ startNode: { type } }) });
assert.doesNotThrow(() => assertAllowed("POST", "/api/behaviors/preview", sequence("Alexa.Music.PlaySearchPhrase")));
for (const type of ["Alexa.Speak", "Alexa.Announcement", "Alexa.SmartHome.Batch", "Alexa.Shopping.AddToCart"]) {
  assert.throws(() => assertAllowed("POST", "/api/behaviors/preview", sequence(type)), /not allowed/, type);
}
assert.throws(() => assertAllowed("POST", "/api/behaviors/preview", { ...sequence("Alexa.Music.PlaySearchPhrase"), behaviorId: "amzn1.alexa.automation.x" }), /not allowed/, "no saved routines");

assert.equal(cleanPhrase('  Hailey\'s "Mix"\n{x} '), "Hailey's Mix x");
assert.equal(cleanPhrase("a".repeat(300)).length, 120);

// ── Echos, names and places ──
const fakeState = createFakeAlexaState();
const echos = parseEchos({ devices: fakeState.devices });
assert.deepEqual(echos.map(e => `${e.name}${e.group ? " (group)" : ""}`), ["Kitchen Echo", "Basement Echo", "Downstairs (group)"], "no Fire TV, no Alexa app");
assert.equal(echoKey("the echo in the basement"), "basement");
assert.equal(echoKey("Adam's Echo Dot"), "adams");
const [kitchen, basement, downstairs] = echos;
assert.equal(groupFor([kitchen, basement], echos)?.name, "Downstairs");
assert.equal(groupFor([kitchen], echos), null);

const split = (spoken: string, heard = spoken, rooms = [{ id: "r1", name: "Sport Court" }], speakers: { id: string; name: string }[] = []) => {
  const s = splitEchoPlaces(spoken, heard, echos, rooms, speakers);
  return { echos: s.echos.map(e => e.name), rest: s.rest };
};
assert.deepEqual(split("the kitchen"), { echos: ["Kitchen Echo"], rest: null });
assert.deepEqual(split("the echo in the basement"), { echos: ["Basement Echo"], rest: null });
assert.deepEqual(split("the sport court and the kitchen"), { echos: ["Kitchen Echo"], rest: "sport court" });
assert.deepEqual(split("kitchen and basement"), { echos: ["Kitchen Echo", "Basement Echo"], rest: null });
assert.deepEqual(split("the basment"), { echos: ["Basement Echo"], rest: null }, "a typo");
assert.deepEqual(split("downstairs"), { echos: ["Downstairs"], rest: null }, "an Alexa group by name");
assert.deepEqual(split("the patio"), { echos: [], rest: "patio" }, "not an Echo: left for Sonos to answer");
assert.deepEqual(split("the kitchen", "play music"), { echos: [], rest: "kitchen" }, "the AI can't pick an Echo nobody named");
assert.deepEqual(split("kitchen", "kitchen", [{ id: "r2", name: "Kitchen" }]), { echos: [], rest: "kitchen" }, "a Sonos room spelled the same wins");
assert.deepEqual(split("kitchen echo", "kitchen echo", [{ id: "r2", name: "Kitchen" }]), { echos: ["Kitchen Echo"], rest: null }, "unless they said echo");
assert.deepEqual(split("kitchen", "kitchen", [], [{ id: "s", name: "Kitchen Echo" }]), { echos: [], rest: "Kitchen Echo" }, "Spotify sees it: keep Spotify Connect");
assert.deepEqual(splitEchoPlaces("everywhere", "play baby shark", echos, [], []).echos, [], "the AI can't pick everywhere on its own");
assert.deepEqual(split("basement echo", "alexa play baby shark"), { echos: [], rest: "basement echo" }, "saying alexa doesn't name the basement");
const everywhere = splitEchoPlaces("everywhere", "play it everywhere", echos, [{ id: "r1", name: "Sport Court" }], []);
assert.deepEqual([everywhere.echos.map(e => e.name), everywhere.rest, everywhere.everywhere], [["Kitchen Echo", "Basement Echo"], "everywhere", true]);

assert.equal(phraseFor({ type: "track", name: "Peter Pan", subtitle: "Kelsea Ballerini" }), "Peter Pan by Kelsea Ballerini");
assert.equal(phraseFor({ type: "artist", name: "Kelsea Ballerini", subtitle: "Artist" }), "songs by Kelsea Ballerini");
assert.equal(phraseFor({ type: "playlist", name: "Dinner", subtitle: "Spotify" }), "the playlist Dinner");

// ── Against the fake Amazon ──
const fake = await startFakeAlexa(fakeState);
process.env.ALEXA_WWW_URL = fake.url;
process.env.ALEXA_AUTH_URL = fake.url;
process.env.ALEXA_SITE_URL = fake.url;

let saved: { login: AlexaLogin | null; needsReconnect: boolean } | null = null;
let saves = 0;
const store: AlexaStore = {
  async load() { return saved; },
  async save(_h, login) { saves += 1; saved = { login, needsReconnect: false }; },
  async markNeedsReconnect() { if (saved) saved = { ...saved, needsReconnect: true }; },
};

const originalFetch = globalThis.fetch;
try {
  // Sign in: the parent pastes the landing address; only a matching PKCE verifier works.
  const fresh = startAlexaSignIn();
  const landing = fakeSignIn(fakeState, fresh.url.replace("https://www.amazon.com", fake.url));
  await assert.rejects(finishAlexaSignIn(landing, { ...fresh.pending, verifier: "wrong" }), (e: AlexaError) => e.problem === "bad_landing");
  const landing2 = fakeSignIn(fakeState, fresh.url, "ANsecondCode5678");
  const login = await finishAlexaSignIn(landing2, fresh.pending);
  assert.equal(login.refreshToken, "Atnr|fake-refresh-1");
  assert.match(login.cookie, /at-main=Atza\|cookie-\d+/);
  assert.equal(login.csrf, "fake-csrf-1");
  assert.equal(fakeState.registerBodies.at(-1).registration_data.app_name, "HomeHub");
  assert.deepEqual(fakeState.registerBodies.at(-1).requested_token_type, ["bearer", "website_cookies"]);
  await assert.rejects(finishAlexaSignIn(landing2, fresh.pending), (e: AlexaError) => e.problem === "bad_landing", "a code works once");
  saved = { login, needsReconnect: false };

  // Not connected / needs reconnect.
  const none: AlexaStore = { ...store, async load() { return null; } };
  await assert.rejects(alexaSession(1, none).echos(), (e: AlexaError) => e.problem === "not_connected");

  const session = alexaSession(7, store);
  assert.deepEqual((await session.echos()).map(e => e.name), ["Kitchen Echo", "Basement Echo", "Downstairs"]);

  // Play on Spotify: validated, then a PREVIEW sequence of PlaySearchPhrase on that Echo.
  await session.playOnSpotify(kitchen, "the playlist Hailey's Mix");
  assert.deepEqual(fakeState.plays.at(-1), { serial: "G090KITCHEN01", phrase: "the playlist Hailey's Mix", provider: "SPOTIFY", type: "Alexa.Music.PlaySearchPhrase" });
  await session.command(kitchen, { type: "PauseCommand" });
  assert.deepEqual(fakeState.commands.at(-1), { serial: "G090KITCHEN01", contentFocusClientId: null, type: "PauseCommand" });
  assert.equal(await session.volume(kitchen), 40);

  // Signed out on Amazon's side: fresh cookies from the refresh token once, then it works.
  fakeState.cookieValid = false;
  const savesBefore = saves;
  await session.command(kitchen, { type: "NextCommand" });
  assert.equal(saves, savesBefore + 1, "new cookies saved");
  // Cookies older than four days are refreshed before use.
  saved = { login: { ...saved!.login!, cookieAt: Date.now() - COOKIE_REFRESH_MS - 1 }, needsReconnect: false };
  await session.echos();
  assert.equal(saves, savesBefore + 2);

  // The refresh token revoked (signed out of all devices): needs a parent to reconnect, and stops trying.
  fakeState.revoked = true;
  fakeState.cookieValid = false;
  await assert.rejects(session.echos(), (e: AlexaError) => e.problem === "reconnect");
  assert.equal(saved!.needsReconnect, true);
  const callsBefore = fakeState.calls.length;
  await assert.rejects(session.echos(), (e: AlexaError) => e.problem === "reconnect");
  assert.equal(fakeState.calls.length, callsBefore, "no more calls to Amazon");
  fakeState.revoked = false;
  fakeState.cookieValid = true;
  saved = { login: { ...saved!.login!, cookieAt: 0 }, needsReconnect: false };

  // ── The wall screen's commands ──
  forgetAlexaCache(7);
  const state = await getEchoState(7, store);
  assert.equal(state.error, null);
  // Kitchen and basement together are the Downstairs group: one play, in sync.
  let done = await runEchoCommand(7, ["G090KITCHEN01", "G090BASEMENT1"], { kind: "play_phrase", phrase: "songs by Kelsea Ballerini" }, store);
  assert.deepEqual(done, { names: ["Kitchen Echo", "Basement Echo"], inSync: true });
  assert.equal(fakeState.plays.at(-1).serial, "WHAGROUP0001");
  // Volume goes to each Echo; up reads the volume first.
  done = await runEchoCommand(7, ["G090KITCHEN01"], { kind: "volume", change: "up", percent: 10 }, store);
  assert.equal(fakeState.volumes.get("G090KITCHEN01"), 50);
  await runEchoCommand(7, ["WHAGROUP0001"], { kind: "volume", change: "set", percent: 30 }, store);
  assert.equal(fakeState.volumes.get("G090KITCHEN01"), 30);
  assert.equal(fakeState.volumes.get("G090BASEMENT1"), 30);
  // Only the household's own Echos.
  const playsBefore = fakeState.plays.length;
  await assert.rejects(runEchoCommand(7, ["SOMEONEELSE1"], { kind: "pause" }, store), (e: AlexaError) => e.problem === "unknown_echo");
  await assert.rejects(runEchoCommand(7, ["FIRETV000001"], { kind: "play_phrase", phrase: "x" }, store), (e: AlexaError) => e.problem === "unknown_echo", "not a speaker");
  assert.equal(fakeState.plays.length, playsBefore);

  // ── Voice, with Spotify finding the music first ──
  let playlistTracksExplicit = false;
  const spotifyStore: SpotifyTokenStore = { async load() { return { refreshToken: "s", needsReconnect: false, spotifyUserId: "me" }; }, async saveRefreshToken() {}, async markNeedsReconnect() {} };
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
    if (!url.startsWith("https://api.spotify.com/")) return originalFetch(input, init);
    const path = new URL(url).pathname.replace(/^\/v1/, "");
    if (path === "/me/player/devices") return Response.json({ devices: [] });
    if (path === "/me/player") return new Response(null, { status: 204 });
    if (path === "/me/playlists") return Response.json({ items: [{ id: "hailey1", name: "Hailey's Mix", tracks: { total: 2 } }] });
    if (/^\/playlists\/\w+\/items$/.test(path)) return Response.json({ total: 1, items: [{ track: { type: "track", id: "t1", name: "Song", explicit: playlistTracksExplicit, uri: "spotify:track:t1", is_playable: true } }] });
    if (path === "/search") {
      const type = new URL(url).searchParams.get("type") ?? "";
      if (type === "track" && /artist:/.test(new URL(url).searchParams.get("q") ?? "")) return Response.json({ tracks: { items: [{ type: "track", id: "k1", name: "Peter Pan", explicit: false, uri: "spotify:track:k1", artists: [{ id: "kelsea", name: "Kelsea Ballerini" }], album: { images: [] } }] } });
      return Response.json({ tracks: { items: [] }, artists: { items: [{ type: "artist", id: "kelsea", name: "Kelsea Ballerini", uri: "spotify:artist:kelsea", images: [], followers: { total: 1 }, popularity: 70 }] }, albums: { items: [] }, playlists: { items: [] } });
    }
    if (path === "/artists/kelsea") return Response.json({ id: "kelsea", name: "Kelsea Ballerini", type: "artist" });
    return Response.json({ error: { status: 404 } }, { status: 404 });
  }) as typeof fetch;
  const links = { householdId: 7, spotify: { config: { clientId: "s", clientSecret: "s", redirectUri: "https://x" }, store: spotifyStore }, sonos: null, allowExplicit: async () => false };

  let result = await runMusicOnEchos({ type: "music.playlist", name: "holdy's", speaker: "kitchen", prefer: "playlist" }, [kitchen], links, store);
  assert.deepEqual(result, { done: true, reply: "Playing Hailey's Mix on the Kitchen Echo." });
  assert.equal(fakeState.plays.at(-1).phrase, "the playlist Hailey's Mix");

  result = await runMusicOnEchos({ type: "music.playlist", name: "kelsea ballerini", speaker: "kitchen and basement", prefer: "artist" }, [kitchen, basement], links, store);
  assert.equal(result.done, true);
  assert.equal(fakeState.plays.at(-1).phrase, "songs by Kelsea Ballerini");
  assert.equal(fakeState.plays.at(-1).serial, "WHAGROUP0001", "the Alexa group that matches");

  // Two Echos that aren't a group: each plays, and it says they're not in sync.
  fakeState.devices = fakeState.devices.filter((d: { serialNumber: string }) => d.serialNumber !== "WHAGROUP0001");
  forgetAlexaCache(7);
  const two = parseEchos({ devices: fakeState.devices });
  result = await runMusicOnEchos({ type: "music.playlist", name: "hailey's mix", speaker: "kitchen and basement", prefer: null }, two, links, store);
  assert.match(result.reply, /^Playing Hailey's Mix on the Kitchen Echo and the Basement Echo\. They play separately, so they won't be perfectly in sync\.$/);
  assert.deepEqual(fakeState.plays.slice(-2).map((p: { serial: string }) => p.serial), ["G090KITCHEN01", "G090BASEMENT1"]);

  // Explicit off and the playlist has an explicit song it can't skip on Alexa: refused before Alexa is asked.
  forgetMusicCache(7);
  playlistTracksExplicit = true;
  const before = fakeState.plays.length;
  result = await runMusicOnEchos({ type: "music.playlist", name: "hailey's mix", speaker: "kitchen", prefer: null }, [kitchen], links, store);
  assert.equal(result.done, false);
  assert.equal(fakeState.plays.length, before, "Alexa not asked");
  playlistTracksExplicit = false;

  result = await runMusicOnEchos({ type: "music.control", command: "pause", speaker: "kitchen" }, [kitchen], links, store);
  assert.deepEqual(result, { done: true, reply: "Paused on the Kitchen Echo." });
  result = await runMusicOnEchos({ type: "music.volume", change: "set", percent: 20, speaker: "kitchen" }, [kitchen], links, store);
  assert.deepEqual(result, { done: true, reply: "Volume 20 on the Kitchen Echo." });
  result = await runMusicOnEchos({ type: "music.control", command: "previous", speaker: "kitchen" }, [kitchen], links, store);
  assert.equal(result.done, false);

  // Too many commands in a minute: refused, nothing sent.
  const sent = fakeState.commands.length;
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    try { await runEchoCommand(7, ["G090KITCHEN01"], { kind: "pause" }, store); } catch (e) { limited = (e as AlexaError).problem === "rate_limited"; }
  }
  assert.ok(limited, "rate limited");
  assert.ok(fakeState.commands.length - sent <= 30);

  assert.deepEqual(fakeState.refused, [], "never asked Amazon for anything else");
} finally {
  globalThis.fetch = originalFetch;
  await fake.close();
}

console.log("alexa tests passed");

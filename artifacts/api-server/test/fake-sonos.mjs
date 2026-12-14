// A pretend Sonos (login + Control API) for tests and local UI work. It keeps
// a little house of speakers in memory and regroups them the way Sonos does
// (adds first, then removes; group ids change on every regroup).
//
// Tests: `import { startFakeSonos } from "./fake-sonos.mjs"`.
// By hand: `node artifacts/api-server/test/fake-sonos.mjs [port]` (default
// 5071), then start the API server with
//   SONOS_CLIENT_ID=fake SONOS_CLIENT_SECRET=fake \
//   SONOS_LOGIN_URL=http://127.0.0.1:5071/login/v3 \
//   SONOS_API_URL=http://127.0.0.1:5071/control/api/v1
// Connecting in Settings then "signs in" instantly. Never used in production.

import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

export const FAKE_CLIENT_ID = "fake";
export const FAKE_CLIENT_SECRET = "fake";
export const FAKE_HOUSEHOLD = "Sonos_fakeHouse.1";

const DEFAULT_ROOMS = [
  ["RINCON_KITCHEN01400", "Kitchen"],
  ["RINCON_LIVING01400", "Living Room"],
  ["RINCON_BASEMENT01400", "Basement"],
  ["RINCON_UPSTAIRS01400", "Upstairs"],
  ["RINCON_PATIO01400", "Patio"],
];

export function createFakeSonosState(rooms = DEFAULT_ROOMS) {
  const state = {
    players: rooms.map(([id, name]) => ({ id, name })),
    /** groupId → { coordinatorId, playerIds, playback, volume, track } */
    groups: new Map(),
    nextGroup: 1,
    refreshCount: 0,
    refreshToken: "rt-1",
    /** Set true to make the next refresh answer invalid_grant. */
    revoke: false,
    /** Set to a number to make the next N API calls answer 429. */
    rateLimit: 0,
    /** Every Control API call, "METHOD path". */
    calls: [],
    lastBodies: [],
    refusePause: false,
    delayMs: 0,
    musicStopsWithCoordinator: false,
    muted: new Set(),
    /** Sonos Favorites (saved in the Sonos app) and Sonos playlists. */
    favorites: [
      { id: "fav-1", name: "Hailey's Mix", description: "Spotify playlist", service: { name: "Spotify", id: "9" } },
      { id: "fav-2", name: "Dinner Jazz", description: "Spotify playlist", service: { name: "Spotify", id: "9" } },
      { id: "fav-3", name: "Kids Radio", description: "Station", service: { name: "TuneIn", id: "254" } },
    ],
    sonosPlaylists: [{ id: "SQ:1", name: "Party Mix", type: "playlist", trackCount: 40 }],
  };
  for (const { id } of state.players) newGroup(state, [id], { playback: "PLAYBACK_STATE_IDLE", volume: 20, track: null });
  return state;
}

function newGroup(state, playerIds, music) {
  for (const [gid, group] of state.groups) {
    group.playerIds = group.playerIds.filter(p => !playerIds.includes(p));
    if (group.playerIds.length === 0) state.groups.delete(gid);
    else if (!group.playerIds.includes(group.coordinatorId)) group.coordinatorId = group.playerIds[0];
  }
  const id = `${playerIds[0]}:${state.nextGroup++}`;
  state.groups.set(id, { coordinatorId: playerIds[0], playerIds: [...playerIds], ...music });
  return id;
}

/** Puts `playerIds` in one group, playing `title`. */
export function fakePlay(state, playerIds, title = "Here Comes the Sun", artist = "The Beatles") {
  return newGroup(state, playerIds, {
    playback: "PLAYBACK_STATE_PLAYING",
    volume: 30,
    track: { name: title, artist: { name: artist }, album: { name: "Abbey Road" }, imageUrl: "https://i.scdn.co/image/fake", service: { name: "Spotify" } },
  });
}

function groupsBody(state) {
  return {
    groups: [...state.groups].map(([id, g]) => ({
      id,
      name: g.playerIds.length > 1
        ? `${state.players.find(p => p.id === g.coordinatorId).name} + ${g.playerIds.length - 1}`
        : state.players.find(p => p.id === g.coordinatorId).name,
      coordinatorId: g.coordinatorId,
      playbackState: g.playback,
      playerIds: g.playerIds,
    })),
    players: state.players.map(p => ({ id: p.id, name: p.name, capabilities: ["PLAYBACK", "CLOUD"] })),
  };
}

function regroup(state, groupId, add, remove) {
  const group = state.groups.get(groupId);
  const keep = [...new Set([...group.playerIds, ...add])].filter(p => !remove.includes(p));
  const music = { playback: group.playback, volume: group.volume, track: group.track };
  state.groups.delete(groupId);
  // Players removed from a group end up on their own, silent.
  for (const p of group.playerIds.filter(p => !keep.includes(p))) newGroup(state, [p], { playback: "PLAYBACK_STATE_IDLE", volume: 20, track: null });
  if (keep.length === 0) return null;
  // The coordinator stays if it's still in; otherwise the music moves to a player that stays.
  const ordered = keep.includes(group.coordinatorId) ? [group.coordinatorId, ...keep.filter(p => p !== group.coordinatorId)] : keep;
  // A test can make the music stop when its coordinator leaves (unconfirmed how real Sonos treats Spotify Connect).
  if (state.musicStopsWithCoordinator && !keep.includes(group.coordinatorId)) return newGroup(state, ordered, { ...music, playback: "PLAYBACK_STATE_PAUSED" });
  return newGroup(state, ordered, music);
}

function readBody(req) {
  return new Promise(resolve => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => resolve(raw));
  });
}

export function handleFakeSonos(state) {
  return async (req, res) => {
    const url = new URL(req.url, "http://fake");
    const raw = await readBody(req);
    // Like a real network round trip, when a test wants to measure how many happen one after another.
    if (state.delayMs && !url.pathname.startsWith("/login")) await new Promise(done => setTimeout(done, state.delayMs));
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };

    // ── login ──
    if (url.pathname === "/login/v3/oauth") {
      // Stand-in for Sonos's consent page: say yes straight away.
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("code", "fake-code");
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { Location: back.toString() });
      res.end();
      return;
    }
    if (url.pathname === "/login/v3/oauth/access" && req.method === "POST") {
      const expected = `Basic ${Buffer.from(`${FAKE_CLIENT_ID}:${FAKE_CLIENT_SECRET}`).toString("base64")}`;
      if (req.headers.authorization !== expected) return send(401, { error: "invalid_client" });
      // `state.tokenRateLimit`: the next N token requests answer 429 (Sonos limits per client key).
      if (state.tokenRateLimit > 0) {
        state.tokenRateLimit -= 1;
        state.tokenLimited = (state.tokenLimited ?? 0) + 1;
        return send(429, { error: "rate_limited" }, { "Retry-After": "30" });
      }
      const form = new URLSearchParams(raw);
      if (form.get("grant_type") === "authorization_code") {
        if (form.get("code") !== "fake-code") return send(400, { error: "invalid_grant" });
        return send(200, { access_token: "at-0", token_type: "Bearer", expires_in: 86400, refresh_token: state.refreshToken, scope: "playback-control-all" });
      }
      if (form.get("grant_type") === "refresh_token") {
        if (state.revoke || form.get("refresh_token") !== state.refreshToken) return send(400, { error: "invalid_grant" });
        state.refreshCount += 1;
        // Rotate, so the tests prove the new one is saved and used.
        state.refreshToken = `rt-${state.refreshCount + 1}`;
        return send(200, { access_token: `at-${state.refreshCount}`, token_type: "Bearer", expires_in: 86400, refresh_token: state.refreshToken, scope: "playback-control-all" });
      }
      return send(400, { error: "unsupported_grant_type" });
    }

    // ── control ──
    const prefix = "/control/api/v1";
    if (!url.pathname.startsWith(prefix)) return send(404, { errorCode: "ERROR_UNSUPPORTED_NAMESPACE" });
    const path = url.pathname.slice(prefix.length);
    state.calls.push(`${req.method} ${path}`);
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return send(400, { errorCode: "ERROR_INVALID_SYNTAX" }); }
    state.lastBodies.push(body);
    if (!/^Bearer at-\d+$/.test(req.headers.authorization ?? "")) return send(401, { errorCode: "ERROR_NOT_AUTHORIZED" });
    if (req.headers["x-sonos-api-key"] !== FAKE_CLIENT_ID) return send(401, { errorCode: "ERROR_NOT_AUTHORIZED" });
    if (state.rateLimit > 0) {
      state.rateLimit -= 1;
      return send(429, { errorCode: "ERROR_RATE_LIMITED" }, { "Retry-After": "2" });
    }

    // `state.emptyHouseholds`: other Sonos systems on the account with no rooms, listed first.
    const empty = state.emptyHouseholds ?? [];
    if (req.method === "GET" && path === "/households") return send(200, { households: [...empty.map(id => ({ id })), { id: FAKE_HOUSEHOLD }] });
    if (req.method === "GET" && empty.some(id => path === `/households/${id}/groups`)) return send(200, { groups: [], players: [] });
    if (req.method === "GET" && path === `/households/${FAKE_HOUSEHOLD}/groups`) return send(200, groupsBody(state));
    if (req.method === "GET" && path === `/households/${FAKE_HOUSEHOLD}/favorites`) return send(200, { version: "v1", items: state.favorites });
    if (req.method === "GET" && path === `/households/${FAKE_HOUSEHOLD}/playlists`) return send(200, { version: "v1", playlists: state.sonosPlaylists });

    const volume = /^\/players\/([^/]+)\/playerVolume$/.exec(path);
    if (volume && req.method === "GET") return send(200, { volume: 20, muted: state.muted.has(decodeURIComponent(volume[1])), fixed: false });
    const player = /^\/players\/([^/]+)\/playerVolume\/mute$/.exec(path);
    if (player && req.method === "POST") {
      const id = decodeURIComponent(player[1]);
      if (!state.players.some(p => p.id === id)) return send(404, { errorCode: "ERROR_INVALID_OBJECT_ID" });
      if (body.muted) state.muted.add(id); else state.muted.delete(id);
      return send(200, {});
    }
    const match = /^\/groups\/([^/]+)\/(.+)$/.exec(path);
    if (!match) return send(404, { errorCode: "ERROR_UNSUPPORTED_NAMESPACE" });
    const groupId = decodeURIComponent(match[1]);
    const action = match[2];
    const group = state.groups.get(groupId);
    if (!group) return send(404, { errorCode: "ERROR_GROUP_CHANGED", reason: "group gone" });

    if (req.method === "GET" && action === "groupVolume") return send(200, { volume: group.volume, muted: false, fixed: false });
    if (req.method === "GET" && action === "playbackMetadata") {
      return send(200, group.track ? { container: { name: "Beatles Radio", type: "playlist", service: { name: "Spotify" } }, currentItem: { track: group.track } } : {});
    }
    if (req.method === "GET" && action === "playback") {
      const modes = group.playModes ?? { shuffle: false, repeat: false, repeatOne: false, crossfade: false };
      return send(200, { playbackState: group.playback, playModes: modes, positionMillis: group.track ? 61_000 : 0 });
    }
    if (req.method !== "POST") return send(404, { errorCode: "ERROR_UNSUPPORTED_NAMESPACE" });
    switch (action) {
      case "playback/playMode": {
        const modes = body.playModes;
        if (!modes || typeof modes !== "object") return send(400, { errorCode: "ERROR_INVALID_PARAMETER" });
        group.playModes = { shuffle: false, repeat: false, repeatOne: false, crossfade: false, ...(group.playModes ?? {}), ...modes };
        return send(200, {});
      }
      case "playback/play":
        if (!group.track) return send(499, { errorCode: "ERROR_PLAYBACK_NO_CONTENT" });
        group.playback = "PLAYBACK_STATE_PLAYING";
        return send(200, {});
      case "playback/pause":
        // Some live stations can't be paused.
        if (state.refusePause) return send(499, { errorCode: "ERROR_DISALLOWED_BY_POLICY" });
        group.playback = group.track ? "PLAYBACK_STATE_PAUSED" : "PLAYBACK_STATE_IDLE";
        return send(200, {});
      case "playback/skipToPreviousTrack":
        if (!group.track) return send(499, { errorCode: "ERROR_PLAYBACK_NO_CONTENT" });
        group.track = { ...group.track, name: `${group.track.name} (previous)` };
        return send(200, {});
      case "playback/skipToNextTrack":
        if (!group.track) return send(499, { errorCode: "ERROR_PLAYBACK_NO_CONTENT" });
        group.track = { ...group.track, name: `${group.track.name} (next)` };
        return send(200, {});
      case "groupVolume":
        if (typeof body.volume !== "number" || body.volume > 100) return send(400, { errorCode: "ERROR_INVALID_PARAMETER" });
        group.volume = Math.max(0, Math.round(body.volume));
        return send(200, {});
      case "groupVolume/relative":
        if (typeof body.volumeDelta !== "number") return send(400, { errorCode: "ERROR_INVALID_PARAMETER" });
        group.volume = Math.max(0, Math.min(100, group.volume + body.volumeDelta));
        return send(200, {});
      case "favorites":
      case "playlists": {
        const list = action === "favorites" ? state.favorites : state.sonosPlaylists;
        const id = action === "favorites" ? body.favoriteId : body.playlistId;
        const item = list.find(entry => entry.id === id);
        if (!item) return send(400, { errorCode: "ERROR_INVALID_OBJECT_ID" });
        group.track = { name: item.name, artist: { name: "Various" }, album: { name: item.name }, imageUrl: null, service: { name: item.service?.name ?? "Sonos" } };
        group.playback = body.playOnCompletion ? "PLAYBACK_STATE_PLAYING" : "PLAYBACK_STATE_IDLE";
        return send(200, {});
      }
      case "groups/modifyGroupMembers": {
        const add = Array.isArray(body.playerIdsToAdd) ? body.playerIdsToAdd : [];
        const remove = Array.isArray(body.playerIdsToRemove) ? body.playerIdsToRemove : [];
        if ([...add, ...remove].some(p => !state.players.some(player => player.id === p))) return send(400, { errorCode: "ERROR_INVALID_OBJECT_ID" });
        const id = regroup(state, groupId, add, remove);
        return send(200, { group: id ? groupsBody(state).groups.find(g => g.id === id) : null });
      }
      default:
        return send(404, { errorCode: "ERROR_UNSUPPORTED_NAMESPACE" });
    }
  };
}

/** Starts the fake on a free port (or `port`). Resolves to { state, url, close }. */
export function startFakeSonos({ port = 0, state = createFakeSonosState() } = {}) {
  const server = createServer(handleFakeSonos(state));
  return new Promise(resolve => {
    server.listen(port, "127.0.0.1", () => {
      const { port: actual } = server.address();
      const base = `http://127.0.0.1:${actual}`;
      resolve({
        state,
        loginUrl: `${base}/login/v3`,
        apiUrl: `${base}/control/api/v1`,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

// (Bundled into a test, import.meta.url is the test bundle, so this stays off.)
if (import.meta.url.endsWith("/fake-sonos.mjs") && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2] ?? 5071);
  const state = createFakeSonosState();
  fakePlay(state, ["RINCON_KITCHEN01400", "RINCON_LIVING01400"]);
  const fake = await startFakeSonos({ port, state });
  console.log(`Fake Sonos on ${fake.loginUrl.replace("/login/v3", "")}`);
  console.log(`  SONOS_LOGIN_URL=${fake.loginUrl} SONOS_API_URL=${fake.apiUrl} SONOS_CLIENT_ID=fake SONOS_CLIENT_SECRET=fake`);
}

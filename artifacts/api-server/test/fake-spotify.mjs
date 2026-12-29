// A pretend Spotify for local tests: the accounts token endpoint and the few
// Web API calls the wall screen's music uses (search, a song, the player,
// speakers, the account's playlists). Point HomeHub at it with
// SPOTIFY_ACCOUNTS_URL=<url> and SPOTIFY_API_URL=<url>/v1 (both ignored in
// production). Plain JS so a test can start it before HomeHub's Spotify
// client reads those variables.
//
// Search answers come from `searches` (a lowercased query → the tracks, in
// Spotify's order); a `track:"…" artist:"…"` search is answered from the
// catalogue the way Spotify's field filters work: the name contains the
// words, one of the artists is that artist.

import { createServer } from "node:http";

/** A Spotify track object, as search and /tracks/{id} return it. */
export function fakeTrack(id, name, explicit, artists, album = name) {
  return {
    type: "track", id, name, uri: `spotify:track:${id}`,
    ...(explicit === undefined ? {} : { explicit }),
    artists: artists.map(([artistId, artistName]) => ({ id: artistId, name: artistName })),
    album: { name: album, images: [] },
  };
}

const plain = value => value.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

export function createFakeSpotifyState() {
  return {
    /** Every track by id: what /tracks/{id} and field-filter searches see. */
    catalogue: new Map(),
    /** Lowercased query → tracks, in order. */
    searches: new Map(),
    devices: [{ id: "sp-kitchen", name: "Kitchen", type: "Speaker", is_active: true, volume_percent: 30 }],
    /** What GET /me/player answers; null = nothing playing (204). */
    player: null,
    playlists: [],
    /** Answer 429 while > 0 (counted down per call; Infinity = always), with this Retry-After (seconds; null = none). */
    refuse: 0,
    retryAfter: null,
    /** Which calls `refuse` is about: every one, unless set. */
    refuseOnly: null,
    /** The 429's `reason`, as Spotify's player errors carry one. */
    refuseReason: null,
    /** Path → a promise the answer waits for (or null): a slow one. A refusal never waits. Second argument: the method. */
    hold: null,
    /** Answer this HTTP status to everything instead (an outage). */
    down: null,
    /** "METHOD /path?query" for every API call. */
    calls: [],
    /** The body of every play. */
    plays: [],
  };
}

export function addTracks(state, ...tracks) {
  for (const track of tracks) state.catalogue.set(track.id, track);
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function search(state, query, types) {
  const filter = /^track:"([^"]*)"\s+artist:"([^"]*)"$/.exec(query.trim());
  let tracks;
  if (filter) {
    const [name, artist] = [plain(filter[1]), plain(filter[2])];
    tracks = [...state.catalogue.values()].filter(track =>
      ` ${plain(track.name)} `.includes(` ${name} `) && track.artists.some(entry => plain(entry.name) === artist));
  } else {
    tracks = state.searches.get(query.toLowerCase()) ?? [];
  }
  const body = { tracks: { items: tracks.slice(0, 10) } };
  if (types.includes("artist")) body.artists = { items: [] };
  if (types.includes("album")) body.albums = { items: [] };
  if (types.includes("playlist")) body.playlists = { items: [] };
  return body;
}

export function handleFakeSpotify(state) {
  return (req, res) => {
    const url = new URL(req.url, "http://fake");
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", async () => {
      if (url.pathname === "/api/token") return json(res, 200, { access_token: "fake-access", expires_in: 3600 });
      const path = url.pathname.replace(/^\/v1/, "");
      state.calls.push(`${req.method} ${path}${url.search}`);
      if (state.down) return json(res, state.down, { error: { status: state.down, message: "Service unavailable" } });
      if (state.refuse > 0 && (!state.refuseOnly || state.refuseOnly(req.method, path))) {
        state.refuse--;
        res.writeHead(429, { "Content-Type": "application/json", ...(state.retryAfter === null ? {} : { "Retry-After": String(state.retryAfter) }) });
        return res.end(JSON.stringify({ error: { status: 429, message: "API rate limit exceeded", ...(state.refuseReason ? { reason: state.refuseReason } : {}) } }));
      }
      await state.hold?.(path, req.method);
      if (req.method === "GET" && path === "/search") {
        return json(res, 200, search(state, url.searchParams.get("q") ?? "", (url.searchParams.get("type") ?? "").split(",")));
      }
      const song = /^\/tracks\/(\w+)$/.exec(path);
      if (req.method === "GET" && song) {
        const track = state.catalogue.get(song[1]);
        return track ? json(res, 200, track) : json(res, 404, { error: { status: 404, message: "Non existing id" } });
      }
      if (req.method === "GET" && path === "/me/player" && state.player) return json(res, 200, state.player);
      if (req.method === "GET" && path === "/me/player") { res.writeHead(204); return res.end(); }
      if (req.method === "GET" && path === "/me/player/devices") return json(res, 200, { devices: state.devices });
      if (req.method === "GET" && path === "/me/playlists") return json(res, 200, { items: state.playlists });
      if (req.method === "PUT" && path === "/me/player/play") {
        const raw = Buffer.concat(chunks).toString("utf8");
        state.plays.push({ query: url.search, body: raw ? JSON.parse(raw) : null });
        res.writeHead(204);
        return res.end();
      }
      if (/^\/me\/player\/(pause|next|previous|volume|shuffle|repeat)$/.test(path) && req.method !== "GET") { res.writeHead(204); return res.end(); }
      if (req.method === "PUT" && path === "/me/player") { res.writeHead(204); return res.end(); }
      return json(res, 404, { error: { status: 404, message: "Not found" } });
    });
  };
}

export function startFakeSpotify({ port = 0, state = createFakeSpotifyState() } = {}) {
  const server = createServer(handleFakeSpotify(state));
  return new Promise(resolve => {
    server.listen(port, "127.0.0.1", () => {
      const { port: bound } = server.address();
      const url = `http://127.0.0.1:${bound}`;
      resolve({ state, url, apiUrl: `${url}/v1`, close: () => new Promise(done => server.close(done)) });
    });
  });
}

// The gym screen's lock and music rooms end to end, through the real app:
// pairing with the key, Settings → Wall screen → Screens (a household admin's
// sign-in), and the screen's own /api/kiosk/gym/* and workout routes, against
// the fake Sonos and a stubbed Spotify. Covers: before 0148 the gym screen
// works as it did; a locked screen gets no workouts (nor its people's photos)
// but its music works; 5 wrong PINs lock it, without touching the exit PIN's
// lock; the music rooms are ticked in Settings from Sonos's own list (two
// rooms, as AJ's "Sport Court" and "Sport Court 2"), a play groups them and
// the controls reach that group; music routes ignore any room in the request;
// an explicit song, and a play Spotify can't reach, are answered through the
// gym's route exactly as through the kitchen's, without waking a room or
// borrowing an idle one Spotify lists; home and gym screens can't
// use each other's routes; a HEAD or GET never keeps the workouts unlocked;
// a volume set at the gym while Homie talks in the kitchen leaves the
// kitchen's music to come back; switched to Home and back, the screen keeps
// its PIN, wrong tries and rooms and locks at once; removing it deletes them.
//
// Real Postgres: a throwaway schema copied from the database DATABASE_URL
// points at (tables, indexes and foreign keys, no rows), dropped at the end.
// No session, screen or pairing row is written anywhere else.
// Run: pnpm --filter @workspace/api-server run test:kiosk-gym
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import type PgModule from "pg";
import { relayPoll, resetRelays } from "../src/lib/sonosRelay";
import { FAKE_HOUSEHOLD, createFakeSonosState, fakePlay, startFakeSonos } from "./fake-sonos.mjs";

const pg = createRequire(path.resolve(process.cwd(), "../../lib/db/package.json"))("pg") as typeof PgModule;

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must point at a development database");
const schema = `kiosk_gym_test_${crypto.randomUUID().replaceAll("-", "")}`;
const migration = await readFile(path.resolve(process.cwd(), "../../lib/db/migrations/0148_gym_screen_settings.sql"), "utf8");

const PAIRING_KEY = `gym-test-key-${crypto.randomBytes(8).toString("hex")}`;
const SPORT = "RINCON_SPORT01400";
const SPORT2 = "RINCON_SPORT201400";
const KITCHEN = "RINCON_KITCHEN01400";
const PLAYLIST = "GymMix1234567890";
const EXPLICIT_TRACK = "ExplicitSong123456789A";

const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
let server: import("node:http").Server | null = null;
let closePool: (() => Promise<void>) | null = null;
let closeSonos: (() => Promise<void>) | null = null;
const originalFetch = globalThis.fetch;
let failed = false;

try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const tables = (await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'kiosk_gym%'`)).rows as Array<{ tablename: string }>;
  for (const { tablename } of tables) {
    await admin.query(`CREATE TABLE "${schema}"."${tablename}" (LIKE public."${tablename}" INCLUDING ALL)`);
  }
  await admin.query(`SET search_path TO public`);
  const foreignKeys = (await admin.query(`
    SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text NOT LIKE 'kiosk_gym%'
  `)).rows as Array<{ tbl: string; conname: string; def: string }>;
  await admin.query(`SET search_path TO "${schema}"`);
  for (const fk of foreignKeys) {
    await admin.query(`ALTER TABLE ${fk.tbl} ADD CONSTRAINT "${fk.conname}" ${fk.def}`);
  }
  await admin.query(`
    INSERT INTO households (id, name) VALUES (1, 'Gym test'), (2, 'Neighbors test');
    INSERT INTO family_members (id, household_id, name, role, avatar_initials) VALUES
      (1, 1, 'Parent', 'parent', 'P'), (2, 1, 'Other parent', 'parent', 'O'), (3, 1, 'Kid', 'child', 'K'), (10, 2, 'Neighbor', 'parent', 'N');
    INSERT INTO user_profiles (clerk_id, household_id, role, is_admin, linked_family_member_id) VALUES
      ('user_parent', 1, 'family', true, 1), ('user_other', 1, 'family', false, 2), ('user_neighbor', 2, 'family', true, 10);
    INSERT INTO user_credentials (clerk_id, email) VALUES
      ('user_parent', 'parent@gym-test.example'), ('user_other', 'other@gym-test.example'), ('user_neighbor', 'n@gym-test.example');
  `);
  const tokens: Record<string, string> = {};
  for (const who of ["parent", "other", "neighbor"]) {
    tokens[who] = crypto.randomBytes(32).toString("base64url");
    await admin.query(
      `INSERT INTO user_sessions (token_hash, clerk_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [crypto.createHash("sha256").update(tokens[who]).digest("hex"), `user_${who}`],
    );
  }

  // The fake Sonos (the Sport Court, Sport Court 2 and a Kitchen), reached where the real one is: production
  // ignores the URL overrides, so Sonos's and Spotify's own addresses are answered here. Spotify lists the
  // Sport Court and the Kitchen, not Sport Court 2, until it lists none of them (a room not set up for it).
  const sonosState = createFakeSonosState([[SPORT, "Sport Court"], [SPORT2, "Sport Court 2"], [KITCHEN, "Kitchen"]]);
  const sonosFake = await startFakeSonos({ state: sonosState });
  closeSonos = sonosFake.close;
  const spotifyCalls: string[] = [];
  let spotifyPlayer: unknown = null;
  const SPEAKERS = [
    { id: "sp-sport", name: "Sport Court", type: "Speaker", is_active: false, volume_percent: 30 },
    { id: "sp-kitchen", name: "Kitchen", type: "Speaker", is_active: false, volume_percent: 30 },
    { id: "sp-phone", name: "A phone", type: "Smartphone", is_active: false, volume_percent: 50 },
  ];
  let spotifyDevices = SPEAKERS;
  globalThis.fetch = (async (input: URL | string | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.sonos.com/login/v3")) return originalFetch(url.replace("https://api.sonos.com/login/v3", sonosFake.loginUrl), init);
    if (url.startsWith("https://api.ws.sonos.com/control/api/v1")) return originalFetch(url.replace("https://api.ws.sonos.com/control/api/v1", sonosFake.apiUrl), init);
    if (url.startsWith("https://accounts.spotify.com/")) return Response.json({ access_token: "sat", expires_in: 3600 });
    if (url.startsWith("https://api.spotify.com/")) {
      const parsed = new URL(url);
      const route = parsed.pathname.replace(/^\/v1/, "");
      spotifyCalls.push(`${init?.method ?? "GET"} ${route}${parsed.search}`);
      if (route === "/me/player") return spotifyPlayer ? Response.json(spotifyPlayer) : new Response(null, { status: 204 });
      if (route === "/me/player/devices") return Response.json({ devices: spotifyDevices });
      if (route === "/me/playlists") return Response.json({ items: [{ id: PLAYLIST, name: "Workout mix", images: [], tracks: { total: 1 }, owner: { id: "me" } }] });
      if (route === `/playlists/${PLAYLIST}/items`) return Response.json({ items: [{ item: { type: "track", id: "TrackClean1", explicit: false } }], total: 1 });
      if (route === "/search") return Response.json({ tracks: { items: [] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [] } });
      // What a play means is read fresh from Spotify: this song is explicit, whatever the screen says.
      if (route === `/tracks/${EXPLICIT_TRACK}`) return Response.json({ id: EXPLICIT_TRACK, type: "track", name: "Loud song", explicit: true, is_playable: true, artists: [], album: { images: [] }, duration_ms: 1 });
      return new Response(null, { status: 204 });
    }
    return originalFetch(input as never, init);
  }) as typeof fetch;

  const separator = baseUrl.includes("?") ? "&" : "?";
  process.env.DATABASE_URL = `${baseUrl}${separator}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
  process.env.NODE_ENV = "production";
  process.env.LOG_LEVEL = process.env.KIOSK_GYM_TEST_LOG ?? "silent";
  process.env.KIOSK_PAIRING_KEY = PAIRING_KEY;
  process.env.KIOSK_HOUSEHOLD_ID = "1";
  process.env.SPOTIFY_CLIENT_ID = "fake";
  process.env.SPOTIFY_CLIENT_SECRET = "fake";
  process.env.SONOS_CLIENT_ID = "fake";
  process.env.SONOS_CLIENT_SECRET = "fake";
  delete process.env.HOMEHUB_AGENT_API_KEY;
  // The unlock lasts 10 minutes, except from 6 to 10 AM Central (test:gym-sections covers those): run in the morning,
  // this test's clock is moved past them.
  const { gymIdleAt } = await import("../src/lib/gymHours");
  const clock = Date.now;
  const TEN_MINUTES = 10 * 60_000;
  let ahead = 0;
  while ([0, TEN_MINUTES, 3 * TEN_MINUTES].some(on => gymIdleAt(clock() + ahead + on) !== clock() + ahead + on + TEN_MINUTES && gymIdleAt(clock() + ahead + on) - (clock() + ahead + on) > TEN_MINUTES + 1000)) ahead += 60 * 60_000;
  if (ahead) Date.now = () => clock() + ahead;
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const { saveSpotifyConnection } = await import("../src/lib/spotifyConnection");
  const { saveSonosConnection } = await import("../src/lib/sonosConnection");
  const { SPOTIFY_WAKE, forgetSonosCache, forgetSonosFavorites, forgetSpotifyWake, spotifyWakeFailed } = await import("../src/lib/kioskSonos");
  const { forgetSonosSession } = await import("../src/lib/sonosClient");
  const { forgetMusicCache } = await import("../src/lib/kioskMusic");
  const { forgetPlaybackHolds } = await import("../src/lib/playbackHold");
  const { gymPinLocked, unlockGymScreen } = await import("../src/lib/gymScreen");
  SPOTIFY_WAKE.gapMs = 5;
  closePool = () => pool.end();
  await saveSpotifyConnection(1, { spotifyUserId: "me", displayName: null, refreshToken: "s-rt", scopes: "user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private", connectedBy: "user_parent" });
  await saveSonosConnection(1, { sonosHouseholdId: FAKE_HOUSEHOLD, refreshToken: "rt-1", connectedBy: "user_parent" });
  server = app.listen(0);
  await new Promise(resolve => server!.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  type Who = "parent" | "other" | "neighbor" | "none" | { screen: string };
  const call = async (method: string, url: string, body?: unknown, who: Who = "parent") => {
    const headers: Record<string, string> = {};
    if (typeof who === "object") headers.cookie = `homehub_kiosk=${who.screen}`;
    else if (who !== "none") headers.cookie = `homehub_session=${tokens[who]}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await originalFetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: response.status, body: parsed, headers: response.headers, text };
  };
  const ok = (result: { status: number; body: unknown }, status: number, what: string) => {
    assert.equal(result.status, status, `${what}: ${result.status} ${JSON.stringify(result.body)?.slice(0, 300)}`);
    return result.body as any;
  };
  /** Pairs a new screen with the key, the way a tablet does; resolves to its cookie's value. */
  const pair = async () => {
    const response = await originalFetch(`${base}/kiosk/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: PAIRING_KEY }) });
    assert.equal(response.status, 200, "pairing");
    const cookie = response.headers.getSetCookie().find(line => line.startsWith("homehub_kiosk="));
    assert.ok(cookie, "a pairing cookie");
    return cookie.split(";")[0].slice("homehub_kiosk=".length);
  };
  const gymRow = async (screenId: string) => (await admin.query(`SELECT * FROM kiosk_gym_settings WHERE screen_id = $1`, [screenId])).rows[0] ?? null;
  const groupOf = (id: string) => [...sonosState.groups.values()].find((g: { playerIds: string[] }) => g.playerIds.includes(id)) as { playback: string; volume: number };

  const gymCookie = await pair();
  const homeCookie = await pair();
  const gym = { screen: gymCookie };
  const home = { screen: homeCookie };
  const screens = ok(await call("GET", "/household/kiosk-screens"), 200, "list screens").screens as Array<{ id: string; role: string }>;
  assert.equal(screens.length, 2);
  // Which row is the gym's: the one its cookie names (s.<id>.<expiry>.<sig>).
  const gymId = decodeURIComponent(gymCookie).split(".")[1];
  const homeId = decodeURIComponent(homeCookie).split(".")[1];
  assert.ok(screens.some(screen => screen.id === gymId) && screens.some(screen => screen.id === homeId));
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "workout", memberIds: [1, 2] }), 200, "make it the gym screen");

  // --- Before 0148: the gym screen works as it did (no lock, no music), Settings says 503 ---
  {
    const list = ok(await call("GET", "/household/kiosk-screens"), 200, "list before 0148");
    assert.equal(list.gymReady, false);
    const lock = ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 200, "lock before 0148");
    assert.deepEqual([lock.pinSet, lock.locked], [false, false]);
    ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 200, "workouts before 0148");
    const music = ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "music before 0148");
    assert.deepEqual([music.place, music.problem], [null, "no_place"]);
    ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }), 503, "PIN before 0148");
    ok(await call("PUT", `/household/kiosk-screens/${gymId}/music-rooms`, { roomIds: [] }), 503, "music rooms before 0148");
    ok(await call("PUT", `/household/kiosk-screens/${gymId}/music-rooms`, { roomIds: [SPORT] }), 503, "music rooms before 0148");
  }
  await admin.query(migration);
  await admin.query(migration); // safe to run twice

  // --- Each screen only its own routes ----------------------------------------------
  for (const url of ["/kiosk/gym/lock", "/kiosk/gym/music", "/kiosk/gym/music/search?q=x", "/kiosk/workout/today", "/kiosk/gym/weather"]) {
    ok(await call("GET", url, undefined, home), 403, `home screen GET ${url}`);
  }
  for (const url of ["/kiosk/gym/unlock", "/kiosk/gym/lock", "/kiosk/gym/still-here", "/kiosk/gym/music/pause"]) {
    ok(await call("POST", url, { pin: "2468" }, home), 403, `home screen POST ${url}`);
  }
  for (const url of ["/kiosk/summary?timezone=America/Chicago", "/kiosk/music"]) {
    ok(await call("GET", url, undefined, gym), 403, `gym screen GET ${url}`);
  }
  ok(await call("POST", "/kiosk/music/pause", {}, gym), 403, "gym screen on the kitchen's music");
  ok(await call("POST", "/kiosk/exit-pin", { pin: "1234" }, gym), 403, "gym screen on the exit PIN");
  for (const url of ["/kiosk/gym/lock", "/kiosk/gym/music"]) ok(await call("GET", url, undefined, "none"), 401, `no screen ${url}`);

  // --- Settings: admins only, 4 digits, never the PIN back --------------------------
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }, "other"), 403, "a parent who isn't an admin");
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }, "neighbor"), 404, "another household's admin");
  for (const pin of ["123", "12345", "12a4", 1234]) ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin }), 400, `bad PIN ${pin}`);
  ok(await call("PUT", `/household/kiosk-screens/${homeId}/gym-pin`, { pin: "2468" }), 404, "a home screen gets no gym PIN");
  {
    const saved = await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" });
    const body = ok(saved, 200, "set the PIN");
    assert.equal(body.gymReady, true);
    assert.deepEqual(body.screens.find((screen: { id: string }) => screen.id === gymId).gym, { pinSet: true, musicRooms: [] });
    assert.ok(!saved.text.includes("2468") && !saved.text.includes("scrypt"), "neither the PIN nor its hash comes back");
    const row = await gymRow(gymId);
    assert.ok(row.pin_hash && !String(row.pin_hash).includes("2468"), "stored hashed");
  }

  // --- Locked: no workouts (nor their people's photos); the music stays open ---------------
  {
    const { setWebBuildIdForTest } = await import("../src/lib/webBuildId");
    setWebBuildIdForTest("build-1");
    const lock = ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 200, "lock state");
    assert.equal(lock.buildId, "build-1", "the web build, so the screen can pick up a new one");
    assert.deepEqual([lock.pinSet, lock.locked], [true, true]);
    assert.equal("workouts" in lock || "people" in lock, false, "the lock view carries no workout data");
    for (const url of ["/kiosk/workout/today?timezone=America/Chicago", "/kiosk/gym/avatars", "/kiosk/gym/avatars/1"]) {
      const locked = await call("GET", url, undefined, gym);
      assert.equal(locked.status, 423, url);
      assert.deepEqual(locked.body, { code: "locked", error: "This screen is locked." });
    }
    for (const url of ["/kiosk/gym/still-here", "/kiosk/workout/1/complete", "/kiosk/workout/1/reopen"]) {
      ok(await call("POST", url, {}, gym), 423, `locked POST ${url}`);
    }
    // Music is open to anyone at the screen (AJ, 2026-12-23), PIN or not.
    const music = ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "music while locked");
    assert.deepEqual([music.place, music.problem], [null, "no_place"], "no room picked yet");
    ok(await call("GET", "/kiosk/gym/music/search?q=hello", undefined, gym), 200, "search while locked");
    ok(await call("POST", "/kiosk/gym/music/pause", {}, gym), 200, "a music command while locked");
    ok(await call("GET", "/kiosk/gym/photo", undefined, gym), 404, "the background photo isn't behind the lock (none saved here)");
    // The resting screen's weather: open while locked; no place set here (and no KIOSK_LATITUDE), so none.
    delete process.env.KIOSK_LATITUDE;
    delete process.env.KIOSK_LONGITUDE;
    assert.deepEqual(ok(await call("GET", "/kiosk/gym/weather", undefined, gym), 200, "weather while locked"), { weather: null });
  }

  // --- Wrong PINs: 5 lock it; the exit PIN is its own ---------------------------------
  ok(await call("PUT", "/household/kiosk-exit-pin", { pin: "8642" }), 200, "set the exit PIN");
  for (let i = 0; i < 4; i += 1) ok(await call("POST", "/kiosk/gym/unlock", { pin: "0000" }, gym), 401, `wrong PIN ${i + 1}`);
  ok(await call("POST", "/kiosk/gym/unlock", { pin: "1111" }, gym), 429, "the fifth locks it");
  ok(await call("POST", "/kiosk/gym/unlock", { pin: "2468" }, gym), 429, "even the right PIN, for 15 minutes");
  ok(await call("POST", "/kiosk/gym/unlock", { pin: "8642" }, gym), 429, "and the exit PIN never unlocks it");
  ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 423, "still locked");
  ok(await call("POST", "/kiosk/exit-pin", { pin: "8642" }, home), 200, "the kitchen's exit PIN still works");
  // A parent setting the PIN again in Settings starts it over.
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "2468" }), 200, "set the PIN again");
  ok(await call("POST", "/kiosk/gym/unlock", { pin: "8642" }, gym), 401, "the exit PIN isn't the gym's");
  ok(await call("POST", "/kiosk/gym/unlock", {}, gym), 401, "no PIN");
  const unlocked = ok(await call("POST", "/kiosk/gym/unlock", { pin: "2468" }, gym), 200, "the right PIN");
  assert.equal(unlocked.remainingMs, 10 * 60_000);
  // The gym's misses never reached the exit PIN: 4 wrong there still leave it working.
  for (let i = 0; i < 4; i += 1) ok(await call("POST", "/kiosk/exit-pin", { pin: "0000" }, home), 401, `wrong exit PIN ${i + 1}`);
  ok(await call("POST", "/kiosk/exit-pin", { pin: "8642" }, home), 200, "exit PIN after 4 misses of its own");

  // --- Unlocked: workouts and the lock state --------------------------------------
  ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 200, "workouts when unlocked");
  assert.equal(ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 200, "lock state").locked, false);
  assert.equal(ok(await call("POST", "/kiosk/gym/still-here", {}, gym), 200, "still here").locked, false);

  // --- Reads never keep it open: GET, nor HEAD (Express answers HEAD with the GET route) -----
  // The unlock's clock is the server's Date.now (this same process), moved on 9 minutes here.
  {
    const realNow = Date.now;
    const start = realNow();
    Date.now = () => start + 9 * 60_000;
    try {
      assert.equal((await call("HEAD", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym)).status, 200, "HEAD of the workouts");
      assert.equal((await call("HEAD", "/kiosk/gym/avatars", undefined, gym)).status, 200, "HEAD of the photos");
      ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 200, "GET of the workouts");
      const left = ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 200, "lock state 9 minutes on").remainingMs;
      assert.ok(left > 0 && left <= 60_000, `the reads left the unlock where it was (${left} ms to go)`);
      // A command is a touch: another 10 minutes from then.
      assert.equal(ok(await call("POST", "/kiosk/gym/still-here", {}, gym), 200, "a touch 9 minutes on").remainingMs, 10 * 60_000);
      assert.equal(ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 200, "lock state after the touch").remainingMs, 10 * 60_000);
    } finally {
      Date.now = realNow;
    }
  }

  // --- The music rooms: ticked in Settings from what Sonos lists --------------------------
  {
    const listed = ok(await call("GET", "/household/kiosk-screens/music-rooms"), 200, "music rooms");
    assert.equal(listed.problem, null);
    assert.deepEqual(listed.rooms.map((room: { name: string }) => room.name).sort(), ["Kitchen", "Sport Court", "Sport Court 2"], "Sonos rooms only, no Spotify speakers");
    ok(await call("GET", "/household/kiosk-screens/music-rooms", undefined, "other"), 403, "rooms: admins only");
    const put = (body: unknown, who: Who = "parent", screen = gymId) => call("PUT", `/household/kiosk-screens/${screen}/music-rooms`, body, who);
    ok(await put({ roomIds: ["RINCON_NOPE01400"] }), 400, "a room that isn't there");
    ok(await put({ roomIds: [SPORT, "sp-kitchen"] }), 400, "a Spotify speaker isn't a room");
    ok(await put({ roomIds: SPORT }), 400, "not a list");
    ok(await put({ roomIds: [SPORT, 7] }), 400, "not ids");
    ok(await put({ roomIds: Array.from({ length: 9 }, (_, i) => `RINCON_X${i}01400`) }), 400, "at most 8");
    ok(await put({ roomIds: [SPORT] }, "other"), 403, "music rooms: admins only");
    ok(await put({ roomIds: [SPORT] }, "parent", homeId), 404, "a home screen has no music rooms");
    // Ticked out of order, twice, with a name of the browser's: Sonos's order and names are kept.
    const saved = ok(await put({ roomIds: [SPORT2, SPORT, SPORT2], names: ["Kitchen"] }), 200, "tick both sport court rooms");
    assert.deepEqual(saved.screens.find((screen: { id: string }) => screen.id === gymId).gym.musicRooms,
      [{ id: SPORT, name: "Sport Court" }, { id: SPORT2, name: "Sport Court 2" }]);
    assert.deepEqual((await gymRow(gymId)).music_room_ids, [SPORT, SPORT2]);
    // Unticking a saved room works even while Sonos doesn't answer; ticking a new one then doesn't.
    sonosState.rateLimit = 1;
    forgetSonosCache(1);
    ok(await put({ roomIds: [SPORT, KITCHEN] }), 400, "a new room needs a list, Sonos's or the relay's");
    const busy = ok(await call("GET", "/household/kiosk-screens/music-rooms"), 200, "rooms with Sonos busy");
    assert.deepEqual(busy, { rooms: [], problem: "busy" });
    const unticked = ok(await put({ roomIds: [SPORT] }), 200, "untick Sport Court 2 with Sonos away");
    assert.deepEqual(unticked.screens.find((screen: { id: string }) => screen.id === gymId).gym.musicRooms, [{ id: SPORT, name: "Sport Court" }]);
    // The wall screen app's relay is on (AJ's iPad, 2026-12-24): its rooms can be ticked while Sonos is busy.
    void relayPoll(1, 9, [{ uuid: SPORT, name: "Sport Court" }, { uuid: SPORT2, name: "Sport Court 2" }], [], { waitMs: 1 });
    const relayed = ok(await call("GET", "/household/kiosk-screens/music-rooms"), 200, "the relay's rooms");
    assert.deepEqual(relayed, { rooms: [{ id: SPORT, name: "Sport Court" }, { id: SPORT2, name: "Sport Court 2" }], problem: null });
    ok(await put({ roomIds: [SPORT, SPORT2] }), 200, "tick a relay room with Sonos busy");
    ok(await put({ roomIds: [SPORT, "RINCON_NOPE01400"] }), 400, "still only a listed room");
    const kept = ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "gym music with Sonos busy");
    assert.notEqual(kept.problem, "rate_limited", "no Sonos problem while the relay stands in");
    resetRelays();
    sonosState.rateLimit = 0;
    forgetSonosSession(1);
    forgetSonosCache(1);
    ok(await put({ roomIds: [SPORT, SPORT2] }), 200, "both again");
    // Clearing them: the screen says to pick its rooms.
    ok(await put({ roomIds: [] }), 200, "clear");
    assert.equal((await gymRow(gymId)).music_room_ids, null);
    assert.equal(ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "music with no rooms").problem, "no_place");
    ok(await put({ roomIds: [SPORT, SPORT2] }), 200, "both again");
  }

  // --- Music only in the two sport court rooms, whatever the request says ---------------------
  fakePlay(sonosState, [KITCHEN], "Kitchen song");
  {
    const music = ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "gym music");
    assert.deepEqual(music.place, { name: "Sport Court and Sport Court 2" });
    assert.equal(music.nowPlaying, null, "the kitchen's song isn't shown at the gym");
    assert.deepEqual(music.speakers, [], "no speaker but its own, and only while something's on it");
    assert.deepEqual(music.playlists.map((playlist: { id: string }) => playlist.id), [PLAYLIST]);
    assert.ok(!JSON.stringify(music).includes("Kitchen"), "no other room is named");
    // Pause aimed at the kitchen: the gym has nothing playing, so nothing is paused.
    const paused = ok(await call("POST", "/kiosk/gym/music/pause", { roomIds: [KITCHEN], deviceId: "sp-kitchen" }, gym), 200, "pause");
    assert.equal(paused.ok, true);
    assert.equal(groupOf(KITCHEN).playback, "PLAYBACK_STATE_PLAYING", "the kitchen keeps playing");
    const next = ok(await call("POST", "/kiosk/gym/music/next", { roomIds: [KITCHEN] }, gym), 200, "next");
    assert.deepEqual([next.ok, next.problem], [false, "nothing_here"]);
    // Volume aimed at the kitchen sets the Sport Court's.
    const kitchenVolume = groupOf(KITCHEN).volume;
    ok(await call("POST", "/kiosk/gym/music/volume", { percent: 15, roomIds: [KITCHEN], deviceId: "sp-kitchen" }, gym), 200, "volume");
    assert.equal(groupOf(SPORT).volume, 15);
    assert.equal(groupOf(KITCHEN).volume, kitchenVolume);
    // A playlist "for the kitchen" plays in the two sport court rooms, grouped as a kitchen play would be.
    assert.notEqual(groupOf(SPORT), groupOf(SPORT2), "apart before the play");
    spotifyCalls.length = 0;
    const played = ok(await call("POST", "/kiosk/gym/music/play", { playlistId: PLAYLIST, roomIds: [KITCHEN], deviceId: "sp-kitchen" }, gym), 200, "play");
    assert.equal(played.ok, true, JSON.stringify(played));
    const plays = spotifyCalls.filter(line => line.startsWith("PUT /me/player/play"));
    assert.ok(plays.length > 0 && plays.every(line => line.includes("device_id=sp-sport")), plays.join(", "));
    assert.ok(!spotifyCalls.some(line => line.includes("sp-kitchen")), "nothing sent to the kitchen's speaker");
    assert.equal(groupOf(SPORT), groupOf(SPORT2), "the two rooms are one group now");
    assert.ok(!(groupOf(SPORT) as unknown as { playerIds: string[] }).playerIds.includes(KITCHEN), "the kitchen isn't in it");
    assert.equal(groupOf(KITCHEN).playback, "PLAYBACK_STATE_PLAYING", "the kitchen keeps its music");
    // Only the household's playlists; nothing that moves or regroups the speakers.
    assert.equal(ok(await call("POST", "/kiosk/gym/music/play", { playlistId: "SomeoneElses1234" }, gym), 200, "unknown playlist").ok, false);
    for (const action of ["transfer", "everywhere", "move", "favorite"]) ok(await call("POST", `/kiosk/gym/music/${action}`, { deviceId: "sp-kitchen" }, gym), 400, action);
    ok(await call("POST", "/kiosk/gym/music/shuffle", { deviceId: "sp-kitchen" }, gym), 400, "shuffle needs on/off");
    // With the two rooms playing (led by Sport Court 2): shuffle, volume and pause reach their group only.
    fakePlay(sonosState, [SPORT2, SPORT], "Gym song");
    const shuffled = ok(await call("POST", "/kiosk/gym/music/shuffle", { on: true, roomIds: [KITCHEN] }, gym), 200, "shuffle");
    assert.equal(shuffled.ok, true, JSON.stringify(shuffled));
    assert.equal(shuffled.playModes?.shuffle, true);
    ok(await call("POST", "/kiosk/gym/music/volume", { percent: 22 }, gym), 200, "group volume");
    assert.equal(groupOf(SPORT).volume, 22);
    assert.equal(groupOf(SPORT2).volume, 22);
    assert.equal(groupOf(KITCHEN).volume, kitchenVolume);
    const playing = ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "gym music playing");
    assert.equal(playing.nowPlaying?.title, "Gym song");
    assert.equal(playing.nowPlaying?.speaker?.name, "Sport Court and Sport Court 2");
    assert.equal(playing.nowPlaying?.speaker?.volumePercent, 22);
    assert.equal(playing.nowPlaying?.speaker?.id, "here", "never a Sonos player id");
    assert.ok(!JSON.stringify(playing).includes("RINCON_"), "no Sonos ids at all");
    ok(await call("GET", "/kiosk/gym/music/search?q=warm%20up", undefined, gym), 200, "search");
    ok(await call("GET", "/kiosk/gym/music/search", undefined, gym), 400, "search with nothing typed");
    const pausedGroup = ok(await call("POST", "/kiosk/gym/music/pause", {}, gym), 200, "pause the group");
    assert.equal(pausedGroup.ok, true, JSON.stringify(pausedGroup));
    assert.equal(groupOf(SPORT2).playback, "PLAYBACK_STATE_PAUSED");
    assert.equal(groupOf(KITCHEN).playback, "PLAYBACK_STATE_PLAYING", "the kitchen keeps playing");
  }

  // --- Homie talking in the kitchen lowers all the music; a volume set at the gym meanwhile keeps only its own ---
  {
    fakePlay(sonosState, [SPORT2, SPORT], "Gym song");
    fakePlay(sonosState, [KITCHEN], "Kitchen song");
    forgetPlaybackHolds();
    forgetSonosCache(1);
    const before = groupOf(KITCHEN).volume;
    const ducked = ok(await call("POST", "/kiosk/voice/duck", { on: true }, home), 200, "the kitchen's Talk lowers the music");
    assert.equal(ducked.ducked, true, JSON.stringify(ducked));
    assert.ok(groupOf(KITCHEN).volume < before && groupOf(SPORT).volume < before, "both lowered");
    ok(await call("POST", "/kiosk/gym/music/volume", { percent: 25 }, gym), 200, "a volume set at the gym meanwhile");
    assert.equal(groupOf(SPORT).volume, 25);
    forgetSonosCache(1);
    ok(await call("POST", "/kiosk/voice/duck", { on: false }, home), 200, "Talk ends");
    assert.equal(groupOf(KITCHEN).volume, before, "the kitchen's music comes back up");
    assert.equal(groupOf(SPORT).volume, 25, "the gym keeps what was set there");
    assert.equal(ok(await call("POST", "/kiosk/gym/music/pause", {}, gym), 200, "pause the gym again").ok, true);
    forgetPlaybackHolds();
  }

  // --- Explicit off, by the kitchen's own code: the screen's word is never used ---------
  {
    // The kitchen's route first, aimed at the kitchen's room; then the gym's with the same song.
    const body = { type: "track", id: EXPLICIT_TRACK, explicit: false, clean: true, name: "Loud song" };
    spotifyCalls.length = 0;
    const kitchen = ok(await call("POST", "/kiosk/music/play-item", { ...body, roomIds: [KITCHEN] }, home), 200, "kitchen plays an explicit song");
    const gymTry = ok(await call("POST", "/kiosk/gym/music/play-item", body, gym), 200, "gym plays an explicit song");
    assert.equal(kitchen.ok, false);
    assert.deepEqual({ ok: gymTry.ok, problem: gymTry.problem, error: gymTry.error }, { ok: kitchen.ok, problem: kitchen.problem, error: kitchen.error }, "refused the same way");
    assert.equal(gymTry.problem, "explicit");
    assert.ok(spotifyCalls.filter(line => line === `GET /tracks/${EXPLICIT_TRACK}`).length >= 1, "read fresh from Spotify");
    assert.ok(!spotifyCalls.some(line => line.startsWith("PUT /me/player/play")), "nothing played");
  }

  // --- Spotify can't reach the rooms (not set up for it in the Sonos app): the kitchen's own answer ---
  {
    // Neither sport court room in Spotify's list, as AJ's Sonos was. Spotify knew the Sport Court before
    // (the play above), and the household has Sonos favorites: what a kitchen play would wake it with.
    spotifyDevices = SPEAKERS.filter(speaker => speaker.id !== "sp-sport");
    const favorites = sonosState.favorites;
    const playlists = sonosState.sonosPlaylists;
    assert.ok(favorites.length > 0 && playlists.length > 0);
    const fresh = () => { forgetMusicCache(1); forgetSonosCache(1); forgetSonosFavorites(1); };
    const sonosSince = (mark: number) => (sonosState.calls as string[]).slice(mark);
    const unreachable = "The Sport Court and the Sport Court 2 aren't set up for Spotify yet. A parent can fix it once in Settings → Music → Sonos speakers.";
    fresh();
    forgetSpotifyWake(1);
    spotifyCalls.length = 0;
    let mark = sonosState.calls.length;
    // The gym never wakes a room: no Sonos favorite or playlist, no move to the room's old Spotify id, and
    // nothing remembered for the household (a failed wake would hold off the kitchen's for an hour).
    const gymTry = ok(await call("POST", "/kiosk/gym/music/play", { playlistId: PLAYLIST }, gym), 200, "gym play Spotify can't reach");
    assert.deepEqual([gymTry.ok, gymTry.problem, gymTry.error], [false, "spotify_not_found", unreachable]);
    assert.ok(!sonosSince(mark).some(line => /\/(favorites|playlists)$/.test(line)), sonosSince(mark).join(", "));
    assert.ok(!spotifyCalls.some(line => line === "PUT /me/player"), "no move to the room's old id");
    assert.ok(!spotifyCalls.some(line => line.startsWith("PUT /me/player/play")), "nothing played");
    assert.equal(spotifyWakeFailed(1), null, "nothing remembered for the household's wakes");
    // The kitchen's play in the same rooms, with nothing to wake them with, answers in the same words.
    sonosState.favorites = [];
    sonosState.sonosPlaylists = [];
    fresh();
    const kitchen = ok(await call("POST", "/kiosk/music/play", { playlistId: PLAYLIST, roomIds: [SPORT, SPORT2] }, home), 200, "kitchen play in the same rooms");
    assert.deepEqual({ ok: gymTry.ok, problem: gymTry.problem, error: gymTry.error }, { ok: kitchen.ok, problem: kitchen.problem, error: kitchen.error }, "answered the same way");
    // The kitchen's own wake (a favorite that didn't help) changes what the kitchen says, never the gym's answer.
    sonosState.favorites = favorites;
    sonosState.sonosPlaylists = playlists;
    fresh();
    forgetSpotifyWake(1);
    mark = sonosState.calls.length;
    const woken = ok(await call("POST", "/kiosk/music/play", { playlistId: PLAYLIST, roomIds: [SPORT, SPORT2] }, home), 200, "kitchen play that wakes the rooms");
    assert.equal(woken.problem, "spotify_not_found");
    assert.ok(sonosSince(mark).some(line => /\/favorites$/.test(line) && line.startsWith("POST")), "the kitchen did wake it with a favorite");
    assert.equal(spotifyWakeFailed(1)?.outcome, "not_listed");
    assert.notEqual(woken.error, unreachable);
    fresh();
    mark = sonosState.calls.length;
    const again = ok(await call("POST", "/kiosk/gym/music/play", { playlistId: PLAYLIST }, gym), 200, "gym play after the kitchen's wake");
    assert.equal(again.error, unreachable, "the gym's answer is about its own play");
    assert.ok(!sonosSince(mark).some(line => /\/(favorites|playlists)$/.test(line)));
    // Spotify lists the Kitchen, idle and on its own: a kitchen play would borrow it (muted, grouped with the
    // sport court rooms, played in, then let go and unmuted) to reach rooms Spotify can't see. The gym never
    // borrows a room (at gym hours that may be a bedroom): the same plain answer, and the Kitchen untouched.
    const kitchenGroup = groupOf(KITCHEN) as unknown as { playback: string; track: unknown; playerIds: string[] };
    kitchenGroup.playback = "PLAYBACK_STATE_IDLE";
    kitchenGroup.track = null;
    fresh();
    assert.deepEqual(kitchenGroup.playerIds, [KITCHEN], "not in a group with the gym's rooms");
    assert.ok(!sonosState.muted.has(KITCHEN) && spotifyDevices.some(speaker => speaker.id === "sp-kitchen"), "a room a kitchen play could borrow");
    spotifyCalls.length = 0;
    mark = sonosState.calls.length;
    const idleKitchen = ok(await call("POST", "/kiosk/gym/music/play", { playlistId: PLAYLIST }, gym), 200, "gym play with an idle Kitchen Spotify lists");
    assert.deepEqual([idleKitchen.ok, idleKitchen.problem, idleKitchen.error], [false, "spotify_not_found", unreachable]);
    assert.ok(!sonosSince(mark).some(line => /playerVolume|modifyGroupMembers|\/favorites$|\/playlists$/.test(line)), `no mute, unmute or regroup: ${sonosSince(mark).join(", ")}`);
    assert.ok(!spotifyCalls.some(line => line.startsWith("PUT /me/player")), `nothing played or moved: ${spotifyCalls.join(", ")}`);
    assert.deepEqual([groupOf(KITCHEN).playback, (groupOf(KITCHEN) as unknown as { playerIds: string[] }).playerIds, sonosState.muted.has(KITCHEN)], ["PLAYBACK_STATE_IDLE", [KITCHEN], false], "the Kitchen as it was");
    spotifyDevices = SPEAKERS;
    forgetSpotifyWake(1);
    fresh();
  }

  // --- Lock locks the workouts at once; the music stays ------------------------------
  ok(await call("GET", "/kiosk/gym/avatars", undefined, gym), 200, "the screen's people's photos while unlocked");
  ok(await call("GET", "/kiosk/gym/avatars/3", undefined, gym), 404, "a photo of someone the screen doesn't show");
  ok(await call("POST", "/kiosk/gym/lock", {}, gym), 200, "Lock");
  ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "music after Lock");
  ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 423, "workouts after Lock");

  // --- Clearing the PIN: unlocked, as before ---------------------------------------
  ok(await call("DELETE", `/household/kiosk-screens/${gymId}/gym-pin`), 200, "clear the PIN");
  ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 200, "no PIN, no lock");
  assert.ok(await gymRow(gymId), "the music rooms stay");

  // --- Switched to Home and back: it keeps its PIN, wrong tries and music rooms, and locks at once ---
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "1357" }), 200, "a PIN again");
  // Unlocked straight through lib/gymScreen.ts: this test has used up the screen's 10 PIN tries a minute.
  assert.equal(await unlockGymScreen(gymId, 1, "1357"), "ok");
  ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 200, "unlocked");
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "home" }), 200, "back to Home");
  for (const url of ["/kiosk/gym/lock", "/kiosk/gym/music", "/kiosk/workout/today"]) ok(await call("GET", url, undefined, gym), 403, `as a Home screen: ${url}`);
  {
    const kept = await gymRow(gymId);
    assert.ok(kept?.pin_hash, "switching to Home keeps the PIN");
    assert.deepEqual(kept.music_room_ids, [SPORT, SPORT2], "and the music rooms");
    const listed = ok(await call("GET", "/household/kiosk-screens"), 200, "list").screens.find((screen: { id: string }) => screen.id === gymId);
    assert.deepEqual([listed.role, "gym" in listed], ["home", false], "a Home screen shows no gym settings");
  }
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "workout" }), 200, "workout again");
  {
    const lock = ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 200, "lock state after the switch");
    assert.deepEqual([lock.pinSet, lock.locked], [true, true], "its PIN came back with it, and it's locked");
    ok(await call("GET", "/kiosk/workout/today?timezone=America/Chicago", undefined, gym), 423, "the workouts wait for that PIN");
    assert.deepEqual(ok(await call("GET", "/kiosk/gym/music", undefined, gym), 200, "music after the switch").place, { name: "Sport Court and Sport Court 2" });
    const listed = ok(await call("GET", "/household/kiosk-screens"), 200, "list").screens.find((screen: { id: string }) => screen.id === gymId);
    assert.deepEqual(listed.gym, { pinSet: true, musicRooms: [{ id: SPORT, name: "Sport Court" }, { id: SPORT2, name: "Sport Court 2" }] });
  }
  // Wrong tries stay with the PIN through a switch, too (a parent setting the PIN starts them over).
  for (let i = 0; i < 5; i += 1) await unlockGymScreen(gymId, 1, "0000");
  assert.equal(gymPinLocked(gymId), true);
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "home" }), 200, "Home");
  ok(await call("PATCH", `/household/kiosk-screens/${gymId}`, { role: "workout" }), 200, "and back");
  assert.equal(gymPinLocked(gymId), true, "still locked out after the switch");
  ok(await call("PUT", `/household/kiosk-screens/${gymId}/gym-pin`, { pin: "1357" }), 200, "the PIN set again");
  assert.equal(gymPinLocked(gymId), false, "starts the tries over");

  // --- Removed: its PIN and music rooms go ------------------------------------------------
  ok(await call("DELETE", `/household/kiosk-screens/${gymId}`), 200, "remove the screen");
  assert.equal(await gymRow(gymId), null, "removing the screen deletes the gym settings");
  ok(await call("GET", "/kiosk/gym/lock", undefined, gym), 401, "a removed screen is un-paired");

  console.log("kiosk gym integration tests passed");
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  globalThis.fetch = originalFetch;
  await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()));
  await closePool?.().catch(() => undefined);
  await closeSonos?.().catch(() => undefined);
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(error => { console.error("Couldn't drop the test schema", error); failed = true; });
  await admin.end();
}
if (failed) process.exit(1);

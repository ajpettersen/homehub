import { gymIdleAt } from "../lib/gymHours";
import { Router } from "express";
import { eq } from "drizzle-orm";
import { db, kioskPhotosTable, kioskSettingsTable } from "@workspace/db";
import { getKioskScope, requireWorkoutScreen } from "../lib/kioskAccess";
import {
  GYM_UNLOCK_MS,
  gymLockState,
  gymSettingsOf,
  lockGymScreen,
  readGymSettings,
  requireGymUnlocked,
  unlockGymScreen,
  withGymSettings,
} from "../lib/gymScreen";
import { webBuildId } from "../lib/webBuildId";
import { gymMusicView, gymPlaceName, parseGymMusicAction } from "../lib/gymMusic";
import { SlidingWindowLimiter } from "../lib/voiceLimits";
import { getDisplaySettings } from "../lib/kioskDisplaySettings";
import { getHouseholdTheme } from "../lib/householdThemeSettings";
import { getClockFont } from "../lib/kioskClockFont";
import { SpotifyError, problemMessage, spotifyConfig, type SpotifyProblem } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";
import { SonosError, sonosConfig, sonosProblemMessage } from "../lib/sonosClient";
import { sonosTokenStore } from "../lib/sonosConnection";
import { calmForScreen, getMusicState } from "../lib/kioskMusic";
import { musicPoll } from "../lib/kioskMusicPoll";
import { getSonosState } from "../lib/kioskSonos";
import { controlFailedMessage, controlPlaybackIn, controlProblem, type PlaceControlTrace, type PlaybackPlace } from "../lib/musicControl";
import { playIn } from "../lib/playInRooms";
import { getAllowExplicit } from "../lib/kioskMusicSettings";
import { getPlaylistPeople } from "../lib/playlistTags";
import { cleanSearchQuery, findMusic } from "../lib/musicSearch";
import { resolveKioskBackground } from "../lib/kioskBackgrounds";
import { avatarHeaders, listAvatars, loadAvatar, memberIdParam } from "../lib/memberAvatars";
import { forgetDuckIn } from "../lib/voiceDuck";
import { getKioskFeedConfig } from "../lib/kioskFeedSettings";
import { getKioskWeather } from "../lib/kioskFeeds";
import { gymWeatherView } from "../lib/gymWeather";

// The gym screen's lock and music (a paired screen whose role is "workout").
//
// Lock (lib/gymScreen.ts): it guards the workouts only. With an unlock PIN
// set in Settings, the workouts start locked; /kiosk/gym/lock says so (and the
// look: light or dark, theme, clock font, which background). The workouts
// (routes/kioskWorkout.ts) and the photos of the screen's people are behind
// requireGymUnlocked, which answers 423 while locked. The music below and the
// wall screen's background photo are open to anyone at the screen (AJ,
// 2026-12-23: "Music should be fully open"), like the kitchen's.
//
// Music: a remote for the ONE place a parent picked for this screen: one or
// more Sonos rooms ("Sport Court" and "Sport Court 2"). The rooms are read
// from the screen's stored settings on every request (withGymSettings), never
// from the request, so this screen can only see, play in and control its own
// rooms. Plays go through the household's one play path with all of them
// (lib/playInRooms.ts: it groups them as the kitchen's plays do, and prefers
// the Sonos relay), controls through the same Sonos-or-Spotify rule and pause
// hold as the kitchen, aimed at the group the rooms are in
// (lib/musicControl.ts controlPlaybackIn), and both share the household's
// music limits. A play Spotify can't reach answers with the kitchen's own
// words (problem "spotify_not_found"), and the screen offers the kitchen's
// "Fix <room>" steps. It never wakes a room or borrows another (playIn's
// `wake: false`: no Sonos favorite started, no idle room muted and grouped in
// to hand the music over, nothing added to the household's memory of failed
// wakes). Explicit music stays off through the kitchen's own code
// (getAllowExplicit, findMusic, and runMusicCommand's or playIn's fresh read
// of what a play means): nothing the screen says about explicitness is used.
// Nothing changes the Spotify or Sonos account. Log lines are codes, counts
// and ms: never the PIN, a song, a query, a playlist or a room name.

const router = Router();

// Tries at the PIN, on top of the 5-miss lock: per screen, and for the whole server.
const PER_SCREEN = new SlidingWindowLimiter(10, 60_000);
const SERVER_WIDE = new SlidingWindowLimiter(600, 24 * 60 * 60_000);
function takeUnlockTry(screenId: string): boolean {
  if (!PER_SCREEN.allows(screenId) || !SERVER_WIDE.allows("all")) return false;
  PER_SCREEN.record(screenId);
  SERVER_WIDE.record("all");
  return true;
}

/**
 * The kitchen wall screen's background choice (Settings → Wall screen → Background), the same rule as its
 * summary: a preset name, "theme", or "photo" with the photo's version. Never the photo itself.
 */
async function wallBackground(householdId: number): Promise<{ background: string; photoVersion: string | null }> {
  const [photo, background] = await Promise.all([
    db.select({ updatedAt: kioskPhotosTable.updatedAt }).from(kioskPhotosTable)
      .where(eq(kioskPhotosTable.householdId, householdId)).then(rows => rows[0] ?? null).catch(() => null),
    db.select({ background: kioskSettingsTable.background }).from(kioskSettingsTable)
      .where(eq(kioskSettingsTable.householdId, householdId)).then(rows => rows[0]?.background ?? null).catch(() => null),
  ]);
  return { background: resolveKioskBackground(background, !!photo), photoVersion: photo ? String(photo.updatedAt.getTime()) : null };
}

/**
 * Whether the screen is locked, how it looks (light/dark, theme, clock font, background), and which web build this
 * server hands out (lib/webBuildId.ts): when that changes the screen reloads once idle. No workouts, no music.
 */
router.get("/kiosk/gym/lock", requireWorkoutScreen, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const screen = scope.screen;
  if (!screen) {
    res.status(403).json({ code: "screen_role", error: "This screen is set up for something else." });
    return;
  }
  try {
    const [settings, display, theme, clockFont, look] = await Promise.all([
      readGymSettings(screen.id, scope.householdId),
      getDisplaySettings(scope.householdId).catch(() => null),
      getHouseholdTheme(scope.householdId).catch(() => null),
      getClockFont(scope.householdId),
      wallBackground(scope.householdId),
    ]);
    const state = gymLockState(screen.id, settings);
    res.json({ ...state, unlockMs: GYM_UNLOCK_MS, buildId: webBuildId(), display, theme, clockFont, ...look });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to read the gym screen's lock");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** The unlock PIN typed at the screen. Never logged. */
router.post("/kiosk/gym/unlock", requireWorkoutScreen, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const screen = scope.screen;
  if (!screen) {
    res.status(403).json({ code: "screen_role", error: "This screen is set up for something else." });
    return;
  }
  if (!takeUnlockTry(screen.id)) {
    res.status(429).json({ error: "Too many tries. Wait a minute." });
    return;
  }
  try {
    const result = await unlockGymScreen(screen.id, scope.householdId, req.body?.pin);
    req.log.info({ event: "gym_unlock", outcome: result }, "Gym screen unlock");
    if (result === "ok") {
      const now = Date.now();
      res.json({ ok: true, remainingMs: gymIdleAt(now) - now });
      return;
    }
    if (result === "locked") { res.status(429).json({ error: "Too many wrong PINs. Try again in 15 minutes." }); return; }
    if (result === "not_set") { res.json({ ok: true, remainingMs: null }); return; }
    res.status(401).json({ error: "That PIN isn't right." });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to check the gym screen's PIN");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** "Lock" on the screen: locked now. */
router.post("/kiosk/gym/lock", requireWorkoutScreen, async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  if (scope.screen) await lockGymScreen(scope.screen.id);
  res.json({ ok: true });
});

/** A touch on the unlocked screen: the unlock lasts another 10 minutes (requireGymUnlocked counts it). */
router.post("/kiosk/gym/still-here", requireWorkoutScreen, requireGymUnlocked, (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const state = gymLockState(scope.screen!.id, gymSettingsOf(res));
  res.json({ locked: state.locked, remainingMs: state.remainingMs });
});

/** The wall screen's background photo, behind the gym screen as behind the kitchen's (?v=<photoVersion>, so a new photo gets a new URL). */
router.get("/kiosk/gym/photo", requireWorkoutScreen, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const [photo] = await db.select({ mimeType: kioskPhotosTable.mimeType, bytes: kioskPhotosTable.bytes })
      .from(kioskPhotosTable).where(eq(kioskPhotosTable.householdId, scope.householdId));
    if (!photo) {
      res.status(404).end();
      return;
    }
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.type(photo.mimeType).send(photo.bytes);
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to load the gym screen's background photo");
    res.status(500).end();
  }
});

/**
 * The weather now for the resting screen (lib/gymWeather.ts): the server's cached forecast for the household's
 * weather place, only temperature, picture, day or night and today's high and low. Open while locked, like the
 * photo; `{ weather: null }` with no place set or no reading.
 */
router.get("/kiosk/gym/weather", requireWorkoutScreen, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const { location } = await getKioskFeedConfig(scope.householdId);
    const weather = location ? gymWeatherView(await getKioskWeather(location.latitude, location.longitude)) : null;
    res.set("Cache-Control", "no-store");
    res.json({ weather });
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Couldn't load the gym screen's weather");
    res.json({ weather: null });
  }
});

/** Which of this screen's people have a photo (Settings → Wall screen → Screens picks them), and each photo's version. */
router.get("/kiosk/gym/avatars", requireWorkoutScreen, requireGymUnlocked, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const people = new Set(scope.screen?.memberIds ?? []);
    res.setHeader("Cache-Control", "private, no-cache");
    res.json({ avatars: (await listAvatars(scope.householdId)).filter(avatar => people.has(avatar.memberId)) });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to list the gym screen's photos");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** One of this screen's people's photo; anyone else's is 404, the same as no photo. */
router.get("/kiosk/gym/avatars/:memberId", requireWorkoutScreen, requireGymUnlocked, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const memberId = memberIdParam(req.params.memberId);
    const avatar = memberId && scope.screen?.memberIds.includes(memberId) ? await loadAvatar(scope.householdId, memberId) : null;
    if (!avatar) {
      res.status(404).end();
      return;
    }
    res.set(avatarHeaders(req.query.v === avatar.version));
    res.type(avatar.mimeType).send(avatar.bytes);
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to load a gym screen photo");
    res.status(500).end();
  }
});

// Whose playlists are, read at most every 30 s (they change only in Settings).
const PEOPLE_FRESH_MS = 30_000;
const peopleCache = new Map<number, { at: number; value: Promise<Map<string, string[]>> }>();
function playlistPeople(householdId: number): Promise<Map<string, string[]>> {
  const cached = peopleCache.get(householdId);
  if (cached && Date.now() - cached.at < PEOPLE_FRESH_MS) return cached.value;
  const value = getPlaylistPeople(householdId).catch(() => new Map<string, string[]>());
  peopleCache.set(householdId, { at: Date.now(), value });
  return value;
}

const NO_PLACE = "Pick this screen's music rooms in HomeHub: Settings → Wall screen → Screens.";

/** The answer when there's nothing to show: the kitchen's shape, with why. */
function emptyMusic(place: { name: string } | null, problem: string, message: string) {
  return { place, problem, message, nowPlaying: null, speakers: [], playlists: [], defaultPlace: null };
}

/**
 * What plays in this screen's rooms and the household's playlists, in the kitchen Music tab's shape
 * (GET /api/kiosk/music) plus `place` (its name): only these rooms, as one speaker named for them
 * (lib/gymMusic.ts). Never another room or speaker, a Sonos player id or a Spotify device id.
 */
router.get("/kiosk/gym/music", requireWorkoutScreen, withGymSettings, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const place = gymSettingsOf(res)?.place ?? null;
  if (!place) {
    res.json(emptyMusic(null, "no_place", NO_PLACE));
    return;
  }
  const spotify = spotifyConfig();
  const sonos = sonosConfig();
  if (!sonos) {
    res.json(emptyMusic({ name: gymPlaceName(place, null) }, "not_set_up", "Music isn't set up for this screen yet."));
    return;
  }
  const [music, rooms, people] = await Promise.all([
    // Its places are fixed, so the speaker list needn't be recent.
    spotify ? getMusicState(scope.householdId, spotify, spotifyTokenStore, { ...musicPoll(req.query), choosing: false }).then(calmForScreen) : null,
    getSonosState(scope.householdId, sonos, sonosTokenStore, { poll: true }),
    playlistPeople(scope.householdId),
  ]);
  // Sonos busy or down for a moment: the rooms kept meanwhile (its last answer, else the relay's, with what the
  // relay sees playing) still stand, as on the kitchen's Music tab, and that's no problem to show.
  const passing = rooms.error?.problem === "rate_limited" || rooms.error?.problem === "unavailable";
  const kept = passing && place.roomIds.some(id => rooms.rooms.some(room => room.id === id));
  const sonosError = kept ? null : rooms.error;
  const view = gymMusicView(place, music && !music.error ? music : null, sonosError ? null : rooms);
  // Spotify's problem (Premium, reconnect…) says the most; a Sonos one only when Spotify's fine.
  // Spotify asking for a break is none while the music plays on.
  const spotifyProblem = (music?.limited && view.nowPlaying ? null : music?.error?.problem) ?? (spotify ? null : "not_connected" as SpotifyProblem);
  const problem = spotifyProblem ?? sonosError?.problem ?? null;
  const message = spotifyProblem ? problemMessage(spotifyProblem) : sonosError ? sonosProblemMessage(sonosError.problem) : null;
  res.json({
    place: { name: view.name },
    problem,
    message,
    limited: music?.limited ?? false,
    nowPlaying: view.nowPlaying,
    speakers: view.speakers,
    // The household's own playlists (the kitchen's allow-list), with whose each is (first names only).
    playlists: (music?.playlists ?? []).map(playlist => ({
      id: playlist.id, name: playlist.name, imageUrl: playlist.imageUrl, trackCount: playlist.trackCount,
      people: playlist.people ?? people.get(playlist.id) ?? [],
    })),
    defaultPlace: null,
  });
});

/** Search, as the kitchen's (explicit songs left out, the household's search limit). */
router.get("/kiosk/gym/music/search", requireWorkoutScreen, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const query = cleanSearchQuery(req.query.q);
  if (!query) {
    res.status(400).json({ error: "Type something to search for." });
    return;
  }
  const config = spotifyConfig();
  if (!config) {
    res.json({ problem: "not_set_up", message: "Spotify isn't set up for this screen yet.", results: null });
    return;
  }
  const allowExplicit = await getAllowExplicit(scope.householdId);
  try {
    const found = await findMusic(scope.householdId, query, null, allowExplicit, config, spotifyTokenStore);
    res.json({ problem: null, message: null, allowExplicit, results: found.results, top: found.best });
  } catch (err) {
    const known = err instanceof SpotifyError ? err.problem : "unavailable";
    req.log.warn({ event: "gym_music_search", problem: known }, "Gym music search failed");
    res.json({ problem: known, message: problemMessage(known), allowExplicit, results: null });
  }
});

/** A play or a control, in this screen's rooms only. Problems answer 200 with ok: false, like the kitchen's. */
router.post("/kiosk/gym/music/:action", requireWorkoutScreen, withGymSettings, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const action = parseGymMusicAction(String(req.params.action), req.body);
  if (!action) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const place: PlaybackPlace | null = gymSettingsOf(res)?.place ?? null;
  if (!place) {
    res.json({ ok: false, problem: "no_place", error: NO_PLACE });
    return;
  }
  const spotify = spotifyConfig();
  const sonos = sonosConfig();
  const started = Date.now();
  const log = (what: string, route: string, outcome: string) =>
    req.log.info({ event: "gym_music", action: what, rooms: place.roomIds.length, route, outcome, ms: Date.now() - started }, "Gym music");

  if (!sonos) {
    res.json({ ok: false, problem: "not_set_up", error: "Music isn't set up for this screen yet." });
    return;
  }
  if (action.kind === "control") {
    const control = action.control;
    const trace: PlaceControlTrace = {};
    try {
      const source = await controlPlaybackIn(scope.householdId, place, control, {
        spotify: spotify ? { config: spotify, store: spotifyTokenStore } : null,
        sonos: { config: sonos, store: sonosTokenStore },
      }, trace);
      log(control.kind, trace.via ?? "none", trace.outcome ?? "ok");
      if (!source && trace.outcome === "nothing_here") {
        res.json({ ok: false, problem: "nothing_here", error: "Nothing is playing here. Pick a playlist or search for something." });
        return;
      }
      // Like the kitchen's Music tab, a volume set here isn't put back by voice's lowering, but only in these
      // rooms: music voice lowered elsewhere (the kitchen's, while Homie talks there) still comes back.
      if (control.kind === "volume") forgetDuckIn(scope.householdId, place.roomIds, place.roomNames);
      res.json({ ok: true, via: source?.via ?? null, ...(source?.playModes ? { playModes: source.playModes } : {}) });
    } catch (err) {
      log(control.kind, trace.via ?? "none", controlProblem(err));
      const plain = controlFailedMessage(control, err);
      if (err instanceof SonosError) {
        res.json({ ok: false, problem: err.problem, error: plain ?? sonosProblemMessage(err.problem) });
        return;
      }
      const known = err instanceof SpotifyError ? err.problem : "unavailable";
      res.json({ ok: false, problem: known, error: plain ?? problemMessage(known) });
    }
    return;
  }

  if (!spotify) {
    res.json({ ok: false, problem: "not_set_up", error: "Spotify isn't set up for this screen yet." });
    return;
  }
  const allowExplicit = await getAllowExplicit(scope.householdId);
  const what = action.command.kind === "play" ? "playlist" : action.command.item.type;
  // The household's one play path with all of this screen's rooms: it groups them (as a kitchen play in
  // two rooms does) and answers a problem in the kitchen's own words. It never wakes a room Spotify can't
  // see (that starts one of the household's Sonos favorites, which can't be checked for explicit songs) or
  // borrows another room to reach it (an idle one, maybe a bedroom at gym hours, muted and grouped in).
  const result = await playIn({
    householdId: scope.householdId,
    spotify: { config: spotify, store: spotifyTokenStore },
    sonos: { config: sonos, store: sonosTokenStore },
    allowExplicit,
  }, place.roomIds, action.command, { wake: false });
  if (result.ok) {
    log(what, `rooms:${result.how}`, "ok");
    res.json({ ok: true });
    return;
  }
  log(what, "rooms", `${result.from}:${result.problem}`);
  res.json({ ok: false, problem: result.problem, error: result.reply });
});

export default router;

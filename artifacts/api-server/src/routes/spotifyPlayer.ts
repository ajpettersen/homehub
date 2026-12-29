import { Router, type Request, type Response } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import { SpotifyError, dropSpotifyAccessToken, getSpotifyAccessToken, problemMessage, spotifyConfig } from "../lib/spotifyClient";
import { getSpotifyConnectionInfo, spotifyTokenStore } from "../lib/spotifyConnection";
import { calmForScreen, getMusicState, parseMusicCommand, parsePlaceRooms, runMusicCommand } from "../lib/kioskMusic";
import { listPlaceRooms, playInRoomsFromApp } from "../lib/musicPlaceRooms";
import { getAllowExplicit } from "../lib/kioskMusicSettings";
import { cleanSearchQuery, findMusic } from "../lib/musicSearch";
import {
  PLAYER_RATE_LIMITED,
  PLAYER_TOKEN_LIMIT,
  checkPlayerAccess,
  createRateLimiter,
  type PlayerRefusal,
} from "../lib/spotifyPlayerAccess";

// The desktop music player in the signed-in app (components/music/). Mounted
// after requireApprovedHousehold. Only approved adults linked to a parent
// record may use it. The wall screen has its own routes (/api/kiosk/music*)
// and never sees a token.
//
// It shares lib/kioskMusic.ts with the wall screen: the same playback-only
// commands, the same household playlist check, the same command limit.

const router = Router();
const tokenLimit = createRateLimiter(PLAYER_TOKEN_LIMIT.max, PLAYER_TOKEN_LIMIT.windowMs);

async function access(res: Response): Promise<{ householdId: number; clerkId: string; refusal: PlayerRefusal | null }> {
  const scope = getApprovedHouseholdScope(res);
  const isLinkedAdult = isApprovedLinkedAdultScope(scope);
  const connection = isLinkedAdult ? await getSpotifyConnectionInfo(scope.householdId) : null;
  return {
    householdId: scope.householdId,
    clerkId: scope.clerkId,
    refusal: checkPlayerAccess({ isLinkedAdult, configured: spotifyConfig() !== null, connection }),
  };
}

function noStore(res: Response): void {
  res.set("Cache-Control", "no-store");
  res.set("Pragma", "no-cache");
}

// What's playing, the speakers and playlists. Missing player scopes don't stop
// the remote: `playerReady` tells the page whether "Play on this computer" can work.
router.get("/spotify/player", async (req: Request, res: Response) => {
  try {
    const { householdId, refusal } = await access(res);
    if (refusal?.problem === "not_allowed") {
      res.status(403).json({ error: refusal.error });
      return;
    }
    const config = spotifyConfig();
    const empty = { nowPlaying: null, speakers: [], playlists: [] };
    if (!config || (refusal && refusal.problem !== "player_scopes")) {
      res.json({ problem: refusal?.problem ?? "not_set_up", message: refusal?.error ?? null, playerReady: false, ...empty });
      return;
    }
    const { error, ...state } = calmForScreen(await getMusicState(householdId, config, spotifyTokenStore));
    res.json({
      problem: error?.problem ?? null,
      message: error ? problemMessage(error.problem) : null,
      playerReady: refusal === null,
      playerMessage: refusal?.error ?? null,
      ...state,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load the music player");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Search, the same as the wall screen's (same explicit setting, same per-household limit).
router.get("/spotify/player/search", async (req: Request, res: Response) => {
  try {
    const { householdId, refusal } = await access(res);
    if (refusal?.problem === "not_allowed") {
      res.status(403).json({ error: refusal.error });
      return;
    }
    const query = cleanSearchQuery(req.query.q);
    if (!query) {
      res.status(400).json({ error: "Type something to search for." });
      return;
    }
    const config = spotifyConfig();
    if (!config || (refusal && refusal.problem !== "player_scopes")) {
      res.json({ problem: refusal?.problem ?? "not_set_up", message: refusal?.error ?? "Spotify isn't set up for HomeHub yet.", results: null });
      return;
    }
    const allowExplicit = await getAllowExplicit(householdId);
    try {
      // Picked as the wall screen's Music tab picks it: an explicit song's clean version, or no Top result.
      const found = await findMusic(householdId, query, null, allowExplicit, config, spotifyTokenStore);
      if (found.cleanVersion !== "n/a") req.log.info({ event: "music_search", cleanVersion: found.cleanVersion }, "Music search");
      res.json({ problem: null, message: null, allowExplicit, results: found.results, top: found.best });
    } catch (err) {
      const problem = err instanceof SpotifyError ? err.problem : "unavailable";
      if (problem === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Spotify search failed");
      res.json({ problem, message: problemMessage(problem), allowExplicit, results: null });
    }
  } catch (err) {
    req.log.error({ err }, "Failed to search music");
    res.status(500).json({ error: "Internal server error" });
  }
});

// The Sonos rooms, for the Music page's list of places (names and ids only;
// rooms play through the commands below with `roomIds`). Empty without Sonos.
router.get("/spotify/player/rooms", async (req: Request, res: Response) => {
  try {
    const { householdId, refusal } = await access(res);
    if (refusal?.problem === "not_allowed") {
      res.status(403).json({ error: refusal.error });
      return;
    }
    noStore(res);
    res.json({ rooms: await listPlaceRooms(householdId, req.log).catch(() => []) });
  } catch (err) {
    req.log.error({ err }, "Failed to list music rooms");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Commands. Expected Spotify problems answer 200 with ok: false, like the wall screen.
// play and play-item may name Sonos rooms (`roomIds`), as on the wall screen.
router.post("/spotify/player/command/:action", async (req: Request, res: Response) => {
  try {
    const { householdId, refusal } = await access(res);
    if (refusal?.problem === "not_allowed") {
      res.status(403).json({ error: refusal.error });
      return;
    }
    const command = parseMusicCommand(String(req.params.action), req.body);
    if (!command) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const config = spotifyConfig();
    if (!config || (refusal && refusal.problem !== "player_scopes")) {
      res.json({ ok: false, problem: refusal?.problem ?? "not_set_up", error: refusal?.error ?? "Spotify isn't set up for HomeHub yet." });
      return;
    }
    const roomIds = parsePlaceRooms(req.body);
    if (roomIds === undefined || (roomIds && command.kind !== "play" && command.kind !== "play_item")) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (roomIds && (command.kind === "play" || command.kind === "play_item")) {
      const played = await playInRoomsFromApp(householdId, command, roomIds, config, req.log);
      res.json(played.ok ? { ok: true } : { ok: false, problem: played.problem, error: played.error });
      return;
    }
    try {
      const allowExplicit = command.kind === "play_item" || command.kind === "play" ? await getAllowExplicit(householdId) : false;
      await runMusicCommand(householdId, command, config, spotifyTokenStore, allowExplicit);
      res.json({ ok: true });
    } catch (err) {
      const problem = err instanceof SpotifyError ? err.problem : "unavailable";
      if (problem === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Spotify command failed");
      res.json({ ok: false, problem, error: problemMessage(problem) });
    }
  } catch (err) {
    req.log.error({ err }, "Failed to send a music command");
    res.status(500).json({ error: "Internal server error" });
  }
});

// A short-lived access token for the Web Playback SDK's getOAuthToken. The
// refresh token never leaves the server, and refreshes go through the same
// one-at-a-time path as the wall screen. The token is never logged: request
// logs record only method and path (lib/requestLogging.ts), and nothing here
// logs the response.
router.post("/spotify/player/token", async (req: Request, res: Response) => {
  noStore(res);
  try {
    const { householdId, clerkId, refusal } = await access(res);
    if (refusal) {
      res.status(refusal.status).json({ problem: refusal.problem, error: refusal.error });
      return;
    }
    if (!tokenLimit(clerkId)) {
      res.status(PLAYER_RATE_LIMITED.status).json({ problem: PLAYER_RATE_LIMITED.problem, error: PLAYER_RATE_LIMITED.error });
      return;
    }
    try {
      // The player says Spotify rejected the last token before it expired:
      // get a fresh one instead of handing back the same cached token.
      if (req.body?.stale === true) dropSpotifyAccessToken(householdId);
      const { token, expiresAt } = await getSpotifyAccessToken(householdId, spotifyConfig()!, spotifyTokenStore);
      res.json({ accessToken: token, expiresInSeconds: Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)) });
    } catch (err) {
      const problem = err instanceof SpotifyError ? err.problem : "unavailable";
      if (problem === "unavailable") req.log.warn({ err: err instanceof SpotifyError ? err.message : "token refresh failed" }, "Couldn't get a Spotify token for the player");
      res.status(problem === "rate_limited" ? 429 : 409).json({ problem, error: problemMessage(problem) });
    }
  } catch (err) {
    req.log.error({ err: err instanceof Error ? err.message : "error" }, "Failed to issue a Spotify player token");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

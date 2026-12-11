import { randomBytes } from "node:crypto";
import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  SpotifyError,
  buildAuthorizeUrl,
  createPkcePair,
  exchangeCode,
  fetchProfile,
  forgetSpotifySession,
  missingScopes,
  PLAYER_SCOPES,
  spotifyConfig,
  spotifyRedirectUri,
} from "../lib/spotifyClient";
import { deleteSpotifyConnection, getSpotifyConnectionInfo, saveSpotifyConnection } from "../lib/spotifyConnection";
import { forgetMusicCache } from "../lib/kioskMusic";
import { deleteSpotifySpeakers } from "../lib/spotifySpeakerStore";
import { forgetKeepReady, forgetRoomSpeakers, forgetSpotifyWake } from "../lib/kioskSonos";

// Connecting Spotify, from Settings → Wall Screen. Mounted after
// requireApprovedHousehold, so a signed-in household member is required, and
// only a household admin (who also manages the rest of the wall screen) can
// connect or disconnect. The wall screen itself uses /api/kiosk/music*.

const router = Router();

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;
/** OAuth `state` → who started connecting, and the PKCE verifier. Single use; lost on restart, which only means trying again. */
const pending = new Map<string, { householdId: number; clerkId: string; verifier: string; expiresAt: number }>();

function prunePending(now = Date.now()): void {
  for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

function requireWallScreenAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect Spotify." });
    return null;
  }
  return scope;
}

router.get("/spotify/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const connection = await getSpotifyConnectionInfo(scope.householdId);
    res.json({
      // False until SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are set in Railway.
      appConfigured: spotifyConfig() !== null,
      redirectUri: spotifyRedirectUri(),
      canManage: scope.role === "family" && scope.isAdmin,
      connected: connection !== null,
      connectedAs: connection ? connection.displayName ?? connection.spotifyUserId : null,
      needsReconnect: connection?.needsReconnect ?? false,
      // Connected before "Play on this computer" existed: the remote still
      // works, but the browser player needs the newer scopes.
      playerNeedsReconnect: connection !== null && missingScopes(connection.scopes, PLAYER_SCOPES).length > 0,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load Spotify connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/spotify/connection/start", (req, res) => {
  const scope = requireWallScreenAdmin(res);
  if (!scope) return;
  const config = spotifyConfig();
  if (!config) {
    res.status(503).json({ error: "Spotify isn't set up yet. Add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Railway." });
    return;
  }
  prunePending();
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = createPkcePair();
  pending.set(state, { householdId: scope.householdId, clerkId: scope.clerkId, verifier, expiresAt: Date.now() + PENDING_TTL_MS });
  res.json({ url: buildAuthorizeUrl(config, state, challenge) });
});

// Spotify sends the browser back here (the redirect URI) after the parent says yes or no.
router.get("/spotify/callback", async (req, res) => {
  const back = (result: string) => res.redirect(303, `/settings?section=wall-screen&spotify=${encodeURIComponent(result)}`);
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const entry = state ? pending.get(state) : undefined;
  if (state) pending.delete(state);
  const scope = getApprovedHouseholdScope(res);
  if (!entry || entry.expiresAt <= Date.now() || entry.clerkId !== scope.clerkId || entry.householdId !== scope.householdId) {
    back("expired");
    return;
  }
  if (typeof req.query.error === "string") {
    back(req.query.error === "access_denied" ? "denied" : "failed");
    return;
  }
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const config = spotifyConfig();
  if (!code || !config) {
    back("failed");
    return;
  }
  try {
    const tokens = await exchangeCode(config, code, entry.verifier);
    if (!tokens.refreshToken) throw new SpotifyError("unavailable", "Spotify gave no refresh token");
    let profile: { id: string; displayName: string | null };
    try {
      profile = await fetchProfile(tokens.accessToken);
    } catch (error) {
      // A Spotify app in development mode refuses accounts that aren't on its User Management list.
      if (error instanceof SpotifyError && error.problem === "reconnect") {
        back("not_allowed");
        return;
      }
      throw error;
    }
    const before = await getSpotifyConnectionInfo(scope.householdId).catch(() => null);
    await saveSpotifyConnection(scope.householdId, {
      spotifyUserId: profile.id,
      displayName: profile.displayName,
      refreshToken: tokens.refreshToken,
      scopes: tokens.scope,
      connectedBy: scope.clerkId,
    });
    forgetSpotifySession(scope.householdId);
    forgetMusicCache(scope.householdId);
    // Another (or no) Spotify account: the rooms' old Spotify ids and wake results no longer apply.
    // The same account reconnected keeps its speakers' ids; another account's are no use (database first, then memory).
    if (before?.spotifyUserId !== profile.id) await deleteSpotifySpeakers(scope.householdId).catch(() => undefined);
    forgetRoomSpeakers(scope.householdId);
    forgetSpotifyWake(scope.householdId);
    forgetKeepReady(scope.householdId);
    back("connected");
  } catch (err) {
    req.log.warn({ err: err instanceof SpotifyError ? { problem: err.problem, message: err.message } : err }, "Spotify connection failed");
    back("failed");
  }
});

router.delete("/spotify/connection", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    await deleteSpotifyConnection(scope.householdId);
    forgetSpotifySession(scope.householdId);
    forgetMusicCache(scope.householdId);
    // Another (or no) Spotify account: the rooms' old Spotify ids and wake results no longer apply.
    await deleteSpotifySpeakers(scope.householdId).catch(() => undefined);
    forgetRoomSpeakers(scope.householdId);
    forgetSpotifyWake(scope.householdId);
    forgetKeepReady(scope.householdId);
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to disconnect Spotify");
    res.status(500).json({ error: "Couldn't disconnect Spotify. Please try again." });
  }
});

export default router;

import { randomBytes } from "node:crypto";
import { checkSonosAndSpotify } from "../lib/sonosSpotifyCheck";
import { spotifyConfig } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";
import { sonosTokenStore } from "../lib/sonosConnection";
import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  SonosError,
  buildSonosAuthorizeUrl,
  exchangeSonosCode,
  fetchSonosHouseholds,
  forgetSonosSession,
  sonosConfig,
  sonosRedirectUri,
} from "../lib/sonosClient";
import { deleteSonosConnection, getSonosConnectionInfo, saveSonosConnection } from "../lib/sonosConnection";
import { forgetSonosFavorites, forgetSonosCache } from "../lib/kioskSonos";

// Connecting Sonos, from Settings → Music → Sonos speakers. Mounted after
// requireApprovedHousehold, so a signed-in household member is required, and
// only a household admin can connect or disconnect. The wall screen itself
// uses /api/kiosk/sonos*.

const router = Router();

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;
/** OAuth `state` → who started connecting. Single use; lost on restart, which only means trying again. */
const pending = new Map<string, { householdId: number; clerkId: string; expiresAt: number }>();

function prunePending(now = Date.now()): void {
  for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

function requireWallScreenAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect Sonos." });
    return null;
  }
  return scope;
}

router.get("/sonos/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const connection = await getSonosConnectionInfo(scope.householdId);
    res.json({
      // False until SONOS_CLIENT_ID / SONOS_CLIENT_SECRET are set in Railway.
      appConfigured: sonosConfig() !== null,
      redirectUri: sonosRedirectUri(),
      canManage: scope.role === "family" && scope.isAdmin,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect ?? false,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to load Sonos connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

const CHECKS_PER_MINUTE = 6;
const checkTimes = new Map<number, number[]>();

// For a parent tracing "Spotify can't reach the Sport Court": the Sonos rooms next to what Spotify lists,
// with plain findings (lib/sonosSpotifyCheck.ts). Read-only; names appear only in this signed-in answer.
router.get("/sonos/check", async (req, res) => {
  const scope = requireWallScreenAdmin(res);
  if (!scope) return;
  const config = sonosConfig();
  if (!config) {
    res.status(503).json({ error: "Sonos isn't set up yet." });
    return;
  }
  const now = Date.now();
  const recent = (checkTimes.get(scope.householdId) ?? []).filter(at => now - at < 60_000);
  if (recent.length >= CHECKS_PER_MINUTE) {
    res.status(429).json({ error: "Try again in a minute." });
    return;
  }
  checkTimes.set(scope.householdId, [...recent, now]);
  try {
    const spotify = spotifyConfig();
    const result = await checkSonosAndSpotify(scope.householdId, { config, store: sonosTokenStore }, spotify ? { config: spotify, store: spotifyTokenStore } : null);
    res.set("Cache-Control", "no-store");
    res.json(result);
  } catch (err) {
    req.log.warn({ err: err instanceof Error ? err.name : "error" }, "Sonos/Spotify check failed");
    res.status(500).json({ error: "The check couldn't run. Try again." });
  }
});

router.post("/sonos/connection/start", (req, res) => {
  const scope = requireWallScreenAdmin(res);
  if (!scope) return;
  const config = sonosConfig();
  if (!config) {
    res.status(503).json({ error: "Sonos isn't set up yet. Add SONOS_CLIENT_ID and SONOS_CLIENT_SECRET in Railway." });
    return;
  }
  prunePending();
  const state = randomBytes(24).toString("base64url");
  pending.set(state, { householdId: scope.householdId, clerkId: scope.clerkId, expiresAt: Date.now() + PENDING_TTL_MS });
  res.json({ url: buildSonosAuthorizeUrl(config, state) });
});

// Sonos sends the browser back here (the redirect URI) after the parent says yes or no.
router.get("/sonos/callback", async (req, res) => {
  const back = (result: string) => res.redirect(303, `/settings/music?sonos=${encodeURIComponent(result)}#sonos`);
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
  const config = sonosConfig();
  if (!code || !config) {
    back("failed");
    return;
  }
  try {
    const tokens = await exchangeSonosCode(config, code);
    if (!tokens.refreshToken) throw new SonosError("unavailable", "Sonos gave no refresh token");
    const households = await fetchSonosHouseholds(config, tokens.accessToken);
    if (households.length === 0) {
      back("no_speakers");
      return;
    }
    // One Sonos system per HomeHub household; an account with several uses its first.
    await saveSonosConnection(scope.householdId, {
      sonosHouseholdId: households[0],
      refreshToken: tokens.refreshToken,
      connectedBy: scope.clerkId,
    });
    forgetSonosSession(scope.householdId);
    forgetSonosCache(scope.householdId);
    forgetSonosFavorites(scope.householdId);
    back("connected");
  } catch (err) {
    // Never the raw error: a database error's message holds the values it tried to save (the encrypted token).
    req.log.warn({ err: err instanceof SonosError ? { problem: err.problem, message: err.message } : { name: err instanceof Error ? err.name : "unknown" } }, "Sonos connection failed");
    // Sonos asking HomeHub to slow down isn't a broken connection: the one already saved keeps working.
    back(err instanceof SonosError && err.problem === "rate_limited" ? "busy" : "failed");
  }
});

router.delete("/sonos/connection", async (req, res) => {
  try {
    const scope = requireWallScreenAdmin(res);
    if (!scope) return;
    await deleteSonosConnection(scope.householdId);
    forgetSonosSession(scope.householdId);
    forgetSonosCache(scope.householdId);
    forgetSonosFavorites(scope.householdId);
    res.status(204).send();
  } catch (err) {
    req.log.error({ err: { name: err instanceof Error ? err.name : "unknown" } }, "Failed to disconnect Sonos");
    res.status(500).json({ error: "Couldn't disconnect Sonos. Please try again." });
  }
});

export default router;

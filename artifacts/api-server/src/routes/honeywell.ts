import { randomBytes } from "node:crypto";
import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  HoneywellError,
  buildHoneywellAuthorizeUrl,
  exchangeHoneywellCode,
  forgetHoneywellSession,
  honeywellConfig,
  honeywellRedirectUri,
} from "../lib/honeywellClient";
import { deleteHoneywellConnection, getHoneywellConnectionInfo, honeywellTokenStore, saveHoneywellConnection } from "../lib/honeywellConnection";
import { forgetThermostatCache, getThermostats } from "../lib/thermostats";
import { ecobeeTokenStore } from "../lib/ecobeeConnection";

// Connecting Honeywell Home (Resideo) from Settings → Thermostats, and reading
// thermostats in the signed-in app. Mounted after requireApprovedHousehold, so
// a signed-in household member is required; only a household admin can connect
// or disconnect. Nothing here is reachable from the wall screen (/api/kiosk).

const router = Router();

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;
/** OAuth `state` → who started connecting. Single use; lost on restart, which only means trying again. */
const pending = new Map<string, { householdId: number; clerkId: string; expiresAt: number }>();

function prunePending(now = Date.now()): void {
  for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect a thermostat." });
    return null;
  }
  return scope;
}

/** A short, safe description of a failure for the log: never the error object, which could carry provider text. */
function reason(err: unknown): string {
  return err instanceof HoneywellError ? err.problem : err instanceof Error ? err.name : "unknown";
}

router.get("/thermostats", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.setHeader("Cache-Control", "no-store");
    // Family only: a cleaner's account is limited to one property, and readings
    // (a vacation hold, heat turned down) can tell that a house is empty.
    if (scope.role !== "family") {
      res.json({ thermostats: [], providers: [] });
      return;
    }
    const snapshot = await getThermostats(scope.householdId, { honeywellStore: honeywellTokenStore, ecobeeStore: ecobeeTokenStore });
    res.json(snapshot);
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load thermostats");
    res.status(500).json({ error: "Couldn't load the thermostats." });
  }
});

router.get("/honeywell/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const connection = await getHoneywellConnectionInfo(scope.householdId);
    res.json({
      // False until HONEYWELL_CONSUMER_KEY / HONEYWELL_CONSUMER_SECRET are set in Railway.
      appConfigured: honeywellConfig() !== null,
      redirectUri: honeywellRedirectUri(),
      canManage: scope.role === "family" && scope.isAdmin,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect ?? false,
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load Honeywell connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/honeywell/connection/start", (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const config = honeywellConfig();
  if (!config) {
    res.status(503).json({ error: "Honeywell isn't set up yet. Add HONEYWELL_CONSUMER_KEY and HONEYWELL_CONSUMER_SECRET in Railway." });
    return;
  }
  prunePending();
  const state = randomBytes(24).toString("base64url");
  pending.set(state, { householdId: scope.householdId, clerkId: scope.clerkId, expiresAt: Date.now() + PENDING_TTL_MS });
  res.json({ url: buildHoneywellAuthorizeUrl(config, state) });
});

// Resideo sends the browser back here (the callback URL) after the parent says yes or no.
router.get("/honeywell/callback", async (req, res) => {
  const back = (result: string) => res.redirect(303, `/settings?section=thermostats&honeywell=${encodeURIComponent(result)}`);
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const entry = state ? pending.get(state) : undefined;
  if (state) pending.delete(state);
  const scope = getApprovedHouseholdScope(res);
  if (!entry || entry.expiresAt <= Date.now() || entry.clerkId !== scope.clerkId || entry.householdId !== scope.householdId
    || scope.role !== "family" || !scope.isAdmin) {
    back("expired");
    return;
  }
  if (typeof req.query.error === "string") {
    back(req.query.error === "access_denied" ? "denied" : "failed");
    return;
  }
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const config = honeywellConfig();
  if (!code || !config) {
    back("failed");
    return;
  }
  try {
    const tokens = await exchangeHoneywellCode(config, code);
    if (!tokens.refreshToken) throw new HoneywellError("unavailable", "no refresh token");
    await saveHoneywellConnection(scope.householdId, { refreshToken: tokens.refreshToken, connectedBy: scope.clerkId });
    forgetHoneywellSession(scope.householdId);
    forgetThermostatCache(scope.householdId, "honeywell");
    back("connected");
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Honeywell connection failed");
    back("failed");
  }
});

router.delete("/honeywell/connection", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    await deleteHoneywellConnection(scope.householdId);
    forgetHoneywellSession(scope.householdId);
    forgetThermostatCache(scope.householdId, "honeywell");
    res.status(204).send();
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to disconnect Honeywell");
    res.status(500).json({ error: "Couldn't disconnect Honeywell. Please try again." });
  }
});

export default router;

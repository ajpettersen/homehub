import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { AlexaError, alexaProblemMessage, finishAlexaSignIn, startAlexaSignIn, type AlexaPendingSignIn } from "../lib/alexaClient";
import { alexaStore, deleteAlexaConnection, getAlexaConnectionInfo, saveAlexaConnection } from "../lib/alexaConnection";
import { forgetAlexaCache, getEchoState } from "../lib/kioskAlexa";

// Connecting Amazon Alexa (for music on the Echos), from Settings → Wall
// Screen. Mounted after requireApprovedHousehold; only a household admin can
// connect or disconnect. The parent signs in on Amazon's own page in their own
// browser and pastes back the address it ends on; HomeHub never sees the
// Amazon password. The wall screen itself uses /api/kiosk/alexa and music.

const router = Router();

const PENDING_TTL_MS = 15 * 60_000;
/** One sign-in in progress per household; lost on restart, which only means starting again. */
const pending = new Map<number, { clerkId: string; expiresAt: number; signIn: AlexaPendingSignIn }>();
/** Finishing calls Amazon, so a few tries per household per ten minutes. */
const FINISH_TRIES = 5;
const finishTries = new Map<number, number[]>();

function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect Alexa." });
    return null;
  }
  return scope;
}

router.get("/alexa/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const canManage = scope.role === "family" && scope.isAdmin;
    const connection = await getAlexaConnectionInfo(scope.householdId);
    const state = connection && !connection.needsReconnect && canManage ? await getEchoState(scope.householdId, alexaStore) : null;
    res.set("Cache-Control", "no-store");
    res.json({
      canManage,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect || state?.error === "reconnect",
      // Names only, so a parent can check the right account is connected.
      echos: state?.echos.map(echo => ({ name: echo.name, group: echo.group })) ?? [],
      problem: state?.error && state.error !== "reconnect" ? alexaProblemMessage(state.error) : null,
    });
  } catch (err) {
    req.log.error({ err: { name: err instanceof Error ? err.name : "unknown" } }, "Failed to load Alexa connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/alexa/connection/start", (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const { url, pending: signIn } = startAlexaSignIn();
  pending.set(scope.householdId, { clerkId: scope.clerkId, expiresAt: Date.now() + PENDING_TTL_MS, signIn });
  res.set("Cache-Control", "no-store");
  res.json({ url });
});

router.post("/alexa/connection/finish", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const address = typeof req.body?.address === "string" ? req.body.address.slice(0, 4096) : "";
  const entry = pending.get(scope.householdId);
  if (!entry || entry.expiresAt <= Date.now() || entry.clerkId !== scope.clerkId) {
    res.status(400).json({ problem: "sign_in_expired", error: alexaProblemMessage("sign_in_expired") });
    return;
  }
  const now = Date.now();
  const tries = (finishTries.get(scope.householdId) ?? []).filter(at => now - at < 10 * 60_000);
  if (tries.length >= FINISH_TRIES) {
    res.status(429).json({ problem: "rate_limited", error: "Too many tries. Wait ten minutes, then start again." });
    return;
  }
  finishTries.set(scope.householdId, [...tries, now]);
  try {
    const login = await finishAlexaSignIn(address, entry.signIn);
    pending.delete(scope.householdId);
    await saveAlexaConnection(scope.householdId, login, scope.clerkId);
    forgetAlexaCache(scope.householdId);
    res.json({ ok: true });
  } catch (err) {
    // Never the raw error or the address: both can hold Amazon's one-time code or tokens.
    const problem = err instanceof AlexaError ? err.problem : "unavailable";
    req.log.warn({ problem }, "Alexa connection failed");
    res.status(problem === "bad_landing" ? 400 : 502).json({ problem, error: alexaProblemMessage(problem) });
  }
});

router.delete("/alexa/connection", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    await deleteAlexaConnection(scope.householdId);
    pending.delete(scope.householdId);
    forgetAlexaCache(scope.householdId);
    res.status(204).send();
  } catch (err) {
    req.log.error({ err: { name: err instanceof Error ? err.name : "unknown" } }, "Failed to disconnect Alexa");
    res.status(500).json({ error: "Couldn't disconnect Alexa. Please try again." });
  }
});

export default router;

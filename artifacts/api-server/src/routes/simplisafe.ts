import { randomBytes } from "node:crypto";
import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  SimplisafeError,
  buildSimplisafeAuthorizeUrl,
  countSimplisafeSystems,
  createSimplisafeVerifier,
  exchangeSimplisafeCode,
  extractSimplisafeCode,
  fetchSimplisafeUserId,
  forgetSimplisafeSession,
  simplisafeProblemMessage,
} from "../lib/simplisafeClient";
import { deleteSimplisafeConnection, getSimplisafeConnectionInfo, saveSimplisafeConnection, simplisafeTokenStore } from "../lib/simplisafeConnection";
import { forgetSecurityCache, getCabinSecurity } from "../lib/cabinSecurity";

// The cabin's SimpliSafe system in the signed-in app: connect (household
// admin) and read its status (family accounts). Mounted after
// requireApprovedHousehold.
//
// READ-ONLY, on purpose. There is no arm, disarm, PIN, lock, camera or
// settings route, and none of this is reachable from the wall screen
// (/api/kiosk) or voice. Adding any control needs the owner's explicit
// approval, a confirmation step, and kiosk-security-reviewer first.

const router = Router();

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;
const CODE_TRIES = 5;
/** Code exchanges per household per 15 minutes, so HomeHub can't hammer SimpliSafe's sign-in. */
const WINDOW_MS = 15 * 60_000;
const EXCHANGES_PER_WINDOW = 8;
const exchanges = new Map<number, number[]>();

function allowExchange(householdId: number, now = Date.now()): boolean {
  const recent = (exchanges.get(householdId) ?? []).filter(at => at > now - WINDOW_MS);
  if (recent.length >= EXCHANGES_PER_WINDOW) return false;
  exchanges.set(householdId, [...recent, now]);
  return true;
}
/** A sign-in started → who started it and the PKCE verifier. The browser holds only the random id. */
const pending = new Map<string, { householdId: number; clerkId: string; verifier: string; expiresAt: number; tries: number }>();

function prunePending(now = Date.now()): void {
  for (const [id, entry] of pending) if (entry.expiresAt <= now) pending.delete(id);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect the security system." });
    return null;
  }
  return scope;
}

/** A short, safe description of a failure for the log: never the error object, which could carry provider or database text. */
function reason(err: unknown): string {
  return err instanceof SimplisafeError ? err.problem : err instanceof Error ? err.name : "unknown";
}

router.get("/security", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.setHeader("Cache-Control", "no-store");
    // Family only: whether a house is armed or empty is not for a cleaner's account.
    if (scope.role !== "family") {
      res.json({ connected: false, systems: [], problem: null, problemMessage: null, readAt: null });
      return;
    }
    res.json(await getCabinSecurity(scope.householdId, simplisafeTokenStore));
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load security status");
    res.status(500).json({ error: "Couldn't load the security system." });
  }
});

router.get("/simplisafe/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.status(403).json({ error: "Not available." });
      return;
    }
    const connection = await getSimplisafeConnectionInfo(scope.householdId);
    res.json({
      canManage: scope.isAdmin,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect ?? false,
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load SimpliSafe connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Step 1: a sign-in link for SimpliSafe's own page.
router.post("/simplisafe/connection/start", (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  prunePending();
  const id = randomBytes(24).toString("base64url");
  const verifier = createSimplisafeVerifier();
  pending.set(id, { householdId: scope.householdId, clerkId: scope.clerkId, verifier, expiresAt: Date.now() + PENDING_TTL_MS, tries: 0 });
  res.json({ id, url: buildSimplisafeAuthorizeUrl(verifier) });
});

// Step 2: the code SimpliSafe tried to hand to its iPhone app, pasted back by the parent.
router.post("/simplisafe/connection/code", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const entry = id ? pending.get(id) : undefined;
  if (!entry || entry.expiresAt <= Date.now() || entry.householdId !== scope.householdId || entry.clerkId !== scope.clerkId) {
    if (id) pending.delete(id);
    res.status(410).json({ problem: "expired", error: "That took too long. Start again to get a fresh sign-in link." });
    return;
  }
  const code = extractSimplisafeCode(typeof req.body?.code === "string" ? req.body.code : "");
  if (!code) {
    res.status(400).json({ error: "Paste the whole address that starts with com.simplisafe.mobile://, or just the code after code=." });
    return;
  }
  if (!allowExchange(scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: "Too many tries. Wait 15 minutes, then start again." });
    return;
  }
  entry.tries += 1;
  // Each code works once at SimpliSafe; the verifier is ours, so allow a few pastes, then start over.
  if (entry.tries >= CODE_TRIES) pending.delete(id);
  try {
    const tokens = await exchangeSimplisafeCode(code, entry.verifier);
    pending.delete(id);
    if (!tokens.refreshToken) throw new SimplisafeError("unavailable", "no refresh token");
    const userId = await fetchSimplisafeUserId(tokens.accessToken);
    if ((await countSimplisafeSystems(tokens.accessToken, userId)) === 0) throw new SimplisafeError("no_system", "no active system");
    await saveSimplisafeConnection(scope.householdId, { refreshToken: tokens.refreshToken, userId, connectedBy: scope.clerkId });
    forgetSimplisafeSession(scope.householdId);
    forgetSecurityCache(scope.householdId);
    res.json({ connected: true });
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "SimpliSafe connection failed");
    const problem = err instanceof SimplisafeError ? err.problem : "unavailable";
    if (problem !== "bad_code") pending.delete(id);
    res.status(problem === "bad_code" ? 401 : problem === "no_system" ? 422 : problem === "rate_limited" ? 429 : 502)
      .json({ problem, error: simplisafeProblemMessage(problem) });
  }
});

router.delete("/simplisafe/connection", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    await deleteSimplisafeConnection(scope.householdId);
    forgetSimplisafeSession(scope.householdId);
    forgetSecurityCache(scope.householdId);
    res.status(204).send();
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to disconnect SimpliSafe");
    res.status(500).json({ error: "Couldn't disconnect SimpliSafe. Please try again." });
  }
});

export default router;

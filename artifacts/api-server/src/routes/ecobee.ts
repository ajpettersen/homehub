import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import {
  EcobeeError,
  ecobeeProblemMessage,
  ECOBEE_CHANGE_SCOPE,
  ECOBEE_SCOPE,
  extraEcobeeScopes,
  forgetEcobeeSession,
  startEcobeeLogin,
  submitEcobeeMfa,
  type EcobeeMfaChallenge,
  type EcobeeTokens,
} from "../lib/ecobeeClient";
import { deleteEcobeeConnection, getEcobeeConnectionInfo, saveEcobeeConnection } from "../lib/ecobeeConnection";
import { forgetThermostatCache } from "../lib/thermostats";

// Connecting ecobee from Settings → Thermostats with the ecobee.com email and
// password (ecobee no longer issues developer keys; see lib/ecobeeClient.ts).
// Mounted after requireApprovedHousehold; only a household admin can connect
// or disconnect. The password is used once, here, and never stored, logged or
// echoed back. Nothing here is reachable from the wall screen (/api/kiosk).

const router = Router();

const WINDOW_MS = 15 * 60_000;
/** Sign-in attempts per household, and for the whole server, per 15 minutes: enough for typos. */
const HOUSEHOLD_ATTEMPTS = 5;
const SERVER_ATTEMPTS = 20;
/**
 * Wrong passwords or codes per household per day. ecobee's sign-in (Auth0)
 * blocks an account from an address after about 10 failures, and every
 * HomeHub sign-in comes from the server's one address, so stop well before.
 */
const DAY_MS = 24 * 60 * 60_000;
const HOUSEHOLD_DAILY_FAILURES = 6;
const MFA_TTL_MS = 5 * 60_000;
const MFA_TRIES = 5;
const MAX_PENDING = 50;

const attempts = new Map<string, number[]>();
/** Two-step challenges waiting for a code. The browser only ever holds the random id. */
const pendingMfa = new Map<string, { householdId: number; clerkId: string; challenge: EcobeeMfaChallenge; allowChanges: boolean; expiresAt: number; tries: number }>();

function allowAttempt(householdId: number, now = Date.now()): boolean {
  const fresh = (key: string) => (attempts.get(key) ?? []).filter(at => at > now - WINDOW_MS);
  const household = fresh(`h:${householdId}`);
  const server = fresh("server");
  if (household.length >= HOUSEHOLD_ATTEMPTS || server.length >= SERVER_ATTEMPTS) return false;
  attempts.set(`h:${householdId}`, [...household, now]);
  attempts.set("server", [...server, now]);
  return true;
}

const failures = new Map<number, number[]>();

function recentFailures(householdId: number, now = Date.now()): number[] {
  const kept = (failures.get(householdId) ?? []).filter(at => at > now - DAY_MS);
  failures.set(householdId, kept);
  return kept;
}

function noteFailure(householdId: number, err: unknown): void {
  if (err instanceof EcobeeError && (err.problem === "wrong_login" || err.problem === "wrong_code")) {
    failures.set(householdId, [...recentFailures(householdId), Date.now()]);
  }
}

const TOO_MANY_TODAY = "Too many wrong tries today. To keep ecobee from blocking the account, HomeHub will try again tomorrow. Check the password by signing in at ecobee.com first.";

function prunePending(now = Date.now()): void {
  for (const [id, entry] of pendingMfa) if (entry.expiresAt <= now) pendingMfa.delete(id);
  while (pendingMfa.size >= MAX_PENDING) pendingMfa.delete(pendingMfa.keys().next().value!);
}

function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect a thermostat." });
    return null;
  }
  return scope;
}

/** A short, safe description of a failure for the log: never the error object, which could carry provider or database text. */
function reason(err: unknown): string {
  return err instanceof EcobeeError ? err.problem : err instanceof Error ? err.name : "unknown";
}

function sendProblem(res: Response, err: unknown): void {
  const problem = err instanceof EcobeeError ? err.problem : "unavailable";
  const status = problem === "wrong_login" || problem === "wrong_code" ? 401
    : problem === "unsupported_mfa" ? 422
      : problem === "rate_limited" ? 429
        : 502;
  res.status(status).json({ problem, error: ecobeeProblemMessage(problem) });
}

async function finish(req: Request, res: Response, scope: PropertyAuthorizationScope, tokens: EcobeeTokens, allowChanges: boolean): Promise<void> {
  await saveEcobeeConnection(scope.householdId, { refreshToken: tokens.refreshToken!, connectedBy: scope.clerkId, allowChanges });
  forgetEcobeeSession(scope.householdId);
  forgetThermostatCache(scope.householdId, "ecobee");
  failures.delete(scope.householdId);
  // ecobee's sign-in may grant its defaults on top of what HomeHub asked for.
  // HomeHub still only uses what was asked; say so rather than hide it.
  const extra = extraEcobeeScopes(tokens.scope, allowChanges ? ECOBEE_CHANGE_SCOPE : ECOBEE_SCOPE);
  if (extra.length > 0) req.log.warn({ extraScopes: extra }, "ecobee granted more access than asked for");
  res.json({ connected: true, broaderAccess: extra.length > 0 });
}

router.get("/ecobee/connection", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const connection = await getEcobeeConnectionInfo(scope.householdId);
    res.json({
      canManage: scope.role === "family" && scope.isAdmin,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect ?? false,
      allowChanges: connection?.allowChanges ?? false,
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load ecobee connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Step 1: email and password. Answers { connected: true }, or { mfa: { id, type } } when ecobee asks for a code.
router.post("/ecobee/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  // "Allow changing the temperature from HomeHub": asks ecobee for smartWrite too. Off unless ticked.
  const allowChanges = req.body?.allowChanges === true;
  if (!email || email.length > 254 || !email.includes("@") || !password || password.length > 256) {
    res.status(400).json({ error: "Enter the email and password you use for ecobee.com." });
    return;
  }
  if (recentFailures(scope.householdId).length >= HOUSEHOLD_DAILY_FAILURES) {
    res.status(429).json({ problem: "rate_limited", error: TOO_MANY_TODAY });
    return;
  }
  if (!allowAttempt(scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: "Too many tries. Wait 15 minutes so ecobee doesn't lock the account, then try again." });
    return;
  }
  try {
    const result = await startEcobeeLogin(email, password, allowChanges ? ECOBEE_CHANGE_SCOPE : ECOBEE_SCOPE);
    if (result.kind === "mfa") {
      prunePending();
      const id = randomBytes(24).toString("base64url");
      pendingMfa.set(id, { householdId: scope.householdId, clerkId: scope.clerkId, challenge: result.challenge, allowChanges, expiresAt: Date.now() + MFA_TTL_MS, tries: 0 });
      res.json({ mfa: { id, type: result.challenge.mfaType } });
      return;
    }
    await finish(req, res, scope, result.tokens, allowChanges);
  } catch (err) {
    noteFailure(scope.householdId, err);
    req.log.warn({ reason: reason(err) }, "ecobee sign-in failed");
    sendProblem(res, err);
  }
});

// Step 2 (only when asked): the code from the authenticator app or text message.
router.post("/ecobee/connection/mfa", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const code = typeof req.body?.code === "string" ? req.body.code.replace(/\s+/g, "") : "";
  const entry = id ? pendingMfa.get(id) : undefined;
  if (!entry || entry.expiresAt <= Date.now() || entry.householdId !== scope.householdId || entry.clerkId !== scope.clerkId) {
    if (id) pendingMfa.delete(id);
    res.status(410).json({ problem: "expired", error: "That took too long. Start again with your email and password." });
    return;
  }
  if (!/^\d{4,10}$/.test(code)) {
    res.status(400).json({ error: "Enter the code from your authenticator app or text message." });
    return;
  }
  if (recentFailures(scope.householdId).length >= HOUSEHOLD_DAILY_FAILURES) {
    pendingMfa.delete(id);
    res.status(429).json({ problem: "rate_limited", error: TOO_MANY_TODAY });
    return;
  }
  entry.tries += 1;
  if (entry.tries >= MFA_TRIES) pendingMfa.delete(id);
  try {
    const tokens = await submitEcobeeMfa(entry.challenge, code);
    pendingMfa.delete(id);
    await finish(req, res, scope, tokens, entry.allowChanges);
  } catch (err) {
    noteFailure(scope.householdId, err);
    if (!(err instanceof EcobeeError && err.problem === "wrong_code")) pendingMfa.delete(id);
    req.log.warn({ reason: reason(err) }, "ecobee two-step sign-in failed");
    sendProblem(res, err);
  }
});

router.delete("/ecobee/connection", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    await deleteEcobeeConnection(scope.householdId);
    forgetEcobeeSession(scope.householdId);
    forgetThermostatCache(scope.householdId, "ecobee");
    res.status(204).send();
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to disconnect ecobee");
    res.status(500).json({ error: "Couldn't disconnect ecobee. Please try again." });
  }
});

export default router;

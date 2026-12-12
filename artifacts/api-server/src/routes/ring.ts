import { Router, type Response } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { RingError, forgetRingSession, rememberRingSession, ringProblemMessage, ringSignIn } from "../lib/ringClient";
import { deleteRingConnection, getRingConnectionInfo, ringHardwareIdFor, ringTokenStore, saveRingConnection } from "../lib/ringConnection";
import { forgetRingCache, getRingSnapshot } from "../lib/ringStatus";

// The household's Ring doorbells and cameras in the signed-in app: connect
// with the Ring email, password and two-step code, then read the device list
// and recent dings and motion. Mounted after requireApprovedHousehold, and
// every route is parents only: camera activity says who is home and when.
// Connecting and disconnecting need a household administrator.
//
// READ-ONLY, on purpose. No snapshots, recordings, live view, settings,
// sirens or lights, and none of this is reachable from the wall screen
// (/api/kiosk) or voice. The password and code are used once, here, and are
// never stored, logged or echoed back. Adding anything more needs the
// owner's explicit approval and kiosk-security-reviewer first.

const router = Router();

const WINDOW_MS = 15 * 60_000;
/**
 * Every sign-in without a code makes Ring text or email one, and Ring stops
 * after 10 codes in 10 minutes. Stay well under that, per household and for
 * the whole server (all of HomeHub's sign-ins come from one address).
 */
const CODE_REQUESTS_PER_HOUSEHOLD = 4;
const CODE_REQUESTS_PER_SERVER = 12;
/** Sign-ins that carry a code, per household per 15 minutes. */
const CODE_TRIES_PER_HOUSEHOLD = 8;
const CODE_TRIES_PER_SERVER = 30;
/** Wrong passwords or codes per household per day, so HomeHub can't be used to guess at a Ring account. */
const DAY_MS = 24 * 60 * 60_000;
const DAILY_FAILURES = 8;

const attempts = new Map<string, number[]>();

function allow(kind: "request" | "try", householdId: number, now = Date.now()): boolean {
  const [perHousehold, perServer] = kind === "request"
    ? [CODE_REQUESTS_PER_HOUSEHOLD, CODE_REQUESTS_PER_SERVER]
    : [CODE_TRIES_PER_HOUSEHOLD, CODE_TRIES_PER_SERVER];
  const fresh = (key: string) => (attempts.get(key) ?? []).filter(at => at > now - WINDOW_MS);
  const household = fresh(`${kind}:${householdId}`);
  const server = fresh(`${kind}:server`);
  if (household.length >= perHousehold || server.length >= perServer) return false;
  attempts.set(`${kind}:${householdId}`, [...household, now]);
  attempts.set(`${kind}:server`, [...server, now]);
  return true;
}

const failures = new Map<number, number[]>();

function recentFailures(householdId: number, now = Date.now()): number[] {
  const kept = (failures.get(householdId) ?? []).filter(at => at > now - DAY_MS);
  if (kept.length > 0) failures.set(householdId, kept);
  else failures.delete(householdId);
  return kept;
}

function noteFailure(householdId: number, err: unknown): void {
  if (err instanceof RingError && (err.problem === "wrong_login" || err.problem === "wrong_code")) {
    failures.set(householdId, [...recentFailures(householdId), Date.now()]);
  }
}

/** Parents only: a household admin, or an approved adult linked to a family record. */
function requireParent(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !(scope.isAdmin || isApprovedLinkedAdultScope(scope))) {
    res.status(403).json({ error: "Only a parent can see or connect Ring." });
    return null;
  }
  return scope;
}

/** Connecting, replacing and disconnecting are for a household administrator, like the thermostats and the security system. */
function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect or disconnect Ring." });
    return null;
  }
  return scope;
}

/** A short, safe description of a failure for the log: never the error object, which could carry provider or database text. */
function reason(err: unknown): string {
  return err instanceof RingError ? err.problem : err instanceof Error ? err.name : "unknown";
}

function sendProblem(res: Response, err: unknown): void {
  const problem = err instanceof RingError ? err.problem : "unavailable";
  const status = problem === "wrong_login" || problem === "wrong_code" ? 401
    : problem === "rate_limited" || problem === "too_many_codes" ? 429
      : 502;
  res.status(status).json({ problem, error: ringProblemMessage(problem) });
}

router.get("/ring/connection", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  try {
    const connection = await getRingConnectionInfo(scope.householdId);
    res.json({ canManage: scope.isAdmin, connected: connection !== null, needsReconnect: connection?.needsReconnect ?? false });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load Ring connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Connect. First with the email and password: Ring sends a code and this
// answers { needsCode }. Then the same again with the code: { connected }.
// (Ring's second step needs the password again, so the browser sends it
// twice and the server keeps nothing in between.)
router.post("/ring/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const rawCode = typeof req.body?.code === "string" ? req.body.code.replace(/[\s-]+/g, "") : "";
  if (!email || email.length > 254 || !email.includes("@") || !password || password.length > 256) {
    res.status(400).json({ error: "Enter the email and password you use for the Ring app." });
    return;
  }
  if (rawCode && !/^\d{4,10}$/.test(rawCode)) {
    res.status(400).json({ error: "Enter the code Ring sent you (numbers only)." });
    return;
  }
  if (recentFailures(scope.householdId).length >= DAILY_FAILURES) {
    res.status(429).json({ problem: "rate_limited", error: "Too many wrong tries today. Check the password in the Ring app, then try again tomorrow." });
    return;
  }
  if (!allow(rawCode ? "try" : "request", scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: "Too many tries. Wait 15 minutes so Ring doesn't stop sending codes, then try again." });
    return;
  }
  try {
    const hardwareId = await ringHardwareIdFor(scope.householdId);
    const result = await ringSignIn({ email, password, code: rawCode || undefined, hardwareId });
    if (result.kind === "code") {
      // Ring asked for a code even though one was sent: it may have texted another, so count it as a request too.
      if (rawCode) allow("request", scope.householdId);
      res.json({ needsCode: true, via: result.via, hint: result.hint });
      return;
    }
    await saveRingConnection(scope.householdId, { refreshToken: result.tokens.refreshToken, hardwareId, connectedBy: scope.clerkId });
    rememberRingSession(scope.householdId, result.tokens, hardwareId);
    forgetRingCache(scope.householdId);
    // The day's wrong tries are deliberately not cleared here: connecting your own account must not reset guessing at another.
    res.json({ connected: true });
  } catch (err) {
    noteFailure(scope.householdId, err);
    req.log.warn({ reason: reason(err) }, "Ring sign-in failed");
    sendProblem(res, err);
  }
});

router.delete("/ring/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  try {
    await deleteRingConnection(scope.householdId);
    forgetRingSession(scope.householdId);
    forgetRingCache(scope.householdId);
    res.status(204).send();
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to disconnect Ring");
    res.status(500).json({ error: "Couldn't disconnect Ring. Please try again." });
  }
});

router.get("/ring/devices", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  try {
    const { connected, devices, problem, problemMessage, readAt } = await getRingSnapshot(scope.householdId, ringTokenStore);
    res.set("Cache-Control", "no-store").json({ connected, devices, problem, problemMessage, readAt });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to read Ring devices");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/ring/events", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  try {
    const { connected, events, eventsPartial, problem, problemMessage, readAt } = await getRingSnapshot(scope.householdId, ringTokenStore);
    res.set("Cache-Control", "no-store").json({ connected, events, eventsPartial, problem, problemMessage, readAt });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to read Ring events");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

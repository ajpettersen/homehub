import { randomBytes } from "node:crypto";
import { Router, type Response } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { actorForAccount } from "../lib/householdActivity";
import {
  RoborockError,
  requestRoborockCode,
  roborockCodeHold,
  signInWithRoborockCode,
  type PendingRoborockSignIn,
  type RoborockCodeHold,
  type RoborockProblem,
} from "../lib/roborockClient";
import { deleteRoborockConnection, getRoborockConnectionInfo, roborockReady, saveRoborockConnection } from "../lib/roborockConnection";
import { forgetVacuums, readVacuums, runVacuumCommand, takeAppVacuumCommand, type VacuumAction, type VacuumCommandProblem } from "../lib/vacuums";

// Roborock robot vacuums: connecting in Settings → Home & devices → Roborock
// (a household admin, with the account's email and the code Roborock emails;
// never a password), and the vacuums on Home (parents only: start, pause,
// send home, clean a room). Mounted after requireApprovedHousehold. The wall
// screen reaches the vacuum only through Homie (routes/kioskVoice.ts).
//
// Logs carry a problem code, counts and milliseconds only: never the email,
// the code, a token, a key, a vacuum's id or a room name.

const router = Router();

const WINDOW_MS = 15 * 60_000;
/** Sign-in steps (asking for a code, or using one) per household and for the whole server, per 15 minutes. */
const HOUSEHOLD_ATTEMPTS = 5;
const SERVER_ATTEMPTS = 20;
/** Wrong codes or emails per household per day: stop well before Roborock might lock the account. */
const DAY_MS = 24 * 60 * 60_000;
const HOUSEHOLD_DAILY_FAILURES = 6;
/** A code is good for a few minutes at Roborock; the browser's id for it here lasts 10. */
const PENDING_TTL_MS = 10 * 60_000;
const PENDING_TRIES = 5;
const MAX_PENDING = 50;

const attempts = new Map<string, number[]>();
const failures = new Map<number, number[]>();
/** Sign-ins waiting for the emailed code. The browser only ever holds the random id. */
const pending = new Map<string, { householdId: number; clerkId: string; email: string; signIn: PendingRoborockSignIn; expiresAt: number; tries: number }>();

// The database reads below; a test swaps in its own.
let reads = { ready: roborockReady, connection: getRoborockConnectionInfo };
/** Tests only: stand-ins for the database reads (null puts the real ones back). */
export function setRoborockRouteReadsForTests(next: typeof reads | null): void {
  reads = next ?? { ready: roborockReady, connection: getRoborockConnectionInfo };
}

function allowAttempt(householdId: number, now = Date.now()): boolean {
  const fresh = (key: string) => (attempts.get(key) ?? []).filter(at => at > now - WINDOW_MS);
  const household = fresh(`h:${householdId}`);
  const server = fresh("server");
  if (household.length >= HOUSEHOLD_ATTEMPTS || server.length >= SERVER_ATTEMPTS) return false;
  attempts.set(`h:${householdId}`, [...household, now]);
  attempts.set("server", [...server, now]);
  return true;
}

function recentFailures(householdId: number, now = Date.now()): number[] {
  const kept = (failures.get(householdId) ?? []).filter(at => at > now - DAY_MS);
  failures.set(householdId, kept);
  return kept;
}

function noteFailure(householdId: number, err: unknown): void {
  if (err instanceof RoborockError && (err.problem === "wrong_code" || err.problem === "bad_email")) {
    failures.set(householdId, [...recentFailures(householdId), Date.now()]);
  }
}

function prunePending(now = Date.now()): void {
  for (const [id, entry] of pending) if (entry.expiresAt <= now) pending.delete(id);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
}

/** Seeing and using the vacuums: parents (household admins and adults linked to a parent). Never cleaners or kids' accounts. */
function requireParent(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !(scope.isAdmin || isApprovedLinkedAdultScope(scope))) {
    res.status(403).json({ error: "Only a parent can see or use the vacuum." });
    return null;
  }
  return scope;
}

/** Connecting and disconnecting are for a household administrator. */
function requireAdmin(res: Response): PropertyAuthorizationScope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household administrator can connect or disconnect Roborock." });
    return null;
  }
  return scope;
}

/** A short, safe description of a failure for the log: never the error object. */
function reason(err: unknown): string {
  return err instanceof RoborockError ? err.problem : err instanceof Error ? err.name : "unknown";
}

/** The sign-in log's outcome: "held" when HomeHub's own hold answered and nothing reached Roborock. */
function outcomeOf(err: unknown): string {
  return err instanceof RoborockError && err.held ? "held" : reason(err);
}

/** A code hold's length in minutes, for the log. */
function holdMinutesOf(err: unknown): number | null {
  return err instanceof RoborockError && err.hold ? Math.round(err.hold.ms / 60_000) : null;
}

/** "in about 2 hours": until the hold ends, for an answer with no clock (Settings shows its own time). */
function waitWords(hold: RoborockCodeHold | null, now = Date.now()): string {
  if (!hold) return "later";
  const minutes = Math.max(1, Math.ceil((hold.until - now) / 60_000));
  if (minutes < 60) return `in about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return `in about ${hours} hour${hours === 1 ? "" : "s"}`;
}

export function roborockProblemMessage(problem: RoborockProblem | "too_many_today" | "expired", hold: RoborockCodeHold | null = null): string {
  switch (problem) {
    case "bad_email": return "Roborock doesn't know that email. Use the email you sign in to the Roborock app with.";
    case "wrong_code": return "That code didn't work. Check the newest email from Roborock, or ask for a new code.";
    case "too_many_codes": return `Roborock is refusing new codes right now. Try once more ${waitWords(hold)}.`;
    case "too_many_codes_today": return `Roborock won't send any more codes today. Try once more ${waitWords(hold)}.`;
    case "too_many_requests": return `Roborock asked HomeHub to slow down. Try once more ${waitWords(hold)}.`;
    case "agreement": return "Open the Roborock app and accept its user agreement first, then try again. (A Mi Home account can't be used here.)";
    case "robot_check": return "Roborock wants a robot check that HomeHub can't do. Try again later; HomeHub won't try to get around it.";
    case "login_changed": return "Roborock's sign-in answered in a way HomeHub doesn't understand. It may have changed; try again later.";
    case "refused": return "Roborock didn't accept the sign-in. Connect again.";
    case "rate_limited": return "Too many tries for now. Wait a few minutes, then try again.";
    case "too_many_today": return "Too many wrong tries today. To keep Roborock from blocking the account, try again tomorrow.";
    case "expired": return "That sign-in took too long. Ask for a new code.";
    default: return "Roborock isn't answering right now. Try again in a little while.";
  }
}

/** What an admin's browser is told about a hold: why, and when it ends (ISO, rounded up to the minute). */
function codeHoldAnswer(hold: RoborockCodeHold): { problem: RoborockCodeHold["problem"]; until: string } {
  return { problem: hold.problem, until: new Date(Math.ceil(hold.until / 60_000) * 60_000).toISOString() };
}

function sendProblem(res: Response, err: unknown): void {
  const problem: RoborockProblem = err instanceof RoborockError ? err.problem : "unavailable";
  const hold = err instanceof RoborockError ? err.hold : null;
  const status = problem === "wrong_code" || problem === "bad_email" ? 401
    : problem === "agreement" || problem === "robot_check" ? 422
      : problem === "rate_limited" || problem === "too_many_codes" || problem === "too_many_codes_today" || problem === "too_many_requests" ? 429
        : 502;
  res.status(status).json({ problem, error: roborockProblemMessage(problem, hold), ...(hold ? { codeHold: codeHoldAnswer(hold) } : {}) });
}

router.get("/roborock/connection", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  try {
    const ready = await reads.ready();
    const connection = ready ? await reads.connection(scope.householdId) : null;
    const hold = roborockCodeHold();
    res.json({
      ready,
      canManage: scope.isAdmin,
      connected: connection !== null,
      needsReconnect: connection?.needsReconnect ?? false,
      vacuums: connection?.vacuums ?? [],
      // While HomeHub holds off signing in to Roborock (server-wide), and until when: for admins, who connect.
      codeHold: hold && scope.isAdmin ? codeHoldAnswer(hold) : null,
    });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to load Roborock connection");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Step 1: the email. Roborock emails a code; answers { id } for step 2.
router.post("/roborock/connection/code", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  if (!email || email.length > 254 || !email.includes("@")) {
    res.status(400).json({ error: "Enter the email you use for the Roborock app." });
    return;
  }
  try {
    if (!(await reads.ready())) {
      res.status(503).json({ problem: "not_ready", error: "Roborock isn't switched on in HomeHub yet." });
      return;
    }
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to check Roborock table");
    res.status(500).json({ error: "Internal server error" });
    return;
  }
  // After Roborock refused codes nothing is sent until the hold ends, and this household's tries aren't spent.
  const held = roborockCodeHold();
  if (held) {
    const err = new RoborockError(held.problem, null, held, true);
    req.log.info({ outcome: "held", holdMinutes: holdMinutesOf(err) }, "Roborock sign-in");
    sendProblem(res, err);
    return;
  }
  if (recentFailures(scope.householdId).length >= HOUSEHOLD_DAILY_FAILURES) {
    res.status(429).json({ problem: "too_many_today", error: roborockProblemMessage("too_many_today") });
    return;
  }
  if (!allowAttempt(scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: roborockProblemMessage("rate_limited") });
    return;
  }
  const started = Date.now();
  try {
    const signIn = await requestRoborockCode(email);
    prunePending();
    const id = randomBytes(18).toString("base64url");
    pending.set(id, { householdId: scope.householdId, clerkId: scope.clerkId, email, signIn, expiresAt: Date.now() + PENDING_TTL_MS, tries: 0 });
    req.log.info({ outcome: "code_sent", ms: Date.now() - started }, "Roborock sign-in");
    res.json({ id });
  } catch (err) {
    noteFailure(scope.householdId, err);
    req.log.warn({ outcome: outcomeOf(err), roborockCode: err instanceof RoborockError ? err.code : null, holdMinutes: holdMinutesOf(err), ms: Date.now() - started }, "Roborock sign-in");
    sendProblem(res, err);
  }
});

// Step 2: the emailed code. Signs in, reads the home and saves the login.
router.post("/roborock/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  const code = typeof req.body?.code === "string" ? req.body.code.replace(/\s+/g, "") : "";
  prunePending();
  const entry = id ? pending.get(id) : undefined;
  if (!entry || entry.householdId !== scope.householdId || entry.clerkId !== scope.clerkId) {
    res.status(410).json({ problem: "expired", error: roborockProblemMessage("expired") });
    return;
  }
  if (!/^\d{4,8}$/.test(code)) {
    res.status(400).json({ error: "Enter the code from Roborock's email." });
    return;
  }
  // While codes are held not even a code already emailed is sent: start over once the hold ends.
  const held = roborockCodeHold();
  if (held) {
    pending.delete(id);
    const err = new RoborockError(held.problem, null, held, true);
    req.log.info({ outcome: "held", holdMinutes: holdMinutesOf(err) }, "Roborock sign-in");
    sendProblem(res, err);
    return;
  }
  if (recentFailures(scope.householdId).length >= HOUSEHOLD_DAILY_FAILURES) {
    pending.delete(id);
    res.status(429).json({ problem: "too_many_today", error: roborockProblemMessage("too_many_today") });
    return;
  }
  if (!allowAttempt(scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: roborockProblemMessage("rate_limited") });
    return;
  }
  entry.tries += 1;
  if (entry.tries >= PENDING_TRIES) pending.delete(id);
  const started = Date.now();
  try {
    const login = await signInWithRoborockCode(entry.signIn, entry.email, code, scope.householdId);
    pending.delete(id);
    await saveRoborockConnection(scope.householdId, login, scope.clerkId);
    forgetVacuums(scope.householdId);
    failures.delete(scope.householdId);
    req.log.info({ outcome: "connected", vacuums: login.vacuums.length, supported: login.vacuums.filter(v => v.pv === "1.0").length, rooms: login.rooms.length, ms: Date.now() - started }, "Roborock sign-in");
    res.json({ connected: true, vacuums: login.vacuums.map(vacuum => ({ name: vacuum.name, model: vacuum.model, supported: vacuum.pv === "1.0" })) });
  } catch (err) {
    noteFailure(scope.householdId, err);
    // A robot check or a changed sign-in ends this attempt: never tried again on its own.
    if (err instanceof RoborockError && err.problem !== "wrong_code") pending.delete(id);
    req.log.warn({ outcome: outcomeOf(err), roborockCode: err instanceof RoborockError ? err.code : null, holdMinutes: holdMinutesOf(err), ms: Date.now() - started }, "Roborock sign-in");
    sendProblem(res, err);
  }
});

// Deletes HomeHub's copy of the login. Roborock has no call to sign it out; the card says how to in the Roborock app.
router.delete("/roborock/connection", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  try {
    await deleteRoborockConnection(scope.householdId);
    forgetVacuums(scope.householdId);
    res.json({ connected: false });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to disconnect Roborock");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Home's card: polled every 30 s while Home is open; reads the vacuums at most every 30 s.
router.get("/roborock/vacuums", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  try {
    res.set("Cache-Control", "no-store");
    res.json(await readVacuums(scope.householdId));
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to read vacuums");
    res.status(500).json({ error: "Internal server error" });
  }
});

const ACTIONS: VacuumAction[] = ["start", "pause", "home", "rooms"];

function commandMessage(problem: VacuumCommandProblem): string {
  switch (problem) {
    case "not_connected": return "Roborock isn't connected.";
    case "reconnect": return "Roborock needs to be connected again in Settings.";
    case "no_vacuum": return "That vacuum isn't there any more.";
    case "which_vacuum": return "Pick a vacuum.";
    case "unknown_room": return "The vacuum doesn't know that room.";
    case "not_supported": return "HomeHub can't control this model yet.";
    case "no_answer": return "The vacuum didn't answer. It may be off or out of Wi-Fi.";
    case "vacuum_refused": return "The vacuum can't do that right now.";
    case "rate_limited": return "Too many tries for now. Wait a minute.";
    default: return "Roborock isn't answering right now. Try again in a little while.";
  }
}

router.post("/roborock/vacuums/:key/command", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  const key = typeof req.params.key === "string" && /^[A-Za-z0-9_-]{10,40}$/.test(req.params.key) ? req.params.key : null;
  const action = ACTIONS.find(item => item === req.body?.action);
  const rooms = Array.isArray(req.body?.rooms) ? req.body.rooms.filter((room: unknown): room is string => typeof room === "string" && room.length <= 60).slice(0, 8) : [];
  if (!key || !action || (action === "rooms" && rooms.length === 0)) {
    res.status(400).json({ error: "Pick what the vacuum should do." });
    return;
  }
  if (!takeAppVacuumCommand(scope.householdId)) {
    res.status(429).json({ problem: "rate_limited", error: commandMessage("rate_limited") });
    return;
  }
  const started = Date.now();
  try {
    const actor = await actorForAccount(scope.householdId, scope.clerkId);
    const result = await runVacuumCommand(scope.householdId, { key }, action, rooms, actor);
    req.log.info({ action, outcome: result.ok ? "ok" : result.problem, rooms: rooms.length, ms: Date.now() - started }, "Roborock command");
    if (result.ok) {
      res.json({ ok: true });
      return;
    }
    const status = result.problem === "no_vacuum" ? 404 : result.problem === "unknown_room" || result.problem === "which_vacuum" ? 400 : result.problem === "rate_limited" ? 429 : result.problem === "not_connected" ? 409 : 502;
    res.status(status).json({ problem: result.problem, error: commandMessage(result.problem) });
  } catch (err) {
    req.log.error({ action, reason: reason(err) }, "Roborock command failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

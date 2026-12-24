import { Router, type Response } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import type { PropertyAuthorizationScope } from "../lib/propertyAuthorization";
import { RingError, fetchRingStill, forgetRingSession, rememberRingSession, ringProblemMessage, ringSignIn } from "../lib/ringClient";
import {
  DEFAULT_DAILY_VIEWS, MAX_DAILY_VIEWS, MIN_DAILY_VIEWS, clampDailyViews, cleanSpokenName, clearMotionPopups, deleteRingCameras, findRingCamera,
  forgetRingCameraList, getDailyViews, isMissingRingCameras, listRingCameras, motionPopupState, publicCamera, setDailyViews, setMotionPopup,
  updateRingCamera, type RingCameraTarget,
} from "../lib/ringCameras";
import { RING_VIEW_MS, RingViewError, checkViewOffer, ringViewProblemMessage, startRingView, stopAllRingViews, stopRingView } from "../lib/ringLiveView";
import { APP_DAILY_VIEWS, allowView, viewLimitMessage } from "../lib/ringViewLimits";
import { deleteRingConnection, getRingConnectionInfo, ringHardwareIdFor, ringTokenStore, saveRingConnection } from "../lib/ringConnection";
import { forgetRingCache, getRingSnapshot } from "../lib/ringStatus";
import { clearRingBatteries } from "../lib/ringBatteryWatch";
import { forgetDoorEvents } from "../lib/ringDoorEvents";
import { restartRingPush, ringPushCamerasChanged, ringPushLive, stopRingPush } from "../lib/ringPushListener";
import { forgetDoorCameras } from "../lib/kioskDoorCameras";

// The household's Ring doorbells and cameras in the signed-in app: connect
// with the Ring email, password and two-step code, then read the device list
// and recent dings and motion. Mounted after requireApprovedHousehold, and
// every route is parents only: camera activity says who is home and when.
// Connecting and disconnecting need a household administrator.
//
// LOOK, DON'T TOUCH, on purpose. A parent can watch a camera live (video
// only, nothing recorded or saved; lib/ringLiveView.ts) and choose which
// cameras the wall screen may show. No recordings, settings, sirens, lights
// or talking through a camera. The wall screen's own, much narrower routes
// are in routes/kioskRing.ts. The password and code are used once, here,
// and are never stored, logged or echoed back. Adding anything more needs
// the owner's explicit approval and kiosk-security-reviewer first.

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
  return err instanceof RingError || err instanceof RingViewError ? err.problem : err instanceof Error ? err.name : "unknown";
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
    forgetRingCameraList(scope.householdId);
    // Ring's push starts over for this login (another account's events are forgotten).
    forgetDoorEvents(scope.householdId);
    forgetDoorCameras(scope.householdId);
    restartRingPush(scope.householdId);
    // A different Ring account may have been connected: bring the cameras in line now, so none of the old ones stays allowed on the wall screen.
    stopAllRingViews(scope.householdId);
    await listRingCameras(scope.householdId, ringTokenStore).catch(() => undefined);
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
    stopAllRingViews(scope.householdId);
    // Push stops now and its credentials are dropped; nothing more is registered or told for this household.
    stopRingPush(scope.householdId);
    forgetDoorEvents(scope.householdId);
    await deleteRingConnection(scope.householdId);
    await deleteRingCameras(scope.householdId);
    forgetDoorCameras(scope.householdId);
    // A minute's look that read the list before the delete may have started a listener again: look once more now
    // (it runs right after any look already under way), so none outlives the disconnect.
    ringPushCamerasChanged(scope.householdId);
    // No camera is low once Ring is gone: Home's "Needs a look" rows go too.
    await clearRingBatteries(scope.householdId);
    forgetRingSession(scope.householdId);
    forgetRingCache(scope.householdId);
    forgetRingCameraList(scope.householdId);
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
    // `live`: Ring's push is bringing new events, so the page may ask more often (it costs no Ring read).
    res.set("Cache-Control", "no-store").json({ connected, events, eventsPartial, problem, problemMessage, readAt, live: connected && ringPushLive(scope.householdId) });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to read Ring events");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── cameras and live view ────────────────────────────────────────────────────

// The household's cameras, for watching one and for choosing which the wall
// screen may show. Each has a random key; Ring's own ids never leave the server.
router.get("/ring/cameras", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  res.set("Cache-Control", "no-store");
  const limits = { defaultDailyViews: DEFAULT_DAILY_VIEWS, minDailyViews: MIN_DAILY_VIEWS, maxDailyViews: MAX_DAILY_VIEWS, viewSeconds: RING_VIEW_MS / 1000 };
  try {
    if (!(await getRingConnectionInfo(scope.householdId))) {
      res.json({ ready: true, motionReady: false, canManage: scope.isAdmin, cameras: [], stale: false, dailyViews: DEFAULT_DAILY_VIEWS, ...limits });
      return;
    }
    const { cameras, stale } = await listRingCameras(scope.householdId, ringTokenStore);
    const motion = await motionPopupState(scope.householdId);
    res.json({
      ready: true, motionReady: motion.ready, canManage: scope.isAdmin, cameras: cameras.map(camera => withMotion(camera, motion.keys)), stale,
      dailyViews: await getDailyViews(scope.householdId), ...limits,
    });
  } catch (err) {
    // Before migration 0089: no live view yet.
    if (isMissingRingCameras(err)) {
      res.json({ ready: false, motionReady: false, canManage: scope.isAdmin, cameras: [], stale: false, dailyViews: DEFAULT_DAILY_VIEWS, ...limits });
      return;
    }
    req.log.error({ reason: reason(err) }, "Failed to list Ring cameras");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** A camera as the app sees it, plus whether its motion pops up on the wall screen. */
function withMotion(camera: RingCameraTarget, motionKeys: Set<string>) {
  return { ...publicCamera(camera), motionPopups: camera.onWallScreen && motionKeys.has(camera.key) };
}

// Allow a camera on the wall screen (or not), what the family calls it, and
// whether its motion pops up there (only for a camera allowed on it).
router.put("/ring/cameras/:key", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const change: { onWallScreen?: boolean; spokenName?: string | null } = {};
  const motionPopups = typeof req.body?.motionPopups === "boolean" ? req.body.motionPopups as boolean : undefined;
  if (typeof req.body?.onWallScreen === "boolean") change.onWallScreen = req.body.onWallScreen;
  if (req.body?.spokenName !== undefined) {
    const spokenName = cleanSpokenName(req.body.spokenName);
    if (spokenName === undefined) {
      res.status(400).json({ error: "Use a short, plain name: letters and numbers, up to 30 characters." });
      return;
    }
    change.spokenName = spokenName;
  }
  if (Object.keys(change).length === 0 && motionPopups === undefined) {
    res.status(400).json({ error: "Nothing to change." });
    return;
  }
  const key = String(req.params.key);
  try {
    if (motionPopups === true && change.onWallScreen !== true) {
      const found = await findRingCamera(scope.householdId, key, false);
      if (found && (!found.onWallScreen || change.onWallScreen === false)) {
        res.status(400).json({ error: "Allow this camera on the wall screen first." });
        return;
      }
    }
    if (motionPopups !== undefined && !(await motionPopupState(scope.householdId)).ready) {
      res.status(503).json({ notReady: true, error: "Motion pop-ups aren't switched on yet. Ask the person who runs HomeHub to finish the update." });
      return;
    }
    // Taken off the wall screen: its motion switch goes first, then again after (a motion switch saved in
    // between can only land on a camera still allowed: setMotionPopup checks), so turning it back on starts quiet.
    if (change.onWallScreen === false) await clearMotionPopups(scope.householdId, [key]);
    const camera = Object.keys(change).length > 0
      ? await updateRingCamera(scope.householdId, key, change)
      : await findRingCamera(scope.householdId, key, false);
    if (!camera) {
      res.status(404).json({ error: "That camera isn't on this Ring account anymore." });
      return;
    }
    if (change.onWallScreen === false) {
      // Whatever it is showing ends now, and its motion no longer pops up there.
      stopRingView(scope.householdId, "wall");
      await clearMotionPopups(scope.householdId, [camera.key]);
    } else if (motionPopups !== undefined) {
      await setMotionPopup(scope.householdId, camera.key, motionPopups);
    }
    res.json({ camera: withMotion(camera, (await motionPopupState(scope.householdId)).keys) });
  } catch (err) {
    if (motionPopups !== undefined && isMissingRingCameras(err)) {
      res.status(503).json({ notReady: true, error: "Motion pop-ups aren't switched on yet. Ask the person who runs HomeHub to finish the update." });
      return;
    }
    req.log.error({ reason: reason(err) }, "Failed to change a Ring camera");
    res.status(500).json({ error: "Couldn't save that. Please try again." });
  } finally {
    // Whatever was saved (even if a later step failed), the wall screen's door pop-ups read it at once, and
    // Ring's push starts (a first camera allowed) or stops (the last one switched off) without waiting a minute.
    forgetDoorCameras(scope.householdId);
    if (change.onWallScreen !== undefined) ringPushCamerasChanged(scope.householdId);
  }
});

// How many live views a day the wall screen may open.
router.put("/ring/wall-settings", async (req, res) => {
  const scope = requireAdmin(res);
  if (!scope) return;
  const dailyViews = clampDailyViews(req.body?.dailyViews);
  if (dailyViews === null) {
    res.status(400).json({ error: `Pick a number from ${MIN_DAILY_VIEWS} to ${MAX_DAILY_VIEWS}.` });
    return;
  }
  try {
    await setDailyViews(scope.householdId, dailyViews);
    res.json({ dailyViews });
  } catch (err) {
    req.log.error({ reason: reason(err) }, "Failed to save the wall screen's camera limit");
    res.status(500).json({ error: "Couldn't save that. Please try again." });
  }
});

function sendViewProblem(res: Response, err: unknown): void {
  const problem = err instanceof RingViewError ? err.problem : err instanceof RingError ? err.problem : "unavailable";
  res.status(problem === "bad_offer" ? 400 : problem === "rate_limited" ? 429 : 502).json({ problem, error: ringViewProblemMessage(problem) });
}

// A parent watches a camera in the app: the browser's video-only offer goes
// in, Ring's answer comes out, and the video runs straight from Ring to the
// browser. Any of the household's cameras, whatever the wall screen's switches say.
router.post("/ring/view", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  res.set("Cache-Control", "no-store");
  try {
    const camera = await findRingCamera(scope.householdId, req.body?.camera, false);
    if (!camera) {
      res.status(404).json({ error: "That camera isn't on this Ring account anymore." });
      return;
    }
    const offer = checkViewOffer(req.body?.offer);
    const limit = allowView("app", scope.householdId, APP_DAILY_VIEWS);
    if (limit !== "ok") {
      res.status(429).json({ problem: "limit", error: viewLimitMessage(limit, "app") });
      return;
    }
    // The browser went away before the answer: don't leave a camera awake for nobody.
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableFinished) gone.abort(); });
    const view = await startRingView({ householdId: scope.householdId, source: "app", cameraId: camera.ringDeviceId, offer, store: ringTokenStore, signal: gone.signal });
    res.json({ viewId: view.viewId, answer: view.answer, candidates: view.candidates, seconds: Math.round((view.endsAt - Date.now()) / 1000) });
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Ring live view didn't start");
    sendViewProblem(res, err);
  }
});

router.delete("/ring/view/:id", (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  stopRingView(scope.householdId, "app", String(req.params.id));
  res.status(204).send();
});

// The camera's latest still picture, for when live video can't connect. Passed through, never stored.
router.post("/ring/still", async (req, res) => {
  const scope = requireParent(res);
  if (!scope) return;
  res.set("Cache-Control", "no-store");
  try {
    const camera = await findRingCamera(scope.householdId, req.body?.camera, false);
    if (!camera) {
      res.status(404).json({ error: "That camera isn't on this Ring account anymore." });
      return;
    }
    const limit = allowView("app", scope.householdId, APP_DAILY_VIEWS, "still");
    if (limit !== "ok") {
      res.status(429).json({ problem: "limit", error: viewLimitMessage(limit, "app") });
      return;
    }
    const picture = await fetchRingStill(scope.householdId, ringTokenStore, camera.ringDeviceId);
    res.set("Content-Type", "image/jpeg").set("X-Content-Type-Options", "nosniff").send(picture);
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Ring still picture failed");
    sendViewProblem(res, err);
  }
});

export default router;

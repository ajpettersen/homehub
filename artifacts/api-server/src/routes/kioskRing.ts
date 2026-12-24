import { Router, type Response } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { WALL_SCREEN, recordActivity } from "../lib/householdActivity";
import { RingError, fetchRingStill } from "../lib/ringClient";
import { cameraLabel, findRingCamera, getDailyViews, isMissingRingCameras, kioskCameraList, motionPopupState, wallScreenCameras, type RingCameraTarget } from "../lib/ringCameras";
import { ringTokenStore } from "../lib/ringConnection";
import { RingViewError, checkViewOffer, ringViewProblemMessage, startRingView, stopRingView } from "../lib/ringLiveView";
import { noteCameraShown } from "../lib/voiceCameraMemory";
import { allowView, viewLimitMessage } from "../lib/ringViewLimits";
import { DOOR_POLL_MS, answerDoor, type DoorAllowed } from "../lib/kioskDoorWait";

// The wall screen looking at a Ring camera. The screen has no sign-in and
// kids use it, so this is as narrow as it can be:
//
//  - Only a camera a household admin switched on for the wall screen
//    (Settings → Ring), named by its random key. The screen learns keys from
//    the voice answer to "show me the sport court" or from the list below
//    (its Cameras tile); both are made from the same allowed list, and
//    carry a key and a name, nothing more. Cameras that aren't switched on
//    are never mentioned, not even as a count.
//  - Video only, one way. The offer must be receive-only video (no sound, no
//    talking back), the view ends by itself (RING_VIEW_MS), one at a time,
//    and nothing is recorded or saved.
//  - The screen gets Ring's answer for that one view and nothing else: never
//    Ring's token, its signalling ticket (good for any camera) or its ids.
//  - Limited per minute and per day, and every look is written to the
//    parents' Activity feed.
//
// Nothing here changes anything at Ring. Anything more (sound, recordings,
// lights, sirens, anything about cameras that aren't allowed here) needs the owner's yes and kiosk-security-reviewer.

const router = Router();

/** What the screen may say about why a view closed: the X, the 75 s, video that dropped, another camera picked, the 30 s idle close, the page going away. */
const VIEW_CLOSE_REASONS = ["x", "ended", "failed", "other", "idle", "gone"] as const;

const NOT_ALLOWED = "That camera isn't set up for this screen. A parent can allow it in the HomeHub app.";

function reason(err: unknown): string {
  return err instanceof RingError || err instanceof RingViewError ? err.problem : err instanceof Error ? err.name : "unknown";
}

function sendViewProblem(res: Response, err: unknown): void {
  const problem = err instanceof RingViewError ? err.problem : err instanceof RingError ? err.problem : "unavailable";
  res.status(problem === "bad_offer" ? 400 : problem === "rate_limited" ? 429 : 502).json({ problem, error: ringViewProblemMessage(problem) });
}

/** The camera, only if the wall screen is allowed to show it. */
async function allowedCamera(householdId: number, key: unknown): Promise<RingCameraTarget | null> {
  try {
    return await findRingCamera(householdId, key, true);
  } catch (err) {
    // Before migration 0089 no camera is allowed anywhere.
    if (isMissingRingCameras(err)) return null;
    throw err;
  }
}

function noteLook(householdId: number, camera: RingCameraTarget): void {
  void recordActivity({ householdId, kind: "camera.viewed", actor: WALL_SCREEN, target: cameraLabel(camera), groupKey: `camera:${camera.key}` });
}

// The Cameras tile: which cameras this screen may show. Read from HomeHub's
// own table only; it never asks Ring anything, so a screen polling it costs
// nothing there. Empty when Ring isn't connected or nothing is switched on.
router.get("/kiosk/ring/cameras", requireKioskPairing, async (req, res) => {
  // Briefly cacheable by this browser only; a camera switched off is gone within half a minute (and can't be opened meanwhile).
  res.set("Cache-Control", "private, max-age=30");
  try {
    res.json({ cameras: kioskCameraList(await wallScreenCameras(getKioskScope(res).householdId)) });
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Couldn't list the wall screen's cameras");
    res.set("Cache-Control", "no-store").json({ cameras: [] });
  }
});

// ── someone at the door, and motion ──────────────────────────────────────────

/** The allowed cameras and motion switches are read again at most this often per household. */
const ALLOWED_TTL_MS = 10_000;
const allowedForDoor = new Map<number, { at: number; allowed: DoorAllowed }>();

/** Cameras allowed on the wall screen and which pop up on motion: HomeHub's own tables, never Ring. */
async function allowedCameras(householdId: number, now: number): Promise<DoorAllowed> {
  const cached = allowedForDoor.get(householdId);
  if (cached && now - cached.at < ALLOWED_TTL_MS) return cached.allowed;
  const [cameras, motion] = await Promise.all([wallScreenCameras(householdId), motionPopupState(householdId)]);
  const allowed = { cameras, motionKeys: motion.keys };
  allowedForDoor.delete(householdId);
  allowedForDoor.set(householdId, { at: now, allowed });
  if (allowedForDoor.size > 500) allowedForDoor.delete(allowedForDoor.keys().next().value!);
  return allowed;
}

/**
 * GET /api/kiosk/ring/doorbell?v=<tag> — what the door pop-ups show
 * (lib/kioskDoorbell.ts): a ring at a doorbell allowed on the wall screen,
 * and motion at an allowed camera whose motion pop-ups a parent turned on.
 * Never calls Ring: it reads the memory Ring's push and the parents'
 * doorbell watch fill. With `v` (the tag of what the screen shows) it waits
 * up to 25 s for that to change (lib/kioskDoorWait.ts), so a ring or motion
 * reaches the screen the moment it's noted. Without `v` (pages from before)
 * it answers at once, as before.
 */
router.get("/kiosk/ring/doorbell", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const householdId = getKioskScope(res).householdId;
  const seen = typeof req.query.v === "string" && /^[\w-]{1,16}$/.test(req.query.v) ? req.query.v : null;
  // The screen went away while waiting: stop waiting for it.
  const gone = new AbortController();
  const onClose = () => gone.abort();
  res.on("close", onClose);
  try {
    const answer = await answerDoor(householdId, seen, allowedCameras, gone.signal);
    if (answer) res.json(answer);
  } catch (err) {
    // The table couldn't be read: no pop-up (only allowed cameras may show one).
    req.log.warn({ reason: reason(err) }, "Couldn't check the door for the wall screen");
    if (!res.headersSent) res.json({ doorbell: null, events: [], v: "none", waitMs: DOOR_POLL_MS });
  } finally {
    res.off("close", onClose);
  }
});

router.post("/kiosk/ring/view", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  try {
    const camera = await allowedCamera(scope.householdId, req.body?.camera);
    if (!camera) {
      res.status(404).json({ problem: "not_allowed", error: NOT_ALLOWED });
      return;
    }
    const offer = checkViewOffer(req.body?.offer);
    const limit = allowView("wall", scope.householdId, await getDailyViews(scope.householdId));
    if (limit !== "ok") {
      res.status(429).json({ problem: "limit", error: viewLimitMessage(limit, "wall") });
      return;
    }
    // The browser went away before the answer: don't leave a camera awake for nobody.
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableFinished) gone.abort(); });
    const view = await startRingView({ householdId: scope.householdId, source: "wall", cameraId: camera.ringDeviceId, offer, store: ringTokenStore, signal: gone.signal });
    noteLook(scope.householdId, camera);
    // For "show it again" by voice.
    noteCameraShown(scope.householdId, camera.key);
    res.json({ viewId: view.viewId, answer: view.answer, candidates: view.candidates, seconds: Math.round((view.endsAt - Date.now()) / 1000) });
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Wall screen camera view didn't start");
    sendViewProblem(res, err);
  }
});

router.delete("/kiosk/ring/view/:id", requireKioskPairing, (req, res) => {
  // Why the screen closed it, as one of a few fixed words (never free text), to tell a tap from a dropped connection.
  const why = VIEW_CLOSE_REASONS.find(word => word === req.query.why) ?? "unknown";
  req.log.info({ why }, "Wall screen camera view closed");
  stopRingView(getKioskScope(res).householdId, "wall", String(req.params.id));
  res.status(204).send();
});

// The latest still picture of an allowed camera, for when live video can't connect.
router.post("/kiosk/ring/still", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  try {
    const camera = await allowedCamera(scope.householdId, req.body?.camera);
    if (!camera) {
      res.status(404).json({ problem: "not_allowed", error: NOT_ALLOWED });
      return;
    }
    const limit = allowView("wall", scope.householdId, await getDailyViews(scope.householdId), "still");
    if (limit !== "ok") {
      res.status(429).json({ problem: "limit", error: viewLimitMessage(limit, "wall") });
      return;
    }
    const picture = await fetchRingStill(scope.householdId, ringTokenStore, camera.ringDeviceId);
    noteLook(scope.householdId, camera);
    res.set("Content-Type", "image/jpeg").set("X-Content-Type-Options", "nosniff").send(picture);
  } catch (err) {
    req.log.warn({ reason: reason(err) }, "Wall screen camera picture failed");
    sendViewProblem(res, err);
  }
});

export default router;

import { Router, type Response } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { WALL_SCREEN, recordActivity } from "../lib/householdActivity";
import { RingError, fetchRingStill } from "../lib/ringClient";
import { cameraLabel, findRingCamera, getDailyViews, isMissingRingCameras, kioskCameraList, wallScreenCameras, type RingCameraTarget } from "../lib/ringCameras";
import { ringTokenStore } from "../lib/ringConnection";
import { RingViewError, checkViewOffer, ringViewProblemMessage, startRingView, stopRingView } from "../lib/ringLiveView";
import { noteCameraShown } from "../lib/voiceCameraMemory";
import { allowView, viewLimitMessage } from "../lib/ringViewLimits";
import { doorbellForScreen } from "../lib/kioskDoorbell";
import { peekRecentRings } from "../lib/parentAlertsRing";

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

/**
 * GET /api/kiosk/ring/doorbell — a doorbell ring from the last 2 minutes, for
 * the "Someone's at the door" pop-up (lib/kioskDoorbell.ts), or null. Never
 * calls Ring: it reads what the parents' doorbell watch already noticed. The
 * camera key and name come only for a doorbell allowed on the wall screen.
 */
router.get("/kiosk/ring/doorbell", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const rings = peekRecentRings(scope.householdId);
  if (!rings.length) {
    res.json({ doorbell: null });
    return;
  }
  try {
    res.json({ doorbell: doorbellForScreen(rings, await wallScreenCameras(scope.householdId)) });
  } catch (err) {
    // The table couldn't be read: still say someone rang, without opening anything.
    req.log.warn({ reason: reason(err) }, "Couldn't check the doorbell for the wall screen");
    res.json({ doorbell: doorbellForScreen(rings, []) });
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

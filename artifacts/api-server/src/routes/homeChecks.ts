// Home check (lib/homeChecks.ts): photos of set spots around a home, a few
// quick questions, then findings from a vision model. The first time, a
// filmed walk-through can make the home's own list of spots
// (lib/homeCheckPlans.ts, /home-check-plans/*). Signed-in app only and
// parents only: an approved adult linked to a parent record (or the owner's
// API key). Never under /api/kiosk, never voice, never a cleaner: these are
// photos of the inside of the house. Nothing here logs a photo or any text
// the model or the parent wrote.
import { Router, type Request, type Response } from "express";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { localToday } from "../lib/maintenanceDates";
import { dueHomeChecks, saveHomeReminder } from "../lib/homeCheckReminders";
import { householdZones } from "../lib/parentAlerts";
import { validTimezone } from "../lib/parentAlertRules";
import {
  HomeCheckError, HomeChecksNeedMigration,
  addHomeCheckPhoto, beginQuestions, beginReview, deleteHomeCheck, homeCheckOverview, homeCheckPhotoBytes,
  loadHomeCheck, markHomeCheckFinding, removeHomeCheckPhoto, startHomeCheck,
} from "../lib/homeChecks";
import {
  addBackSpot, addPlanFrame, beginFilming, beginPlan, cancelFilming, loadHomeCheckPlan, planFrameBytes, skipHomeCheckPlan,
} from "../lib/homeCheckPlans";

const router = Router();

const NOT_READY = "Home check isn't switched on yet. Try again after the next update.";

function fail(res: Response, req: Request, err: unknown, what: string) {
  if (err instanceof HomeCheckError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof HomeChecksNeedMigration) {
    res.status(503).json({ error: NOT_READY, notReady: true });
    return;
  }
  // Name and code only: a database error's message can hold what it tried to save.
  req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, `Failed to ${what}`);
  res.status(500).json({ error: "Something went wrong. Try again." });
}

const idParam = (value: unknown): number | null => {
  const id = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** The check's id from the address, or a 404 already sent. */
function checkId(req: Request, res: Response): number | null {
  const id = idParam(req.params.id);
  if (id === null) res.status(404).json({ error: "That home check is gone." });
  return id;
}

/** The asker's own clock when the page sent a real time zone, else the household's. */
async function clock(householdId: number, timezone: unknown): Promise<string> {
  if (typeof timezone === "string" && timezone.length <= 64 && validTimezone(timezone)) return timezone;
  return (await householdZones([householdId])).get(householdId) ?? "UTC";
}

/**
 * GET /api/home-check-reminders/due?timezone= — homes whose check came due in
 * the last two weeks, for Home's "Needs a look". Names and due days only.
 */
router.get("/home-check-reminders/due", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const zone = await clock(scope.householdId, req.query.timezone);
    const due = await dueHomeChecks([scope.householdId], () => zone, new Date(), scope.propertyIds);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ due: due.map(({ propertyId, name, dueDay }) => ({ propertyId, name, dueDay })) });
  } catch (err) {
    fail(res, req, err, "list due home checks");
  }
});

/** PUT /api/home-check-reminders/:propertyId {every, timezone} — every 1, 3, 6 or 12 months, or null for never. */
router.put("/home-check-reminders/:propertyId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const propertyId = idParam(req.params.propertyId);
    if (propertyId === null) {
      res.status(404).json({ error: "That home isn't one of yours." });
      return;
    }
    res.json(await saveHomeReminder(scope, propertyId, req.body?.every ?? null, await clock(scope.householdId, req.body?.timezone)));
  } catch (err) {
    fail(res, req, err, "save a home check reminder");
  }
});

/** GET /api/home-checks?propertyId=&timezone= — a home's visits and its reminder, for the card on Maintenance. */
router.get("/home-checks", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const propertyId = idParam(req.query.propertyId);
    if (propertyId === null) {
      res.status(400).json({ error: "Which home?" });
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await homeCheckOverview(scope, propertyId, await clock(scope.householdId, req.query.timezone)));
  } catch (err) {
    fail(res, req, err, "list home checks");
  }
});

/** POST /api/home-checks {propertyId} — start a visit, or get the one under way. */
router.post("/home-checks", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const propertyId = idParam(String(req.body?.propertyId ?? ""));
    if (propertyId === null) {
      res.status(400).json({ error: "Which home?" });
      return;
    }
    res.status(201).json(await startHomeCheck(scope, propertyId));
  } catch (err) {
    fail(res, req, err, "start a home check");
  }
});

/** GET /api/home-checks/:id — the visit as the page shows it (no pictures). */
router.get("/home-checks/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    if (id === null) return;
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await loadHomeCheck(scope, id));
  } catch (err) {
    fail(res, req, err, "load a home check");
  }
});

/** DELETE /api/home-checks/:id — the visit and its photos. Tasks made from it stay. */
router.delete("/home-checks/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    if (id === null) return;
    await deleteHomeCheck(scope, id);
    res.json({ ok: true });
  } catch (err) {
    fail(res, req, err, "delete a home check");
  }
});

/** POST /api/home-checks/:id/photos {shot, image, small} — one photo, already shrunk in the browser. */
router.post("/home-checks/:id/photos", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    if (id === null) return;
    res.status(201).json(await addHomeCheckPhoto(scope, id, req.body ?? {}));
  } catch (err) {
    fail(res, req, err, "save a home check photo");
  }
});

/** GET /api/home-checks/:id/photos/:photoId?size=small — the picture. */
router.get("/home-checks/:id/photos/:photoId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = idParam(req.params.id);
    const photoId = idParam(req.params.photoId);
    const bytes = id !== null && photoId !== null
      ? await homeCheckPhotoBytes(scope, id, photoId, req.query.size === "small" ? "small" : "full")
      : null;
    if (!bytes) {
      res.status(404).end();
      return;
    }
    // A photo never changes once saved, so the browser may keep it; nothing shared may.
    // Vary: Cookie, so a copy kept by this browser isn't shown after signing out or to the next account.
    res.set({
      "Cache-Control": "private, max-age=86400, immutable",
      "Vary": "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    });
    res.type("image/jpeg").send(bytes);
  } catch (err) {
    if (err instanceof HomeCheckError || err instanceof HomeChecksNeedMigration) {
      res.status(404).end();
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load a home check photo");
    res.status(500).end();
  }
});

/** DELETE /api/home-checks/:id/photos/:photoId — while photos are still being taken. */
router.delete("/home-checks/:id/photos/:photoId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    const photoId = idParam(req.params.photoId);
    if (id === null) return;
    if (photoId !== null) await removeHomeCheckPhoto(scope, id, photoId);
    res.json({ ok: true });
  } catch (err) {
    fail(res, req, err, "remove a home check photo");
  }
});

/** POST /api/home-checks/:id/questions — done taking photos: the model takes a first look (paid). */
router.post("/home-checks/:id/questions", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    if (id === null) return;
    await beginQuestions(scope, id, localToday(req.body?.timezone), req.log);
    res.status(202).json({ ok: true });
  } catch (err) {
    fail(res, req, err, "start a home check's questions");
  }
});

/** POST /api/home-checks/:id/review {answers} — answers in: review every photo (paid). Also "try again". */
router.post("/home-checks/:id/review", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    if (id === null) return;
    await beginReview(scope, id, req.body?.answers, localToday(req.body?.timezone), req.log);
    res.status(202).json({ ok: true });
  } catch (err) {
    fail(res, req, err, "start a home check's review");
  }
});

/** PUT /api/home-checks/:id/findings/:photoId/:index {mark} or {addTask: true} — what the parent says about one finding. */
router.put("/home-checks/:id/findings/:photoId/:index", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = checkId(req, res);
    if (id === null) return;
    const photoId = idParam(req.params.photoId);
    const index = /^\d{1,2}$/.test(req.params.index) ? Number(req.params.index) : -1;
    if (photoId === null || index < 0) {
      res.status(404).json({ error: "That finding is gone." });
      return;
    }
    res.json(await markHomeCheckFinding(scope, id, photoId, index, req.body ?? {}, localToday(req.body?.timezone)));
  } catch (err) {
    fail(res, req, err, "mark a home check finding");
  }
});

// ── the walk-through: a home's own list of photos to take ────────────────────

/** The home's id from the address, or a 404 already sent. */
function homeId(req: Request, res: Response): number | null {
  const id = idParam(req.params.propertyId);
  if (id === null) res.status(404).json({ error: "That home isn't one of yours." });
  return id;
}

/** GET /api/home-check-plans/:propertyId — where this home's walk-through stands. */
router.get("/home-check-plans/:propertyId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = homeId(req, res);
    if (id === null) return;
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await loadHomeCheckPlan(scope, id));
  } catch (err) {
    fail(res, req, err, "load a home check walk-through");
  }
});

/** One step of the walk-through that only changes HomeHub's own rows. */
const planStep = (path: string, what: string, step: (scope: NonNullable<ReturnType<typeof requireApprovedLinkedAdult>>, propertyId: number, req: Request) => Promise<unknown>, status = 200) =>
  router.post(`/home-check-plans/:propertyId/${path}`, async (req, res) => {
    try {
      const scope = requireApprovedLinkedAdult(res);
      if (!scope) return;
      const id = homeId(req, res);
      if (id === null) return;
      await step(scope, id, req);
      res.status(status).json(await loadHomeCheckPlan(scope, id));
    } catch (err) {
      fail(res, req, err, what);
    }
  });

/** POST …/film — start a walk-through, or start it over. */
planStep("film", "start a home check walk-through", (scope, id) => beginFilming(scope, id));
/** POST …/frames {image, at} — one still the browser picked from the video. */
planStep("frames", "save a walk-through still", (scope, id, req) => addPlanFrame(scope, id, req.body ?? {}), 201);
/** POST …/make {timezone} — the stills are in: the model makes this home's list (paid). */
planStep("make", "make a home's photo list", (scope, id, req) => beginPlan(scope, id, localToday(req.body?.timezone), req.log), 202);
/** POST …/cancel — stop a walk-through and keep the list in use. */
planStep("cancel", "stop a home check walk-through", (scope, id) => cancelFilming(scope, id));
/** POST …/skip — use the built-in list at this home. */
planStep("skip", "skip a home check walk-through", (scope, id) => skipHomeCheckPlan(scope, id));
/** POST …/spots {key} — put a built-in spot the walk-through left out back on the list. */
planStep("spots", "add a spot back", (scope, id, req) => addBackSpot(scope, id, req.body?.key));

/** GET /api/home-check-plans/:propertyId/frames/:frameId — the still that shows where a spot is. */
router.get("/home-check-plans/:propertyId/frames/:frameId", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = idParam(req.params.propertyId);
    const frameId = idParam(req.params.frameId);
    const bytes = id !== null && frameId !== null ? await planFrameBytes(scope, id, frameId) : null;
    if (!bytes) {
      res.status(404).end();
      return;
    }
    // A still never changes once saved. Vary: Cookie, as for a visit's photos.
    res.set({
      "Cache-Control": "private, max-age=86400, immutable",
      "Vary": "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    });
    res.type("image/jpeg").send(bytes);
  } catch (err) {
    if (err instanceof HomeCheckError || err instanceof HomeChecksNeedMigration) {
      res.status(404).end();
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load a walk-through still");
    res.status(500).end();
  }
});

export default router;

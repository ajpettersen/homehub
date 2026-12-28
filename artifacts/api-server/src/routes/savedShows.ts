import { Router, type Request, type Response } from "express";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  SavedShowsNeedMigration, deleteSavedShow, listSavedShows, loadSavedShow, loadSavedShowSound, shareSavedShow, stopSharingShow,
} from "../lib/savedShows";
import { SHARE_DAYS, SHOW_KEEP_DAYS } from "../lib/savedShowRules";

// The cartoon shows parents can watch again (Kids → Shows, lib/savedShows.ts):
// an approved account linked to a parent record, or the owner's assistant,
// which may do everything here but make or end a share link (lib/agentAuth.ts,
// and checked again below). Never log a line, a name or a link.
const router = Router();

const NOT_ON = "Saved shows aren't switched on yet.";
const GONE = "That show isn't here any more.";

function parent(res: Response): number | null {
  res.setHeader("Cache-Control", "private, no-store");
  return requireApprovedLinkedAdult(res)?.householdId ?? null;
}
const showId = (req: Request) => (/^[1-9]\d{0,8}$/.test(String(req.params.id)) ? Number(req.params.id) : null);

function failed(req: Request, res: Response, err: unknown, what: string): void {
  if (err instanceof SavedShowsNeedMigration) {
    res.status(503).json({ error: NOT_ON, notReady: true });
    return;
  }
  req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, what);
  res.status(500).json({ error: "Internal server error" });
}

/** GET /api/saved-shows — newest first. `ready` false: migration 0161 isn't there yet. */
router.get("/saved-shows", async (req, res) => {
  const householdId = parent(res);
  if (householdId === null) return;
  try {
    res.json({ ready: true, keepDays: SHOW_KEEP_DAYS, shareDays: SHARE_DAYS, shows: await listSavedShows(householdId) });
  } catch (err) {
    if (err instanceof SavedShowsNeedMigration) {
      res.json({ ready: false, keepDays: SHOW_KEEP_DAYS, shareDays: SHARE_DAYS, shows: [] });
      return;
    }
    failed(req, res, err, "Failed to list saved shows");
  }
});

/** GET /api/saved-shows/:id — who says what and when, for the replay. */
router.get("/saved-shows/:id", async (req, res) => {
  const householdId = parent(res);
  if (householdId === null) return;
  try {
    const id = showId(req);
    const show = id && await loadSavedShow(householdId, id);
    if (!show) {
      res.status(404).json({ error: GONE });
      return;
    }
    res.json(show);
  } catch (err) {
    failed(req, res, err, "Failed to load a saved show");
  }
});

/** GET /api/saved-shows/:id/sound — its lines' sound, one after another (`clips` in the answer above). */
router.get("/saved-shows/:id/sound", async (req, res) => {
  const householdId = parent(res);
  if (householdId === null) return;
  try {
    const id = showId(req);
    const sound = id && await loadSavedShowSound(householdId, id);
    if (!sound) {
      res.status(404).json({ error: GONE });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type("application/octet-stream").send(sound);
  } catch (err) {
    failed(req, res, err, "Failed to load a saved show's sound");
  }
});

/** DELETE /api/saved-shows/:id — its words, sound and link, now. Playing it again that day doesn't bring it back. */
router.delete("/saved-shows/:id", async (req, res) => {
  const householdId = parent(res);
  if (householdId === null) return;
  try {
    const id = showId(req);
    if (!id || !(await deleteSavedShow(householdId, id))) {
      res.status(404).json({ error: GONE });
      return;
    }
    res.status(204).end();
  } catch (err) {
    failed(req, res, err, "Failed to delete a saved show");
  }
});

/** Links are a person's to make: never the assistant's key (refused before this too). */
function byKey(req: Request, res: Response): boolean {
  if (!req.homehubAgent) return false;
  res.status(403).json({ error: "Only a parent can share a show." });
  return true;
}

/** POST /api/saved-shows/:id/share — one link, a week at most; the token is in this answer only, and the last link stops. */
router.post("/saved-shows/:id/share", async (req, res) => {
  const householdId = parent(res);
  if (householdId === null || byKey(req, res)) return;
  try {
    const id = showId(req);
    const link = id && await shareSavedShow(householdId, id);
    if (!link) {
      res.status(404).json({ error: GONE });
      return;
    }
    res.status(201).json(link);
  } catch (err) {
    failed(req, res, err, "Failed to share a show");
  }
});

/** DELETE /api/saved-shows/:id/share — the link stops at once. */
router.delete("/saved-shows/:id/share", async (req, res) => {
  const householdId = parent(res);
  if (householdId === null || byKey(req, res)) return;
  try {
    const id = showId(req);
    if (!id || !(await stopSharingShow(householdId, id))) {
      res.status(404).json({ error: GONE });
      return;
    }
    res.status(204).end();
  } catch (err) {
    failed(req, res, err, "Failed to stop sharing a show");
  }
});

export default router;

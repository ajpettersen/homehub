/**
 * Home → "For you" → "Get ready": prep ideas from tomorrow's and the next
 * day's family events (lib/calendarSuggestionsService.ts). A parent taps to
 * add one as a chore for the kids or a to-do, or "Not needed"; nothing is
 * created otherwise. Parents only: an approved family account linked to a
 * parent (requireApprovedLinkedAdult's rule; an admin flag alone isn't
 * enough). Everyone else gets an empty list and 403 on the actions. Mounted after requireApprovedHousehold, never under
 * /api/kiosk. No route here calls a paid model (the half-hourly job does),
 * so Harper's key may use them like the owner's session.
 *
 * Before migration 0130: GET answers `{ available: false, ideas: [] }` and
 * the actions 503.
 */
import { Router, type Request, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import {
  addIdeaAsChore,
  addIdeaAsTodo,
  dismissIdea,
  homeIdeas,
  suggestionsNeedMigration,
  undoIdea,
  type ActionResult,
} from "../lib/calendarSuggestionsService";
import { canSeeCalendarIdeas } from "../lib/calendarSuggestions";

const router = Router();
type Scope = ReturnType<typeof getApprovedHouseholdScope>;

function parentScope(res: Response): Scope | null {
  const scope = getApprovedHouseholdScope(res);
  if (!canSeeCalendarIdeas(scope)) {
    res.status(403).json({ error: "Parents only" });
    return null;
  }
  return scope;
}

function ideaId(req: Request): number | null {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 && id < 2 ** 31 ? id : null;
}

router.get("/home/calendar-ideas", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const scope = getApprovedHouseholdScope(res);
  if (!canSeeCalendarIdeas(scope)) {
    res.json({ available: false, ideas: [] });
    return;
  }
  const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
  if (!timeZone) {
    res.status(400).json({ error: "Invalid timezone" });
    return;
  }
  try {
    res.json(await homeIdeas(scope.householdId, timeZone));
  } catch (err) {
    req.log.error({ errorName: (err as Error)?.name, code: (err as { code?: string })?.code }, "Couldn't read calendar ideas");
    res.status(500).json({ error: "Internal server error" });
  }
});

async function act(req: Request, res: Response, work: (scope: Scope, id: number, timeZone: string) => Promise<ActionResult>, what: string): Promise<void> {
  const scope = parentScope(res);
  if (!scope) return;
  const id = ideaId(req);
  if (id === null) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const timeZone = resolveMaintenanceTimeZone(req.query.timezone ?? (req.body as { timezone?: unknown } | undefined)?.timezone);
  if (!timeZone) {
    res.status(400).json({ error: "Invalid timezone" });
    return;
  }
  try {
    const result = await work(scope, id, timeZone);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ ok: true, made: result.made ?? 0 });
  } catch (err) {
    if (suggestionsNeedMigration(err)) {
      res.status(503).json({ error: "not_ready" });
      return;
    }
    req.log.error({ errorName: (err as Error)?.name, code: (err as { code?: string })?.code, what }, "Calendar idea action failed");
    res.status(500).json({ error: "Internal server error" });
  }
}

router.post("/home/calendar-ideas/:id/chore", (req, res) => act(req, res, (scope, id, zone) => addIdeaAsChore(scope, id, zone), "chore"));
router.post("/home/calendar-ideas/:id/todo", (req, res) => act(req, res, (scope, id, zone) => addIdeaAsTodo(scope, id, zone), "todo"));
router.post("/home/calendar-ideas/:id/dismiss", (req, res) => act(req, res, (scope, id) => dismissIdea(scope.householdId, id), "dismiss"));
router.post("/home/calendar-ideas/:id/undo", (req, res) => act(req, res, (scope, id) => undoIdea(scope.householdId, id), "undo"));

export default router;

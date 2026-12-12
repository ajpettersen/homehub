/**
 * Connections health for the signed-in app (lib/connectionHealth.ts).
 * Parents and admins get the list; anyone else gets an empty one, so the
 * banner code can ask from any page without errors. Nothing here is under
 * /api/kiosk.
 */
import { Router } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import { connectionProblems, onConnectionCheckError, settingsHref, syncConnectionActivity } from "../lib/connectionHealth";
import { logger } from "../lib/logger";

onConnectionCheckError((id, name) => logger.warn({ connection: id, err: { name } }, "Connection health check failed"));

const router = Router();

/** The Activity item only needs re-checking now and then, not on every page load. */
const ACTIVITY_SYNC_MS = 2 * 60_000;
const lastActivitySync = new Map<number, number>();

router.get("/connections/health", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.set("Cache-Control", "no-store");
    if (scope.role !== "family" || !(scope.isAdmin || isApprovedLinkedAdultScope(scope))) {
      res.json({ problems: [] });
      return;
    }
    const problems = await connectionProblems(scope.householdId);
    const now = Date.now();
    if (now - (lastActivitySync.get(scope.householdId) ?? 0) >= ACTIVITY_SYNC_MS) {
      lastActivitySync.set(scope.householdId, now);
      void syncConnectionActivity(scope.householdId, problems);
    }
    res.json({
      problems: problems.map(problem => ({
        id: problem.id,
        label: problem.label,
        problem: problem.problem,
        message: problem.message,
        settingsSection: problem.settingsSection,
        href: settingsHref(problem.settingsSection),
      })),
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to check connections");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

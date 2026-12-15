/**
 * Settings → "Not set up yet" (lib/settingsSuggestions.ts). Signed-in only
 * (mounted after requireApprovedHousehold), never under /api/kiosk.
 *
 * GET answers which suggestion ids apply to this person (yes/no facts only,
 * admin-only ones only for admins) and which they have hidden. Hiding is per
 * person: POST …/dismiss with one id from the fixed list, DELETE …/dismissed
 * brings them all back. Setup tips (`TIP_IDS`, never suggested) hide the same way. Before migration 0107 nothing can be hidden on the
 * server (`canDismiss: false`, writes answer 503).
 */
import { Router } from "express";
import { db, settingsSuggestionDismissalsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { isMissingTable } from "../lib/dbErrors";
import { isHideableId, loadHouseholdSetupFacts, suggestionsFor } from "../lib/settingsSuggestions";

const router = Router();

function mine(householdId: number, clerkId: string) {
  return and(
    eq(settingsSuggestionDismissalsTable.householdId, householdId),
    eq(settingsSuggestionDismissalsTable.clerkId, clerkId),
  );
}

router.get("/settings/suggestions", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.set("Cache-Control", "no-store");
    if (scope.role !== "family") {
      res.json({ notSetUp: [], dismissed: [], canDismiss: false });
      return;
    }
    const [facts, dismissedRows] = await Promise.all([
      loadHouseholdSetupFacts(scope.householdId),
      db.select({ suggestion: settingsSuggestionDismissalsTable.suggestion })
        .from(settingsSuggestionDismissalsTable)
        .where(mine(scope.householdId, scope.clerkId))
        .catch(err => { if (isMissingTable(err)) return null; throw err; }),
    ]);
    res.json({
      notSetUp: suggestionsFor(scope, facts),
      dismissed: (dismissedRows ?? []).map(row => row.suggestion).filter(isHideableId),
      canDismiss: dismissedRows !== null,
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to read settings suggestions");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/settings/suggestions/dismiss", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") { res.status(403).json({ error: "Family account required" }); return; }
    const id = (req.body as { id?: unknown } | undefined)?.id;
    if (!isHideableId(id)) { res.status(400).json({ error: "Unknown suggestion" }); return; }
    await db.insert(settingsSuggestionDismissalsTable)
      .values({ householdId: scope.householdId, clerkId: scope.clerkId, suggestion: id })
      .onConflictDoNothing();
    res.status(204).end();
  } catch (err) {
    if (isMissingTable(err)) { res.status(503).json({ error: "not_ready" }); return; }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to hide a settings suggestion");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/settings/suggestions/dismissed", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") { res.status(403).json({ error: "Family account required" }); return; }
    await db.delete(settingsSuggestionDismissalsTable).where(mine(scope.householdId, scope.clerkId));
    res.status(204).end();
  } catch (err) {
    if (isMissingTable(err)) { res.status(503).json({ error: "not_ready" }); return; }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to bring back settings suggestions");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

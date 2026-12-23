// Dropping an "up for grabs" bonus chore at the wall screen (owner,
// 2026-12-23: "if they accidentally grab one, they should be able to drop
// it"). Only a kid's own grabbed copy that's still to do: free within 2
// minutes of grabbing it, else half its stars (lib/choreGrabs.ts). The
// server works out the cost; the screen sends what it showed, and a higher
// cost (the free minutes ran out meanwhile) is answered 409 with the new one
// so the screen can ask again. Paid chores lose stars only, never money.
// The limits in lib/choreGrabs.ts (once per posting a day, twice a day in
// all) can let the cost off; the answer's `waived` says why.
import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { dropGrabbedChore, grabCostDetail } from "../lib/choreGrabs";
import { recordActivity } from "../lib/householdActivity";
import { SCREEN_REQUEST_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";

const router = Router();

router.post("/kiosk/chores/:id/drop", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const choreId = Number(req.params.id);
    const memberId = Number(req.body?.memberId);
    const expectedCost = Number(req.body?.expectedCost);
    if (
      !Number.isInteger(choreId) || choreId <= 0 ||
      !Number.isInteger(memberId) || memberId <= 0 ||
      !Number.isInteger(expectedCost) || expectedCost < 0 || expectedCost > 1000
    ) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    if (!takeVoiceSlot(SCREEN_REQUEST_LIMITS, scope.householdId)) {
      res.status(429).json({ error: "Slow down a little and try again in a minute." });
      return;
    }
    const result = await dropGrabbedChore({
      householdId: scope.householdId,
      propertyIds: scope.propertyIds,
      choreId,
      memberId,
      expectedCost,
    });
    if (result.kind === "notReady") { res.status(503).json({ error: "Dropping isn't switched on yet." }); return; }
    if (result.kind === "missing" || result.kind === "notKid") { res.status(404).json({ error: "That one's gone." }); return; }
    if (result.kind === "done") { res.status(409).json({ code: "done", error: "That one's already done." }); return; }
    if (result.kind === "costChanged") {
      res.status(409).json({ code: "cost_changed", cost: result.cost, error: "The free minutes ran out." });
      return;
    }
    await recordActivity({
      householdId: scope.householdId,
      kind: "chore.dropped",
      actor: { memberId: result.memberId, label: null },
      target: result.title,
      // Anyone at the screen can tap a kid's name, so say where it happened (like a screen check-off).
      detail: grabCostDetail(result.cost, result.waived, "at the wall screen"),
    });
    res.json({ ok: true, cost: result.cost, waived: result.waived });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to drop a bonus chore at the wall screen");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

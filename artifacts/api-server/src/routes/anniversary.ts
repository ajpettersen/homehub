import { Router } from "express";
import { getApprovedHouseholdScope, requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { loadAnniversary, saveAnniversary } from "../lib/anniversary";
import { AnniversaryInputError, parseAnniversary } from "../lib/anniversaryRules";
import { isMissingTable } from "../lib/dbErrors";
import { dateInMaintenanceTimeZone } from "../lib/maintenanceDates";

// The couple's wedding anniversary (People → Your family): one per household,
// linked to the two parents. Family accounts read it; only a parent (an
// approved adult linked to a parent record) sets or clears it. The wall
// screen gets it only as an occasion within 3 days (lib/occasions.ts).

const router = Router();

function json(anniversary: Awaited<ReturnType<typeof loadAnniversary>>, canEdit: boolean) {
  return {
    date: anniversary?.date ?? null,
    partners: (anniversary?.partners ?? []).map(partner => ({ id: String(partner.id), name: partner.name })),
    canEdit,
  };
}

router.get("/household/anniversary", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.status(403).json({ error: "Only family accounts can see this." });
      return;
    }
    res.set("Cache-Control", "no-store");
    res.json(json(await loadAnniversary(scope.householdId), scope.linkedFamilyMemberId !== null));
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to read the anniversary");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/household/anniversary", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    // A day ahead of UTC covers every household's "today".
    const parsed = parseAnniversary(req.body, dateInMaintenanceTimeZone("Pacific/Kiritimati"));
    if (!(await saveAnniversary(scope.householdId, parsed.date, parsed.partnerIds))) {
      res.status(400).json({ error: "Both people need to be parents in your family." });
      return;
    }
    res.json(json(await loadAnniversary(scope.householdId), true));
  } catch (err) {
    if (err instanceof AnniversaryInputError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (isMissingTable(err)) {
      res.status(503).json({ error: "The anniversary needs a database update first (migration 0122)." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name }, "Failed to save the anniversary");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

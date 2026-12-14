import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { clearBelowF, parseBatteryReport, takeReportSlot } from "../lib/tabletHeat";
import { saveBatteryReport } from "../lib/tabletHeatStore";

// The wall tablet's battery temperature, reported by the wall screen page
// (which reads it from the HomeHub wall screen app). The only write here is
// the household's latest reading, which can raise or clear the heat alert
// parents see in the app (lib/tabletHeat.ts). JSON only, 1 KB (app.ts), three
// checked numbers, at most one accepted per household every 45 s, and the
// answer is only the warning temperature for the tablet's own banner.
// Nothing is logged about the reading.

const router = Router();

router.post("/kiosk/tablet-battery", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const report = req.is("application/json") ? parseBatteryReport(req.body) : null;
  if (!report) {
    res.status(400).json({ error: "Not a battery reading." });
    return;
  }
  const scope = getKioskScope(res);
  if (!takeReportSlot(scope.householdId)) {
    res.status(429).json({ error: "Too soon." });
    return;
  }
  try {
    const { warnF } = await saveBatteryReport(scope.householdId, report);
    res.json({ warnF, clearBelowF: clearBelowF(warnF) });
  } catch (err) {
    // The slot stays used: a failing database isn't asked again sooner.
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Tablet battery report failed");
    res.status(500).json({ error: "Couldn't save it." });
  }
});

export default router;

import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { kioskThermostats } from "../lib/thermostatAlerts";

// The wall screen's thermostat glance. READ-ONLY: there is no write route for
// thermostats under /api/kiosk, and this never calls ecobee or Resideo. It
// serves whatever the server's cache holds (kept warm by the alert check), so
// a paired screen polling can't cause a provider call. Only names, places,
// temperatures, setpoints, mode, what's running and alerts: no keys, ids,
// tokens or limits.

const router = Router();

router.get("/kiosk/thermostats", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    res.setHeader("Cache-Control", "no-store");
    res.json(await kioskThermostats(scope.householdId));
  } catch (err) {
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Kiosk thermostats failed");
    res.json({ thermostats: [], alerts: [], needsParent: false });
  }
});

export default router;

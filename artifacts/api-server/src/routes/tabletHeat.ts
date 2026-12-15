import { Router } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import { clearBelowF, heatBand } from "../lib/tabletHeat";
import { getTabletHeat } from "../lib/tabletHeatStore";

// The wall tablet's battery heat in the signed-in app: the alert banner on
// Home. Parents only (household admins and adults linked to a family record),
// like thermostat alerts. The warning temperature is fixed
// (lib/wallScreenFixed.ts). See lib/tabletHeat.ts.

const router = Router();

type Scope = ReturnType<typeof getApprovedHouseholdScope>;
const isParent = (scope: Scope) => scope.role === "family" && (scope.isAdmin || isApprovedLinkedAdultScope(scope));

router.get("/tablet-heat", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.setHeader("Cache-Control", "no-store");
    if (!isParent(scope)) {
      res.status(403).json({ error: "Not available." });
      return;
    }
    const heat = await getTabletHeat(scope.householdId);
    res.json({
      warnF: heat.warnF,
      clearBelowF: clearBelowF(heat.warnF),
      reading: heat.reading ? {
        temperatureF: Math.round(heat.reading.temperatureF),
        band: heatBand(heat.reading.temperatureF, heat.warnF),
        percent: heat.reading.percent,
        charging: heat.reading.charging,
        reportedAt: new Date(heat.reading.reportedAt).toISOString(),
      } : null,
      alert: heat.alert ? { startedAt: heat.alert.startedAt.toISOString(), peakF: Math.round(heat.alert.peakF) } : null,
    });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to load tablet heat");
    res.status(500).json({ error: "Couldn't load the tablet's temperature." });
  }
});

export default router;

import { Router } from "express";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import { DEFAULT_WARN_F, WARN_RANGE_F, clearBelowF, heatBand, parseWarnF } from "../lib/tabletHeat";
import { TabletHeatNeedsMigration, getTabletHeat, saveWarnF } from "../lib/tabletHeatStore";

// The wall tablet's battery heat in the signed-in app: the alert banner on
// Home and Settings → Wall screen → Tablet heat. Parents only (household
// admins and adults linked to a family record), like thermostat alerts; only
// an admin changes the warning temperature. See lib/tabletHeat.ts.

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
      canManage: scope.isAdmin,
      warnF: heat.warnF,
      clearBelowF: clearBelowF(heat.warnF),
      defaultWarnF: DEFAULT_WARN_F,
      range: WARN_RANGE_F,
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

router.put("/tablet-heat", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family" || !scope.isAdmin) {
      res.status(403).json({ error: "Household administrator access required" });
      return;
    }
    const warnF = parseWarnF(req.body?.warnF);
    if (warnF === null) {
      res.status(400).json({ error: `Pick a whole number from ${WARN_RANGE_F[0]} to ${WARN_RANGE_F[1]} °F.` });
      return;
    }
    await saveWarnF(scope.householdId, warnF);
    res.json({ ok: true, warnF, clearBelowF: clearBelowF(warnF) });
  } catch (err) {
    if (err instanceof TabletHeatNeedsMigration) {
      res.status(503).json({ error: "This needs a database update before it can be saved (migration 0103)." });
      return;
    }
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to save the tablet heat warning");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

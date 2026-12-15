import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { WALL_SCREEN, recordActivity } from "../lib/householdActivity";
import { changeThermostatAtWall, wallChangeDetail } from "../lib/kioskThermostatChange";

// The wall screen's one thermostat write (owner's yes, 2026-12-15): a parent
// types the exit PIN and moves a setpoint, or puts a thermostat back on its
// schedule. The PIN is checked in this request, sharing Exit's misses and
// lock; the change goes through the app's changeThermostat and limits. All
// the rules are in lib/kioskThermostatChange.ts. Never log the PIN, the key
// or the body.

const router = Router();

router.post("/kiosk/thermostats/change", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const scope = getKioskScope(res);
    const result = await changeThermostatAtWall(scope.householdId, req.body);
    if (!result.ok) {
      if (result.problem !== "pin" && result.problem !== "bad_request") {
        req.log.warn({ problem: result.problem }, "Wall screen thermostat change refused");
      }
      res.status(result.status).json({ problem: result.problem, error: result.error });
      return;
    }
    req.log.info({ resume: result.resume }, "Wall screen changed a thermostat");
    // Adults only (thermostat.* kinds): "Wall screen changed Home to 70°" ("Home · Upstairs" when the name says more).
    const where = result.name && result.name !== result.place ? `${result.place} · ${result.name}` : result.place || result.name;
    await recordActivity({
      householdId: scope.householdId, kind: "thermostat.changed", actor: WALL_SCREEN,
      target: where, detail: wallChangeDetail(result),
    });
    res.json({ ok: true, heat: result.heat, cool: result.cool, resume: result.resume });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Wall screen thermostat change failed");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

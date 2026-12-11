import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { kioskRecipeForMeal } from "../lib/kioskRecipes";
import { addMaintenanceDays, dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";

// Guided cooking on the wall screen. Read-only: it shows a recipe for a meal
// on this week's plan. Timers it offers run on the screen itself.
const router = Router();

router.get("/kiosk/meals/:id/recipe", requireKioskPairing, async (req, res) => {
  try {
    const scope = getKioskScope(res);
    const id = Number(req.params.id);
    const timeZone = resolveMaintenanceTimeZone(req.query.timezone);
    if (!Number.isInteger(id) || id <= 0 || !timeZone) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }
    const today = dateInMaintenanceTimeZone(timeZone);
    const day = new Date(`${today}T00:00:00Z`).getUTCDay();
    const weekStart = addMaintenanceDays(today, day === 0 ? -6 : 1 - day);
    const recipe = await kioskRecipeForMeal(scope.propertyIds, id, weekStart);
    if (!recipe) {
      res.status(404).json({ error: "No recipe for that meal" });
      return;
    }
    res.set("Cache-Control", "no-store");
    res.json(recipe);
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Couldn't load a wall screen recipe");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

import { Router } from "express";
import { db } from "@workspace/db";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { gymKidWorkouts } from "../lib/kidRoutines";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { gymDone, itemsForScreen } from "../lib/newsItemRules";
import { newsItemsForScreen } from "../lib/newsItems";

// GET /api/kiosk/news: what the family news on the kitchen screen needs beyond
// the summary, both for the screen's own day. `items`: what a parent or the
// assistant sent in for today, words only (never an id or a source).
// `ready`: one yes or no, whether every kid's gym workout today is finished
// (the owner: "Post workout on school days"). The kitchen never gets gym
// workouts, so nothing else about them leaves here: not whose, what, how many
// or whether there are any, and never a parent's. Read-only, and it never
// fails: without it the news plays as it would with nothing sent in.

const router = Router();

router.get("/kiosk/news", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const { householdId } = getKioskScope(res);
  const zone = resolveMaintenanceTimeZone(req.query.timezone);
  if (!zone) {
    res.status(400).json({ error: "timezone is required" });
    return;
  }
  const today = dateInMaintenanceTimeZone(zone);
  const [items, ready] = await Promise.all([
    newsItemsForScreen(householdId, today),
    gymKidWorkouts(db, householdId, today).then(gymDone).catch(() => false),
  ]);
  res.json({ ready, items: itemsForScreen(items) });
});

export default router;

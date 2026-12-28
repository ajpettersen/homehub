import { Router } from "express";
import { db } from "@workspace/db";
import { starsEarnedLately } from "../lib/chorePoints";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { dateInMaintenanceTimeZone, resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { itemsForScreen } from "../lib/newsItemRules";
import { newsItemsForScreen } from "../lib/newsItems";

// GET /api/kiosk/news: what a parent or the assistant sent in for the family
// news on the screen's own day, words only (never an id or a source), and the
// stars each kid earned in the last seven days, for the shoutouts (a kid with
// none isn't listed; nothing taken back, spent or lost is in it). Read-only,
// and it never fails: without it the news plays as it would with nothing sent
// in.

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
  const [items, stars] = await Promise.all([
    newsItemsForScreen(householdId, today),
    starsEarnedLately(db, householdId).catch(() => []),
  ]);
  res.json({ ...(items ? { items: itemsForScreen(items) } : {}), stars });
});

export default router;

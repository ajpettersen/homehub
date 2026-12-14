import { createHash } from "node:crypto";
import { Router } from "express";
import { KIOSK_COOKIE_NAME, getKioskScope, readCookie, requireKioskPairing } from "../lib/kioskAccess";
import { clearBelowF, parseBatteryReport, takeReportSlot } from "../lib/tabletHeat";
import { saveBatteryReport } from "../lib/tabletHeatStore";

// The wall tablet's battery temperature, reported by the wall screen page
// (which reads it from the HomeHub wall screen app). The only write here is
// the household's latest reading, which can raise or clear the heat alert
// parents see in the app (lib/tabletHeat.ts). JSON only, 1 KB (app.ts), three
// checked numbers, at most one accepted per paired screen every 45 s and 4 a
// minute per household, and the
// answer is only the warning temperature for the tablet's own banner and
// whether the alert is up (so the page reports every minute until it clears).
// Nothing is logged about the reading: an accepted report logs one fixed
// line ("tablet_battery: accepted"), nothing else.

const router = Router();

router.post("/kiosk/tablet-battery", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const report = req.is("application/json") ? parseBatteryReport(req.body) : null;
  if (!report) {
    res.status(400).json({ error: "Not a battery reading." });
    return;
  }
  const scope = getKioskScope(res);
  // Which paired screen: a hash of its pairing cookie (each pairing gets its own), never the cookie itself.
  const screen = createHash("sha256").update(readCookie(req.headers.cookie, KIOSK_COOKIE_NAME) ?? "").digest("hex").slice(0, 16);
  if (!takeReportSlot(scope.householdId, screen)) {
    res.status(429).json({ error: "Too soon." });
    return;
  }
  try {
    const { warnF, alertUp } = await saveBatteryReport(scope.householdId, report);
    // One fixed line per accepted report, so the logs show the tablet reporting: never the reading.
    req.log.info("tablet_battery: accepted");
    // alertUp: the page keeps reporting every minute while it's up, so it clears on time.
    res.json({ warnF, clearBelowF: clearBelowF(warnF), alertUp });
  } catch (err) {
    // The slot stays used: a failing database isn't asked again sooner.
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Tablet battery report failed");
    res.status(500).json({ error: "Couldn't save it." });
  }
});

export default router;

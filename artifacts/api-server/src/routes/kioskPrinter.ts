import { createHmac } from "node:crypto";
import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { justFinished } from "../lib/printerRules";
import { printerStatus } from "../lib/printerStore";

// The kitchen wall screen's one pop-up about the 3D printer: "The 3D print is
// done" (owner's yes, 2026-12-26). Home screens only, never the gym's. The
// answer is an opaque id for a print that finished in the last ten minutes, or
// nothing: never its name, how far along one is, the printer or how it's
// connected. It reads HomeHub's own table; nothing here reaches the printer.

const router = Router();

function popupId(householdId: number, at: Date): string {
  return createHmac("sha256", process.env.SESSION_SECRET ?? "").update(`printer-done:${householdId}:${at.getTime()}`).digest("base64url").slice(0, 16);
}

router.get("/kiosk/printer", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const { householdId } = getKioskScope(res);
    const at = justFinished(await printerStatus(householdId), Date.now());
    res.json({ finished: at ? { id: popupId(householdId, at) } : null });
  } catch (err) {
    // Never a broken screen: no pop-up.
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Kiosk 3D printer failed");
    res.json({ finished: null });
  }
});

export default router;

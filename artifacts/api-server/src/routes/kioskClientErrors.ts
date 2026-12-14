import { Router } from "express";
import { getKioskScope, requireAnyKioskScreen } from "../lib/kioskAccess";
import { CLIENT_ERROR_LOG_PREFIX, parseClientErrorReport, takeClientErrorSlot } from "../lib/kioskClientErrors";

// The wall screen reports its own crashes here, to be read in the server log
// (grep "Wall screen client error"). LOG-ONLY: nothing is stored, nothing is
// read back, and nothing else happens. The body is capped at a few KB in
// app.ts, every field is checked and shortened in lib/kioskClientErrors.ts,
// and reports are capped per household and server-wide.

const router = Router();

router.post("/kiosk/client-error", requireAnyKioskScreen, (req, res) => {
  // JSON only (the small parser in app.ts): a form post never counts.
  const report = req.is("application/json") ? parseClientErrorReport(req.body) : null;
  if (!report) {
    res.status(400).end();
    return;
  }
  const scope = getKioskScope(res);
  const slot = takeClientErrorSlot(scope.householdId);
  if (slot.ok) {
    req.log.warn({ householdId: scope.householdId, clientError: report, droppedBefore: slot.droppedBefore }, CLIENT_ERROR_LOG_PREFIX);
  }
  // The same answer whether or not it was logged: the screen never retries.
  res.status(204).end();
});

export default router;

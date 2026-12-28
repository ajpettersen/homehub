import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { householdZones } from "../lib/householdClock";
import { resolveMaintenanceTimeZone } from "../lib/maintenanceDates";
import { SavedShowsNeedMigration, saveShow } from "../lib/savedShows";
import { createLimit, parsePlayedShow } from "../lib/savedShowRules";

// The kitchen screen says a show played to its end (lib/savedShows.ts), a few
// seconds after it's over. It can only name lines this server made for this
// household, never send words or sound, and it never gets a saved show back.
const router = Router();

/** News plays four times a day at most, a game three: plenty. */
const allowed = createLimit(12, 60 * 60_000);

/** POST /api/kiosk/shows/played — home screens only. Answers `forget`: line names the tablet should drop its own copy of. */
router.post("/kiosk/shows/played", requireKioskPairing, async (req, res) => {
  try {
    const { householdId } = getKioskScope(res);
    res.setHeader("Cache-Control", "no-store");
    if (!allowed(String(householdId))) {
      res.status(429).end();
      return;
    }
    const played = parsePlayedShow(req.body, Date.now());
    const timeZone = resolveMaintenanceTimeZone((req.body as { timezone?: unknown } | undefined)?.timezone);
    if (!played || !timeZone) {
      res.status(400).end();
      return;
    }
    // The household's own zone when it's known, so a screen can't name another day's show; "UTC" there means not known.
    const stored = (await householdZones([householdId])).get(householdId);
    const outcome = await saveShow(householdId, played, stored && stored !== "UTC" ? stored : timeZone);
    // Counts only: never a line, a name or a team.
    req.log.info({ event: "show_played", kind: played.kind, outcome: outcome.saved, lines: played.lines.length, missing: outcome.missing.length }, "Saved shows");
    res.json({ forget: outcome.missing });
  } catch (err) {
    if (err instanceof SavedShowsNeedMigration) {
      res.status(503).end();
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to save a show");
    res.status(500).end();
  }
});

export default router;

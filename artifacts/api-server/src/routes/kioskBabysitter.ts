import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { isMissingTable } from "../lib/babysitterInfo";
import { loadKioskSitterTab } from "../lib/babysitterTonight";

// The wall screen's Babysitter tab. Read-only, and empty unless a parent has
// switched it on in the app: then only the instructions they wrote, name,
// label and phone of the people they picked, and tonight's check-in notes
// (kids by first name). Nothing here edits anything.

const router = Router();

const OFF = { on: false, until: null, sections: [], contacts: [], tonight: null };

router.get("/kiosk/babysitter", requireKioskPairing, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const scope = getKioskScope(res);
    res.json(await loadKioskSitterTab(scope.householdId, scope.propertyIds));
  } catch (err) {
    // Before migration 0069 there's no table: the screen just has no Babysitter tab.
    if (!isMissingTable(err)) {
      req.log.warn({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Couldn't load babysitter info for the wall screen");
    }
    res.json(OFF);
  }
});

export default router;

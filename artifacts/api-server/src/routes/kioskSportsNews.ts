import { Router } from "express";

import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { sportsNews } from "../lib/kioskSportsNews";
import { getTickerSettings } from "../lib/kioskTickerSettings";

// GET /api/kiosk/sports-news: the School morning screen's "Sports news" card
// (lib/kioskSportsNews.ts). Read-only, the kitchen screen only, words only.
// Follows Settings → Wall screen → Ticker: its teams pick the leagues, and
// with Sports switched off there's no card. Never log a headline.

const router = Router();

router.get("/kiosk/sports-news", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const { settings } = await getTickerSettings(getKioskScope(res).householdId);
    if (settings.kinds.sports === false) {
      res.json({ available: false, items: [] });
      return;
    }
    const items = await sportsNews(settings.teams);
    res.json({ available: true, items });
  } catch (err) {
    req.log.warn({ err: { name: (err as Error)?.name } }, "Wall screen sports news failed");
    res.json({ available: true, items: [] });
  }
});

export default router;

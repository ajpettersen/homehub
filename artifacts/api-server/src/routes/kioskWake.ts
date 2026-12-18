import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { getWakeSettings } from "../lib/kioskWakeSettings";
import { stopKeywordLines, wakeKeywordLine, wakeTuning } from "../lib/wakeWord";
import { wakeVoicesForScreen } from "../lib/wakeVoices";

// What the wall screen listens for. The listening itself happens only on the
// tablet: no audio comes here until the wake name is heard, and then it goes
// through the ordinary Talk flow (/transcribe, /command) with all its limits.

const router = Router();

/** GET /api/kiosk/voice/wake — whether to listen, and for what. Read-only. */
router.get("/kiosk/voice/wake", requireKioskPairing, async (req, res) => {
  try {
    const settings = await getWakeSettings(getKioskScope(res).householdId);
    const keywords = settings.enabled && settings.wakeName ? wakeKeywordLine(settings.wakeName, settings.sensitivity) : null;
    const { lift, paths } = wakeTuning(settings.sensitivity);
    // Taught voices (Settings → Voice): only the numbers each recording became, for this name, with no names or ids.
    // voiceKeys: one opaque key per person, in the same order, so a wake can say whose voice it most likely was
    // (lib/voiceSpeakerGuess.ts maps it back, and only for a grocery ask's asker or a "remind me" reminder).
    const { voices, keys: voiceKeys } = keywords && settings.wakeName
      ? await wakeVoicesForScreen(getKioskScope(res).householdId, settings.wakeName)
      : { voices: [], keys: [] };
    res.setHeader("Cache-Control", "no-store");
    res.json({
      enabled: keywords !== null,
      name: keywords ? settings.wakeName : null,
      keywords,
      // Heard only while a timer rings ("stop", "turn it off"): fixed words, the same for every household.
      stopKeywords: keywords ? stopKeywordLines() : null,
      // How the tablet listens (only the "Eager" sensitivity changes these): fixed numbers, no household data.
      lift: keywords ? lift : 1,
      paths: keywords ? paths : 8,
      voices,
      voiceKeys,
      quietStart: settings.quietStart,
      quietEnd: settings.quietEnd,
    });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to load the wall screen wake word");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

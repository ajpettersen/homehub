import { Router } from "express";
import { VoiceStyleNeedsMigration, getVoiceSettings, saveVoiceSpeechStyle } from "../lib/kioskVoiceSettings";
import { requireWallScreenAdmin } from "../lib/wallScreenAdmin";
import { SPEECH_STYLES, isSpeechStyle, type SpeechStyle } from "../lib/voiceSpeech";

// Settings → Voice → Homie's style (AJ, 2026-12-23): "calm" (the default) or
// "hype" (an original, excited sports-announcer delivery, plus hype cheers;
// lib/voiceSpeech.ts, lib/voiceCheers.ts). Household admins only, like the
// rest of Settings → Voice. Stored in kiosk_voice_settings.speech_style
// (migration 0149): before that it reads as calm (GET /household/kiosk-voice
// carries it) and saving answers 503. Mounted behind requireApprovedHousehold.

export interface VoiceStyleStore {
  read(householdId: number): Promise<SpeechStyle>;
  save(householdId: number, style: SpeechStyle): Promise<void>;
}

const databaseStore: VoiceStyleStore = {
  read: async householdId => (await getVoiceSettings(householdId)).speechStyle,
  save: saveVoiceSpeechStyle,
};

export function createVoiceStyleRouter(store: VoiceStyleStore = databaseStore): Router {
  const router = Router();

  /** PUT /api/household/kiosk-voice/style {speechStyle: "calm" | "hype"} — admin only. */
  router.put("/household/kiosk-voice/style", async (req, res) => {
    try {
      const scope = requireWallScreenAdmin(res);
      if (!scope) return;
      const style = req.body?.speechStyle;
      if (!isSpeechStyle(style)) {
        res.status(400).json({ error: `Send { speechStyle: one of ${SPEECH_STYLES.map(name => `"${name}"`).join(", ")} }.` });
        return;
      }
      await store.save(scope.householdId, style);
      res.json({ speechStyle: await store.read(scope.householdId), styles: SPEECH_STYLES });
    } catch (err) {
      if (err instanceof VoiceStyleNeedsMigration) {
        res.status(503).json({ error: "Homie's style needs a database update (migration 0149) first." });
        return;
      }
      req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to save Homie's style");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}

export default createVoiceStyleRouter();

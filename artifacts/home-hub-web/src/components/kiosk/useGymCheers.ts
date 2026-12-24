import { useEffect } from "react";
import { kioskAudioLocked, kioskMakingSound, speak, stopSpeaking } from "@/lib/kioskAudio";
import { onCheer } from "@/lib/kioskCheers";
import { GYM_CHEER_LOG_KEY, gymCheers } from "@/lib/gymCheers";
import { localDate } from "@/lib/gymScreen";
import { isQuietHour } from "@/lib/kioskPopups";
import { watchSpeechChoice } from "@/lib/deviceSpeech";
import { kioskCheerSets, kioskSpeechStyle } from "@/lib/kioskSpeechStyle";
import { GYM_SPEECH, KITCHEN_SPEECH, setSpeechRoutes } from "@/lib/kioskSpeechRoutes";

/**
 * The gym screen's voice (pages/WorkoutScreen.tsx, never the signed-in
 * app's preview): while it shows, speech goes through the gym's own routes,
 * in its own voice and style (lib/kioskSpeechRoutes.ts), and a kid finishing
 * their workout (`cheer()` on lib/kioskCheers.ts's bus, with their first name
 * and stars) is said by lib/gymCheers.ts's rules. Shows nothing.
 *
 * Unlike the kitchen's cheers, it doesn't wait behind an overlay: the gym's
 * own congratulations on the screen is what it speaks for.
 */
export function useGymCheers(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    setSpeechRoutes(GYM_SPEECH);
    // The gym's voice, style and today's hype sets, every minute.
    watchSpeechChoice();
    const cheers = gymCheers({
      now: () => Date.now(),
      today: () => localDate(),
      muted: () => isQuietHour(new Date()) || kioskAudioLocked(),
      busy: () => kioskMakingSound() || isQuietHour(new Date()) || kioskAudioLocked(),
      style: kioskSpeechStyle,
      sets: kioskCheerSets,
      readLog: () => window.localStorage.getItem(GYM_CHEER_LOG_KEY),
      writeLog: value => window.localStorage.setItem(GYM_CHEER_LOG_KEY, value),
      say: line => { void speak(line, "cheer").catch(() => undefined); },
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: handle => window.clearTimeout(handle as number),
    });
    const off = onCheer(event => cheers.add(event));
    return () => {
      off();
      cheers.stop();
      stopSpeaking("cheer");
      // Back to the kitchen's (the same browser may become the kitchen wall screen without a reload).
      setSpeechRoutes(KITCHEN_SPEECH);
    };
  }, [enabled]);
}

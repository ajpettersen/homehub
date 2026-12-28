import { useEffect } from "react";
import { kioskAudioLocked, kioskMakingSound, speak, stopSpeaking } from "@/lib/kioskAudio";
import { cheer, onCheer } from "@/lib/kioskCheers";
import { onKidFinished } from "@/lib/gymKids";
import { GYM_CHEER_LOG_KEY, finishCheerer, gymCheers } from "@/lib/gymCheers";
import { CHARACTER_OWNER, setCharacterVoice } from "@/lib/gymCharacters";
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
 * The moment is lib/gymKids.ts's onKidFinished (the server's justFinished,
 * once a day per kid and workout: a finished workout can't be undone), turned
 * into `cheer()` here. A finish heard twice the same day (a second listener, a
 * repeated answer) is cheered once.
 *
 * Unlike the kitchen's cheers, it doesn't wait behind an overlay: the gym's
 * own congratulations card (KioskGymCongrats, 3.5 s, silent) is up while the
 * line is said, 2.5 s after the finish.
 *
 * When a cartoon character comes by for a finish (lib/gymCharacters.ts), their
 * line is said in place of its cheer, in their own voice (the server knows
 * whose it is from the line), under the same rules and caps.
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
    const offFinished = onKidFinished(finishCheerer(() => localDate(), cheer));
    setCharacterVoice((appearance, onFirstSound) => {
      let over: Promise<void> | null = null;
      cheers.instead(appearance.who === "all" ? "all" : appearance.kid, () => {
        over = speak(appearance.text, CHARACTER_OWNER, onFirstSound, { role: appearance.speaker }).catch(() => undefined);
      });
      return over;
    });
    return () => {
      setCharacterVoice(null);
      offFinished();
      off();
      cheers.stop();
      stopSpeaking("cheer");
      stopSpeaking(CHARACTER_OWNER);
      // Back to the kitchen's (the same browser may become the kitchen wall screen without a reload).
      setSpeechRoutes(KITCHEN_SPEECH);
    };
  }, [enabled]);
}


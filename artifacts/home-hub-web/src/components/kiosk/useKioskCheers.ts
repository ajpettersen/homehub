import { useEffect, useRef } from "react";
import { kioskAudioLocked, kioskMakingSound, speak } from "@/lib/kioskAudio";
import { overlayUp } from "@/lib/kioskCelebrate";
import {
  CHEER_BATCH_MS, CHEER_WAIT_MS, cheerAllowed, cheerLine, cheerSaid, cheerTurn, onCheer, readCheerLog,
  type CheerEvent,
} from "@/lib/kioskCheers";
import { isQuietHour } from "@/lib/kioskPopups";
import { watchSpeechChoice } from "@/lib/deviceSpeech";
import { kioskCheerSets, kioskSpeechStyle } from "@/lib/kioskSpeechStyle";

const LOG_KEY = "homehub.kiosk.cheers";

/**
 * Says Homie's cheers (lib/kioskCheers.ts) on the paired wall screen, in
 * Homie's style (calm or hype, lib/kioskSpeechStyle.ts, which this starts
 * asking for). `talking` is true while Talk is open or listening. Shows nothing.
 */
export function useKioskCheers(enabled: boolean, today: string, talking: boolean) {
  const state = useRef({ today, talking });
  state.current = { today, talking };

  useEffect(() => {
    if (!enabled) return;
    // Homie's style (and the voice the server speaks in) for this paired screen, every minute.
    watchSpeechChoice();
    let batch: CheerEvent[] = [];
    let firstAt = 0;
    let timer: number | null = null;
    const busy = () => state.current.talking || overlayUp() || kioskMakingSound()
      || isQuietHour(new Date()) || kioskAudioLocked();
    const flush = () => {
      timer = null;
      const now = Date.now();
      if (busy()) {
        // Wait for the speech, timer or Talk to finish; a cheer much later is just odd.
        if (now - firstAt < CHEER_WAIT_MS) timer = window.setTimeout(flush, 500);
        else batch = [];
        return;
      }
      const events = batch;
      batch = [];
      let log = null;
      try { log = readCheerLog(window.localStorage.getItem(LOG_KEY)); } catch { /* none */ }
      const day = state.current.today;
      if (!events.length || !cheerAllowed(log, day, now)) return;
      // Openers (and in hype, the season's sets) take turns through the day.
      const turn = log && log.day === day ? log.count : 0;
      const { words, pick } = cheerTurn(kioskSpeechStyle(), kioskCheerSets(), turn);
      const line = cheerLine(events, pick, words);
      if (!line) return;
      try { window.localStorage.setItem(LOG_KEY, JSON.stringify(cheerSaid(log, day, now))); } catch { /* private mode */ }
      void speak(line, "cheer").catch(() => undefined);
    };
    const off = onCheer(event => {
      if (isQuietHour(new Date()) || kioskAudioLocked()) return;
      if (!batch.length) firstAt = Date.now();
      batch.push(event);
      if (timer === null) timer = window.setTimeout(flush, CHEER_BATCH_MS);
    });
    return () => { off(); if (timer !== null) window.clearTimeout(timer); };
  }, [enabled]);
}

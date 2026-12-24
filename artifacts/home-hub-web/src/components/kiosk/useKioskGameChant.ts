import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { kioskAudioLocked, kioskMakingSound, playClaps, speak, stopClaps, stopSpeaking } from "@/lib/kioskAudio";
import { overlayUp } from "@/lib/kioskCelebrate";
import { isQuietHour, type PopupItem } from "@/lib/kioskPopups";
import {
  CHANT_LEAD_MS, GAME_CHANT_KEY, chantGame, chantKey, chantLine, chantMemoryAfter, chantSaid, chantWindow, chantedLately, gamePopup,
  readChantMemory, type ChantMemory,
} from "@/lib/kioskGameChant";
import { kioskCameraOpen } from "./KioskCameraView";

/** Who the chant's line belongs to in the speech queue, so closing the pop-up stops only it. */
const OWNER = "chant";
/** While something else is going on, look again this often (the chant waits, inside its five minutes). */
const RETRY_MS = 1_000;
/** While it runs, a camera view or a full-screen overlay (the bus countdown) coming up stops it within this long. */
const WATCH_MS = 1_000;

function readMemory(): ChantMemory {
  try {
    return readChantMemory(window.localStorage.getItem(GAME_CHANT_KEY));
  } catch {
    return readChantMemory(null);
  }
}

function writeMemory(memory: ChantMemory): void {
  try { window.localStorage.setItem(GAME_CHANT_KEY, JSON.stringify(memory)); } catch { /* private mode: this page only */ }
}

/**
 * The game-time chant (lib/kioskGameChant.ts) on the paired wall screen.
 * `game` is summary.game; `busy` is true while Talk is open, a timer rings,
 * cooking or a PIN pad is up (it also waits behind any `data-kiosk-overlay`,
 * a camera, the screen's own sound, quiet hours and locked sound). Returns
 * the pop-up to show, from the moment the chant starts until the game does,
 * and `stop` for when someone closes it.
 */
export function useKioskGameChant(game: unknown, enabled: boolean, busy: boolean): { popup: PopupItem | null; stop: () => void } {
  const raw = game as { teamShort?: unknown; sport?: unknown; startsAt?: unknown } | null | undefined;
  const parsed = useMemo(
    () => chantGame(raw ? { teamShort: raw.teamShort, sport: raw.sport, startsAt: raw.startsAt } : null),
    [raw?.teamShort, raw?.sport, raw?.startsAt], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const item = useMemo(() => (parsed ? gamePopup(parsed) : null), [parsed]);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  /** The game whose chant has started (here, or before a reload): its pop-up shows until the start. */
  const [started, setStarted] = useState<string | null>(null);
  const [, setTick] = useState(0);
  /** Bumped to stop a chant under way (closed, or something else started). */
  const run = useRef(0);

  const stop = useCallback(() => {
    run.current++;
    stopClaps();
    stopSpeaking(OWNER);
  }, []);

  // Talk, a ringing timer, cooking or a PIN pad starting mid-chant: it stops there (no closing claps).
  useEffect(() => { if (busy) stop(); }, [busy, stop]);

  useEffect(() => {
    if (!enabled || !parsed) return;
    let timer: number | null = null;
    let cancelled = false;
    const later = (ms: number) => { timer = window.setTimeout(look, Math.max(50, Math.min(ms, 2 ** 31 - 1))); };
    const waiting = () => busyRef.current || overlayUp() || kioskCameraOpen() || kioskMakingSound()
      || isQuietHour(new Date()) || kioskAudioLocked() || document.visibilityState === "hidden";
    function look() {
      timer = null;
      if (cancelled) return;
      const now = Date.now();
      const phase = chantWindow(parsed!, now);
      // Over: draw once more, so the pop-up goes as the game starts.
      if (phase === "over") { setTick(n => n + 1); return; }
      const memory = readMemory();
      if (chantSaid(memory, parsed!)) {
        setStarted(chantKey(parsed!));
        later(parsed!.at - now + 50);
        return;
      }
      if (phase === "before") { later(parsed!.at - CHANT_LEAD_MS - now + 50); return; }
      // The same team chanted in the last two hours, or three chants today already: none for this one.
      if (chantedLately(memory, parsed!, now)) { later(parsed!.at - now + 50); return; }
      if (waiting()) { later(RETRY_MS); return; }
      // Remembered before any sound, so a reload mid-chant never says it twice.
      writeMemory(chantMemoryAfter(memory, parsed!, now));
      setStarted(chantKey(parsed!));
      const token = ++run.current;
      // Talk, a ringing timer, cooking or a PIN pad stop it through `busy`; a camera or the bus countdown here.
      const watch = window.setInterval(() => {
        if (run.current !== token) window.clearInterval(watch);
        else if (overlayUp() || kioskCameraOpen()) stop();
      }, WATCH_MS);
      void chant(chantLine(parsed!, now, memory.turn), () => run.current !== token || busyRef.current || overlayUp() || kioskCameraOpen())
        .finally(() => window.clearInterval(watch));
      later(parsed!.at - now + 50);
    }
    look();
    return () => { cancelled = true; if (timer !== null) window.clearTimeout(timer); };
  }, [enabled, parsed, stop]);

  const popup = enabled && parsed && item && started === item.key && Date.now() < parsed.at ? item : null;
  return { popup, stop };
}

/** Claps, the line (asked for while the claps play), claps again unless it was stopped. */
async function chant(line: string, stopped: () => boolean): Promise<void> {
  const claps = playClaps();
  await speak(line, OWNER, undefined, { prefetch: true, after: claps });
  if (stopped()) return;
  await playClaps();
}

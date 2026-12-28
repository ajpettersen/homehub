import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { kioskAudioLocked, kioskMakingSound, playClaps, speak, stopClaps, stopSpeaking } from "@/lib/kioskAudio";
import { overlayUp } from "@/lib/kioskCelebrate";
import { isQuietHour, type PopupItem } from "@/lib/kioskPopups";
import {
  CHANT_LEAD_MS, GAME_CHANT_KEY, chantGame, chantKey, chantLine, chantMemoryAfter, chantSaid, chantWindow, chantedLately,
  readChantMemory, type ChantMemory,
} from "@/lib/kioskGameChant";
import {
  HYPE_LEAD_MS, arrivedLately, hypeArrived, hypeLostItsGame, hypeMemoryAfterArrival, hypePopup, hypeQuietsChant, hypeWindow, hypedThisGame,
} from "@/lib/kioskGameHype";
import { HYPE_SAMPLE, hypeSampleOpen, samplePopup } from "@/lib/kioskHypeSample";
import { kioskCameraOpen } from "./KioskCameraView";
import { gameHypePlaying, hypePlaysLeftNow, publishGameHype, readHypeMemoryNow, stopGameHype, useGameHype, writeHypeMemory } from "./kioskGameHypePlayer";

/** Who the chant's line belongs to in the speech queue, so closing the pop-up stops only it. */
const OWNER = "chant";
/** While something else is going on, look again this often (the pop-up and the chant wait, inside their windows). */
const RETRY_MS = 1_000;
/** While it runs, a camera view or a full-screen overlay (the bus countdown) stops it within this long. */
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
 * The game pop-up, its hype button (lib/kioskGameHype.ts) and the game-time
 * chant (lib/kioskGameChant.ts) on the paired wall screen. `game` is
 * summary.game; `busy` is true while Talk is open, a timer rings, cooking or
 * a PIN pad is up.
 *
 * The pop-up arrives fifteen minutes before the start, once per game, by the
 * chant's guard (never twice for a team within two hours, at most three a
 * day), and waits for a quiet moment: never over Talk, a ringing timer,
 * cooking, a PIN pad, any `data-kiosk-overlay`, a camera or the screen's own
 * sound, never 10 PM–6 AM, only while the page shows. It stays until the
 * start, or while a hype it started still plays, until the summary drops the
 * game (the server sends only games still ahead), which stops the hype too;
 * closed, Home's pill brings it back. Five minutes before the start the chant
 * plays once (only when sound works), unless a hype played for this game or
 * in the last ten minutes. Returns the pop-up to show and `stop` (the pop-up's
 * X, and anything that makes the screen busy): it stops the chant and the
 * hype.
 */
export function useKioskGameChant(game: unknown, enabled: boolean, busy: boolean): { popup: PopupItem | null; stop: () => void } {
  const raw = game as { teamShort?: unknown; sport?: unknown; startsAt?: unknown; skol?: unknown; show?: unknown } | null | undefined;
  // The lines as one string: each minute's summary brings a new array of the same show.
  const show = raw?.show ? JSON.stringify(raw.show) : "";
  const parsed = useMemo(
    () => chantGame(raw ? { teamShort: raw.teamShort, sport: raw.sport, startsAt: raw.startsAt, skol: raw.skol, show: show ? JSON.parse(show) : undefined } : null),
    [raw?.teamShort, raw?.sport, raw?.startsAt, raw?.skol, show], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const item = useMemo(() => (parsed ? hypePopup(parsed) : null), [parsed]);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  /** The game whose pop-up has arrived (here, or before a reload): it shows until the start. */
  const [arrived, setArrived] = useState<string | null>(null);
  const [, setTick] = useState(0);
  /** Bumped to stop a chant under way (closed, or something else started). */
  const run = useRef(0);
  const hype = useGameHype();

  const stop = useCallback(() => {
    run.current++;
    stopClaps();
    stopSpeaking(OWNER);
    stopGameHype();
  }, []);

  // Talk, a ringing timer, cooking or a PIN pad starting mid-chant or mid-hype: it stops there (no closing claps).
  useEffect(() => { if (busy) stop(); }, [busy, stop]);

  // Up from its arrival until the start; a hype started before the start keeps it up (with its Stop) until it ends
  // or the game leaves the summary (below). (useGameHype draws this again when the hype ends.)
  const playingHere = !!item && hype.playing === item.key;
  const upNow = !!(enabled && parsed && item && arrived === item.key && (Date.now() < parsed.at || playingHere));
  const shown = upNow && Date.now() < parsed!.at ? parsed : null;
  // The button and Home's pill read the game from here (kioskGameHypePlayer.ts).
  // The one-day sample (lib/kioskHypeSample.ts) stands in only while no real game's pop-up is up or due.
  const sampleKey = chantKey(HYPE_SAMPLE);
  const samplePlaying = hype.playing === sampleKey;
  const sample = enabled && !upNow && !(parsed && hypeWindow(parsed, Date.now()) === "open") && hypeSampleOpen(Date.now())
    && (samplePlaying || hypePlaysLeftNow(HYPE_SAMPLE) > 0) ? HYPE_SAMPLE : null;
  const offered = shown ?? sample;
  useEffect(() => { publishGameHype(offered, busy); }, [offered, busy]);
  // Its game gone from the summary (started: the server sends only games ahead, read every minute; moved; the Sports
  // switch off) takes the pop-up, its Stop and Home's pill with it, so the hype stops too (security review of #301).
  const playingFor = samplePlaying ? (sample ? sampleKey : null) : item?.key ?? null;
  useEffect(() => { if (hypeLostItsGame(hype.playing, playingFor, enabled)) stopGameHype(); }, [hype.playing, playingFor, enabled]);
  // Leaving the wall screen: nothing keeps playing, and no button is left behind.
  useEffect(() => () => { stop(); publishGameHype(null, false); }, [stop]);

  useEffect(() => {
    if (!enabled || !parsed) return;
    let timer: number | null = null;
    let cancelled = false;
    const later = (ms: number) => { timer = window.setTimeout(look, Math.max(50, Math.min(ms, 2 ** 31 - 1))); };
    const somethingElse = () => busyRef.current || overlayUp() || kioskCameraOpen() || kioskMakingSound()
      || isQuietHour(new Date()) || document.visibilityState === "hidden";
    function look() {
      timer = null;
      if (cancelled) return;
      const now = Date.now();
      // Over: draw once more, so the pop-up goes as the game starts.
      if (now >= parsed!.at) { setTick(n => n + 1); return; }
      const hypeMemory = readHypeMemoryNow();
      if (!hypeArrived(hypeMemory, parsed!)) {
        if (hypeWindow(parsed!, now) === "before") { later(parsed!.at - HYPE_LEAD_MS - now + 50); return; }
        // The same team in the last two hours, or three games today already: no pop-up, button, pill or chant for this one.
        if (arrivedLately(hypeMemory, parsed!, now)) { later(parsed!.at - now + 50); return; }
        if (somethingElse()) { later(RETRY_MS); return; }
        // Remembered as it arrives, so a reload shows it again but never counts it twice.
        writeHypeMemory(hypeMemoryAfterArrival(hypeMemory, parsed!, now));
      }
      setArrived(chantKey(parsed!));

      // The chant, five minutes before.
      const memory = readMemory();
      if (chantSaid(memory, parsed!)) { later(parsed!.at - now + 50); return; }
      if (chantWindow(parsed!, now) === "before") { later(parsed!.at - CHANT_LEAD_MS - now + 50); return; }
      if (chantedLately(memory, parsed!, now)) { later(parsed!.at - now + 50); return; }
      // A hype for this game (any time before): no chant. Another game's hype in the last ten minutes: not yet.
      const hyped = readHypeMemoryNow();
      if (hypeQuietsChant(hyped, parsed!, now)) { later(hypedThisGame(hyped, parsed!) ? parsed!.at - now + 50 : RETRY_MS); return; }
      if (somethingElse() || kioskAudioLocked()) { later(RETRY_MS); return; }
      // Remembered before any sound, so a reload mid-chant never says it twice.
      writeMemory(chantMemoryAfter(memory, parsed!, now));
      const token = ++run.current;
      // Talk, a ringing timer, cooking or a PIN pad stop it through `busy`; a camera or the bus countdown here.
      const watch = window.setInterval(() => {
        if (run.current !== token) window.clearInterval(watch);
        else if (overlayUp() || kioskCameraOpen()) stop();
      }, WATCH_MS);
      // A hype started meanwhile stops the chant's line; it adds no claps after it.
      void chant(chantLine(parsed!, now, memory.turn), () => run.current !== token || busyRef.current || overlayUp() || kioskCameraOpen() || gameHypePlaying())
        .finally(() => window.clearInterval(watch));
      later(parsed!.at - now + 50);
    }
    look();
    return () => { cancelled = true; if (timer !== null) window.clearTimeout(timer); };
  }, [enabled, parsed, stop]);

  const sampleItem = useMemo(() => (sample ? samplePopup(sampleKey, samplePlaying) : null), [sample, sampleKey, samplePlaying]);
  return { popup: upNow ? item : sampleItem, stop };
}

/** Claps, the line (asked for while the claps play), claps again unless it was stopped. */
async function chant(line: string, stopped: () => boolean): Promise<void> {
  const claps = playClaps();
  await speak(line, OWNER, undefined, { prefetch: true, after: claps });
  if (stopped()) return;
  await playClaps();
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { kioskAudioLocked, kioskMakingSound, playClaps, speak, stopClaps, stopSpeaking } from "@/lib/kioskAudio";
import { overlayUp } from "@/lib/kioskCelebrate";
import { isQuietHour, type PopupItem } from "@/lib/kioskPopups";
import {
  CHANT_LEAD_MS, GAME_CHANT_KEY, chantGame, chantKey, chantLine, chantMemoryAfter, chantSaid, chantWindow, chantedLately,
  readChantMemory, showEnd, type ChantGame, type ChantMemory,
} from "@/lib/kioskGameChant";
import {
  arrivedLately, hypeArrived, hypeLostItsGame, hypeMemoryAfterArrival, hypeOpens, hypePopup, hypeQuietsChant, hypeWindow, hypedThisGame,
} from "@/lib/kioskGameHype";
import { HYPE_SAMPLE, hypeSampleOpen, samplePopup } from "@/lib/kioskHypeSample";
import { newsPopup } from "@/lib/kioskNewsShow";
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
 * in the last ten minutes. A game whose show opens early (`early`, a late
 * game's 6:45) has the pop-up for that time instead, and nothing at its start. Returns the pop-ups to show and `stop` (a pop-up's
 * X, and anything that makes the screen busy): it stops the chant and the
 * hype.
 *
 * `news` is the family news while it's on offer (useKioskNews.ts), else null.
 * It takes the card and the player only while no real game's pop-up is up or
 * due, like the one-day sample; with both, there are two cards, the news
 * first, and starting one ends the other.
 */
export function useKioskGameChant(game: unknown, enabled: boolean, busy: boolean, news: ChantGame | null = null): { popups: readonly PopupItem[]; stop: (popupKey?: string) => void } {
  const raw = game as { teamShort?: unknown; sport?: unknown; startsAt?: unknown; showAt?: unknown; showUntil?: unknown; skol?: unknown; show?: unknown } | null | undefined;
  // The lines as one string: each minute's summary brings a new array of the same show.
  const show = raw?.show ? JSON.stringify(raw.show) : "";
  const parsed = useMemo(
    () => chantGame(raw ? { teamShort: raw.teamShort, sport: raw.sport, startsAt: raw.startsAt, showAt: raw.showAt, showUntil: raw.showUntil, skol: raw.skol, show: show ? JSON.parse(show) : undefined } : null),
    [raw?.teamShort, raw?.sport, raw?.startsAt, raw?.showAt, raw?.showUntil, raw?.skol, show], // eslint-disable-line react-hooks/exhaustive-deps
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
  const playingNow = useRef(hype.playing);
  playingNow.current = hype.playing;

  const stop = useCallback((popupKey?: string) => {
    // The other card's X doesn't end the show that's playing.
    if (popupKey && playingNow.current !== null && playingNow.current !== popupKey) return;
    run.current++;
    stopClaps();
    stopSpeaking(OWNER);
    stopGameHype();
  }, []);

  // Talk, a ringing timer, cooking or a PIN pad starting mid-chant or mid-hype: it stops there (no closing claps).
  useEffect(() => { if (busy) stop(); }, [busy, stop]);

  // Up from its arrival until the start, or an early show's end (showEnd); a hype started before the start keeps it up (with its Stop) until it ends
  // or the game leaves the summary (below). (useGameHype draws this again when the hype ends.)
  const playingHere = !!item && hype.playing === item.key;
  const upNow = !!(enabled && parsed && item && arrived === item.key && (Date.now() < showEnd(parsed) || playingHere));
  const shown = upNow && Date.now() < showEnd(parsed!) ? parsed : null;
  // The button and Home's pill read the game from here (kioskGameHypePlayer.ts).
  // The family news and the one-day sample (lib/kioskHypeSample.ts) stand in only while no real game's pop-up is up or
  // due; one that's playing finishes first (the game's pop-up waits for it, somethingElse below).
  const gameDue = upNow || !!(parsed && hypeWindow(parsed, Date.now()) === "open");
  const standsIn = (show: ChantGame | null) => (enabled && show && (hype.playing === chantKey(show) ? !upNow : !gameDue && hypePlaysLeftNow(show) > 0) ? show : null);
  const newsNow = standsIn(news);
  const sampleNow = standsIn(hypeSampleOpen(Date.now()) ? HYPE_SAMPLE : null);
  const offered = shown ?? newsNow ?? sampleNow;
  const also = !shown && newsNow ? sampleNow : null;
  useEffect(() => { publishGameHype(offered, busy, also); }, [offered, busy, also]);
  // Its game gone from the summary (started: the server sends only games ahead, read every minute; moved; the Sports
  // switch off) takes the pop-up, its Stop and Home's pill with it, so the hype stops too (security review of #301).
  const playingFor = [newsNow, sampleNow].map(show => show && chantKey(show)).find(key => key !== null && key === hype.playing) ?? item?.key ?? null;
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
      // Over: draw once more, so the pop-up goes as the game starts (or as an early show's time ends: nothing after that).
      const end = showEnd(parsed!);
      if (now >= end) { setTick(n => n + 1); return; }
      const hypeMemory = readHypeMemoryNow();
      if (!hypeArrived(hypeMemory, parsed!)) {
        if (hypeWindow(parsed!, now) === "before") { later(hypeOpens(parsed!) - now + 50); return; }
        // The same team in the last two hours, or three games today already: no pop-up, button, pill or chant for this one.
        if (arrivedLately(hypeMemory, parsed!, now)) { later(end - now + 50); return; }
        if (somethingElse()) { later(RETRY_MS); return; }
        // Remembered as it arrives, so a reload shows it again but never counts it twice.
        writeHypeMemory(hypeMemoryAfterArrival(hypeMemory, parsed!, now));
      }
      setArrived(chantKey(parsed!));

      // An early show has no chant: its pop-up was all of it, and the start passes quietly.
      if (chantWindow(parsed!, now) === "over") { later(end - now + 50); return; }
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

  const newsDay = newsNow?.news;
  const newsPlaying = !!newsNow && hype.playing === chantKey(newsNow);
  const sampleKey = sampleNow && chantKey(sampleNow);
  const samplePlaying = sampleKey !== null && hype.playing === sampleKey;
  const popups = useMemo(() => (upNow && item ? [item] : [...(newsDay ? [newsPopup(newsDay, newsPlaying)] : []), ...(sampleKey ? [samplePopup(sampleKey, samplePlaying)] : [])]),
    [upNow, item, newsDay, newsPlaying, sampleKey, samplePlaying]);
  return { popups, stop };
}

/** Claps, the line (asked for while the claps play), claps again unless it was stopped. */
async function chant(line: string, stopped: () => boolean): Promise<void> {
  const claps = playClaps();
  await speak(line, OWNER, undefined, { prefetch: true, after: claps });
  if (stopped()) return;
  await playClaps();
}

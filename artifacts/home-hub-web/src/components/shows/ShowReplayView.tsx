import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Pause, Play } from "lucide-react";
import KioskGameStageView from "@/components/kiosk/KioskGameStageView";
import { fontForBox } from "@/lib/kioskClockFonts";
import type { GameStage } from "@/lib/kioskGameStage";
import { clockLength, replayLength, sameStage, showTitle, stageAt, type ShowReplay } from "@/lib/showReplay";
import { openReplay, type ReplayPlayer } from "@/lib/showReplayPlayer";

/** The stage looks where the show is this often; a moving bar needs no more. */
const LOOK_MS = 100;

/**
 * A saved show on the kitchen's own cartoon stage, filling the window, with
 * play, pause and a bar to move along (the signed-in replay, pages/ShowReplay.tsx,
 * and a shared show's page, src/watch.tsx). `extra`: one more button.
 */
export function ShowReplayView({ show, sound, extra }: { show: ShowReplay; sound: ArrayBuffer | null; extra?: ReactNode }) {
  const [stage, setStage] = useState<GameStage>(() => stageAt(show, 0));
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [trouble, setTrouble] = useState(false);
  const player = useRef<ReplayPlayer | null>(null);
  const opening = useRef<Promise<ReplayPlayer> | null>(null);
  const [ready, setReady] = useState(false);
  const length = useMemo(() => replayLength(show), [show]);

  // Its drums and horns are made while someone looks at the Play button.
  useEffect(() => {
    if (!sound) return;
    let gone = false;
    const mine = openReplay(show, sound);
    opening.current = mine;
    mine.then(
      open => { if (gone) return open.close(); player.current = open; setReady(true); },
      () => { if (!gone) setTrouble(true); },
    );
    return () => { gone = true; player.current?.close(); player.current = null; opening.current = null; setReady(false); };
  }, [show, sound]);

  const look = useCallback(() => {
    const now = player.current?.at() ?? 0;
    setAt(now);
    setStage(old => { const next = stageAt(show, now); return sameStage(old, next) ? old : next; });
  }, [show]);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      look();
      if (player.current && player.current.at() >= length) { player.current.pause(); setPlaying(false); }
    }, LOOK_MS);
    return () => window.clearInterval(timer);
  }, [playing, look, length]);

  const pause = useCallback(() => { player.current?.pause(); setPlaying(false); look(); }, [look]);
  // Off to another app: it waits.
  useEffect(() => {
    const onHide = () => { if (document.hidden) pause(); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [pause]);
  const toggle = () => {
    const open = player.current;
    if (!open) return;
    if (open.playing()) return pause();
    void open.play().then(() => { setPlaying(true); look(); }, () => setTrouble(true));
  };
  const level = useCallback(() => player.current?.level() ?? null, []);
  // Paused or not begun: nobody's talking.
  const shown = useMemo(() => (playing ? stage : { ...stage, talking: false }), [playing, stage]);

  return (
    <div data-kiosk-lettering="" style={fontForBox(show.font) as CSSProperties} data-testid="show-replay">
      <KioskGameStageView stage={shown} familyName={show.familyName} onStop={pause} leaveMs={0} level={level} controls={
        <div className="flex shrink-0 flex-col gap-1">
          {trouble && <p role="alert" className="text-sm font-semibold">The sound can't play in this browser.</p>}
          <div className="flex items-center gap-3">
            <button type="button" onClick={toggle} disabled={!ready} aria-label={playing ? "Pause" : "Play"}
              className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-white text-black active:opacity-80 disabled:opacity-60">
              {playing ? <Pause className="h-7 w-7 fill-current" aria-hidden /> : <Play className="ml-1 h-7 w-7 fill-current" aria-hidden />}
            </button>
            <input type="range" min={0} max={Math.round(length)} step={500} value={Math.round(at)} disabled={!ready} aria-label={`Where in the ${showTitle(show).toLowerCase()}`} aria-valuetext={`${clockLength(at)} of ${clockLength(length)}`}
              onChange={event => { player.current?.move(Number(event.target.value)); look(); }}
              className="h-11 min-w-0 flex-1 accent-white" />
            <span className="shrink-0 text-base font-semibold tabular-nums">{clockLength(at)} / {clockLength(length)}</span>
            {extra}
          </div>
        </div>
      } />
    </div>
  );
}

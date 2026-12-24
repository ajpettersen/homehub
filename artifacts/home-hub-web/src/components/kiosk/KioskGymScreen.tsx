// The gym screen (a paired screen whose role is "workout"): the kitchen wall
// screen's look with two tabs. Workouts shows what's dated today for the
// screen's people; Music is the kitchen's own Music tab, playing only in this
// screen's room (Settings → Wall screen → Screens). With an unlock PIN set,
// the PIN guards only the workouts; music is open to anyone at the screen.
// Ten minutes untouched, the workouts lock again and the screen rests on a
// big clock (with the music tile while music is on); a tap wakes it to the
// workouts when there are some today and they're open, else to Music.
//
// pages/WorkoutScreen.tsx feeds it from /api/kiosk/*; the signed-in preview
// (pages/GymPreview.tsx) feeds it from the app's own routes, with nothing
// sent anywhere. Either way this file is the screen.

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Dumbbell, Loader2, Lock, Music } from "lucide-react";
import { kioskIsDark } from "@/lib/kioskTheme";
import { photoGlassVars } from "@/lib/kioskGlass";
import { unlockKioskAudio } from "@/lib/kioskAudio";
import { restDue, wakeTab, type GymLook, type GymTab, type GymToday, type GymWorkout } from "@/lib/gymScreen";
import { Backdrop, backdropIsPhoto } from "./KioskBackdrop";
import { KioskGymLock } from "./KioskGymLock";
import { KioskGymRest } from "./KioskGymRest";
import { KioskGymWorkouts } from "./KioskGymWorkouts";
import { ExitContext } from "./KioskHoldToExit";
import { GLASS, useNow, useScreenShape } from "./kioskLayout";
import { KioskModeBar } from "./KioskModeBar";
import { MusicTab, useQuickMusic, type MusicSource } from "./KioskMusic";
import { KIOSK_NAV, KIOSK_TEXT } from "./kioskSizes";
import { KioskTabBar, tabButtonClass, type KioskTabItem } from "./KioskTabBar";
import { KioskTabBoundary } from "./KioskTabBoundary";
import { TopBar } from "./KioskTopBar";
import type { KioskSummary } from "./kioskTypes";

const TABS: Array<KioskTabItem<GymTab>> = [
  { id: "workouts", label: "Workouts", Icon: Dumbbell },
  { id: "music", label: "Music", Icon: Music },
];
/** How often the screen checks whether it's time to rest. */
const REST_CHECK_MS = 15_000;
/**
 * A window shorter than this while a text box has the focus has the on-screen keyboard up: typing a search on the
 * 8" tablet in landscape leaves about 300 px (533 without it).
 */
const KEYBOARD_UP_MAX_H = 420;

export interface GymScreenState {
  look: GymLook;
  /** A parent set an unlock PIN for this screen. */
  pinSet: boolean;
  /** The workouts are locked (a PIN is set and it wasn't typed in the last ten minutes). */
  locked: boolean;
  /** Today's workouts, once loaded and while open. */
  today: GymToday | null;
  /** Why they couldn't be loaded, when there's nothing to show. */
  problem: string | null;
}

export function KioskGymScreen({ state, music, photoPath, preview = false, startResting = false, onUnlock, onLock, onToggle, onTouch, onRest }: {
  state: GymScreenState;
  /** Where Music reads and sends: the gym routes, or the preview's sample. */
  music: MusicSource;
  /** Where the background photo comes from. */
  photoPath: string;
  preview?: boolean;
  /** Open on the resting clock (the preview's "Resting"). */
  startResting?: boolean;
  /** Resolves to null once the workouts are open, else what to say. */
  onUnlock: (pin: string) => Promise<string | null>;
  onLock: () => void;
  onToggle: (workout: GymWorkout, done: boolean) => Promise<string | null>;
  /** Any touch: keeps the workouts open (the server's ten minutes start again). */
  onTouch: () => void;
  /** The screen went to rest: lock the workouts now if there's a PIN. */
  onRest: () => void;
}) {
  const shape = useScreenShape();
  // Holding the clock leaves, only where the page offers it (a browser signed in to HomeHub).
  const canExit = useContext(ExitContext) !== undefined;
  const [tab, setTab] = useState<GymTab>("workouts");
  // Tapping the tab you're on draws it again from the top (its pager back to the first page), like the kitchen.
  const [tabReset, setTabReset] = useState(0);
  const [resting, setResting] = useState(startResting);
  const lastTouch = useRef(Date.now());
  const isDark = useDark(state.look);
  const keyboardUp = useKeyboardUp();
  const quickMusic = useQuickMusic(resting, music);
  const workoutsToday = state.today?.workouts.length ?? 0;

  const rest = useCallback(() => {
    setResting(true);
    onRest();
  }, [onRest]);
  useEffect(() => {
    if (resting) return;
    const check = () => { if (restDue(lastTouch.current, Date.now())) rest(); };
    const timer = window.setInterval(check, REST_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [resting, rest]);

  const wake = () => {
    lastTouch.current = Date.now();
    setResting(false);
    setTab(wakeTab({ locked: state.locked, workoutsToday }));
    setTabReset(count => count + 1);
  };
  const openMusic = () => {
    lastTouch.current = Date.now();
    setResting(false);
    setTab("music");
  };
  const pick = (next: GymTab) => {
    if (next === tab) setTabReset(count => count + 1);
    setTab(next);
  };
  const touch = () => {
    lastTouch.current = Date.now();
    if (!resting) onTouch();
  };

  const lockButton = state.pinSet && !state.locked ? (
    <button type="button" onClick={() => { onLock(); setTab("workouts"); }} aria-label="Lock the workouts"
      className={tabButtonClass(false, shape.compact)}>
      <Lock className={KIOSK_NAV.icon[shape.compact ? "compact" : "normal"]} />
      <span className={`max-w-full whitespace-nowrap px-0.5 ${KIOSK_NAV.label}`}>Lock</span>
    </button>
  ) : undefined;

  return (
    <div
      data-kiosk-root
      data-testid="workout-screen"
      className={`relative isolate flex h-[100dvh] select-none flex-col overflow-hidden pt-[env(safe-area-inset-top)] text-foreground ${isDark ? "dark" : ""}`}
      style={backdropIsPhoto(backdropSummary(state.look)) ? photoGlassVars() as React.CSSProperties : undefined}
      onPointerDown={() => { touch(); unlockKioskAudio(); }}
      onKeyDown={touch}
    >
      {/* Still: nothing under the frosted cards moves while the screen waits (a small tablet's GPU). */}
      <Backdrop summary={backdropSummary(state.look)} isDay={!isDark} calm now={new Date()} photoPath={photoPath} still />
      {resting ? (
        <KioskGymRest music={quickMusic} compact={shape.compact} onWake={wake} onOpenMusic={openMusic} />
      ) : (
        <>
          {/* The label sits at the clock's right end, not the top centre, where a short screen's date runs under it.
              With the keyboard up the clock and the tab bar step aside, so Music keeps rows of results above the keys
              (any tap on a button there closes the keyboard, and they come back). */}
          {!keyboardUp && <GymClock compact={shape.compact} trailing={<div className="shrink-0"><KioskModeBar exitHint={canExit} inHero="inline" /></div>} />}
          <main className={`min-h-0 flex-1 overflow-hidden px-4 pb-3 ${keyboardUp ? "pt-3" : ""}`}>
            <KioskTabBoundary key={`${tab}:${tabReset}`} glass={GLASS}>
              {tab === "workouts" && (
                state.locked
                  ? <KioskGymLock onUnlock={onUnlock} wide={shape.wide} compact={shape.compact} preview={preview} />
                  : state.today
                    ? <KioskGymWorkouts workouts={state.today.workouts} people={state.today.people} compact={shape.compact} onToggle={onToggle} />
                    : <Waiting problem={state.problem} />
              )}
              {tab === "music" && <MusicTab source={music} />}
            </KioskTabBoundary>
          </main>
          {!keyboardUp && <KioskTabBar tabs={TABS} active={tab} onPick={pick} compact={shape.compact} trailing={lockButton} />}
        </>
      )}
    </div>
  );
}

/** Backdrop takes a summary; the gym's look carries the same three fields. */
function backdropSummary(look: GymLook): Pick<KioskSummary, "background" | "photoVersion" | "theme"> {
  return { background: (look.background ?? undefined) as KioskSummary["background"], photoVersion: look.photoVersion, theme: look.theme ?? undefined };
}
/** The slim clock and date, with its own minute tick so nothing else is drawn again. */
function GymClock({ compact, trailing }: { compact: boolean; trailing: React.ReactNode }) {
  const now = useNow(15_000);
  return <TopBar now={now} size={compact ? "compact" : "normal"} trailing={trailing} />;
}

/** True while a text box has the focus in a short window: an on-screen keyboard is up (it makes the window shorter). */
function useKeyboardUp(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    let frame = 0;
    const check = () => {
      const active = document.activeElement;
      const typing = active instanceof HTMLTextAreaElement
        || (active instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file"].includes(active.type))
        || (active instanceof HTMLElement && active.isContentEditable);
      setUp(typing && window.innerHeight < KEYBOARD_UP_MAX_H);
    };
    // Focus has moved on only after focusout: look again a frame later.
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(check); };
    check();
    window.addEventListener("resize", later);
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", later);
      document.removeEventListener("focusin", later);
      document.removeEventListener("focusout", later);
    };
  }, []);
  return up;
}

/** Light or dark for the household's rule, checked once a minute; the screen is drawn again only when it flips. */
function useDark(look: GymLook): boolean {
  const read = useCallback(() => kioskIsDark(look.display, new Date(), null), [look.display]);
  const [dark, setDark] = useState(read);
  useEffect(() => {
    setDark(read());
    const timer = window.setInterval(() => setDark(read()), 60_000);
    return () => window.clearInterval(timer);
  }, [read]);
  return dark;
}

function Waiting({ problem }: { problem: string | null }) {
  return (
    <div className="flex h-full items-center justify-center">
      <p role={problem ? "alert" : undefined} className={`flex items-center gap-3 rounded-[1.75rem] px-6 py-4 ${KIOSK_TEXT.body} ${GLASS} ${problem ? "text-destructive" : "text-muted-foreground"}`}>
        {!problem && <Loader2 className="h-6 w-6 animate-spin" aria-hidden />}
        {problem ?? "Getting today's workouts…"}
      </p>
    </div>
  );
}

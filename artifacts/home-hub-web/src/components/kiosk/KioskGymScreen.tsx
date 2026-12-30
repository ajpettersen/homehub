// The gym screen (a paired screen whose role is "workout"): the kitchen wall
// screen's look with a tab for each kind of workout dated today for the
// screen's people, Workout and Run (AJ, 2026-12-24: "tabs to switch between
// workout and run"), each a part at a time with the kids beside it
// (KioskGymWorkouts.tsx), then Music, the kitchen's own Music tab, playing only in this screen's room
// (Settings → Wall screen → Screens). While the workouts are locked, loading
// or there are none today, one Workouts tab stands for them. With an unlock
// PIN set, the PIN guards only the workouts; music is open to anyone at the
// screen. There's no clock bar (AJ, 2026-12-24: "remove the time and date at
// the top, we have a clock down there"): the cards start at the top. Ten
// minutes untouched (never from 6 to 10 AM Central, lib/gymHours.ts), the workouts lock again and the screen rests on a big
// date and the weather now (with the music tile while music is on); a tap wakes it to
// Workout whenever anyone has a workout on it today, else Run, else Music
// (wakeTab). Leaving (only on a browser signed in to HomeHub) is the Exit
// button in the tab bar, or holding the date on the resting screen.
//
// The kids' workouts (Kids → Routines → Shows on: Gym screen) are cards on
// Workout after the parents', done in sets, and open while the parents' are
// locked: then a compact locked card stands for the parents' and opens the
// keypad over the screen. A kid finishing gets their stars and a short
// "Great job!" (KioskGymCelebrations, mounted once here). An exercise that
// keeps score has a chip; it opens the number pad (KioskGymNumberPad) for
// that kid's score, then a line with Undo for 15 s, or "New best!".
//
// pages/WorkoutScreen.tsx feeds it from /api/kiosk/*; the signed-in preview
// (pages/GymPreview.tsx) feeds it from the app's own routes, with nothing
// sent anywhere. Either way this file is the screen.

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Dumbbell, LogOut, Loader2, Lock, Music, X } from "lucide-react";
import { kioskIsDark } from "@/lib/kioskTheme";
import { photoGlassVars } from "@/lib/kioskGlass";
import { unlockKioskAudio } from "@/lib/kioskAudio";
import { swallowGhostTaps } from "@/lib/kioskGhostTap";
import {
  GYM_WEIGHTS_SHOWN, gymActivePlace, gymBarPlaces, kindsToday, restDue, wakeTab, PAD_SETTLE_MS, WEIGHT_PAD, weightDigits,
  type GymExercise, type GymLook, type GymWeather, type GymPlaceId, type GymTab, type GymToday, type GymWorkout, type GymWorkoutKind,
} from "@/lib/gymScreen";
import {
  announceKidBest, announceKidFinished, atEndGame, bestToBeatLine, endGameSet, kindsWithKids, padDisplay, padValue, scoreSavedLine, scoreText, shownKindWithKids,
  type GymKidExercise, type GymKidWorkout, type ScoreAnswer,
} from "@/lib/gymKids";
import { workoutKindIcon } from "./gymKindIcon";
import { Backdrop, backdropIsPhoto } from "./KioskBackdrop";
import { KioskGymCelebrations } from "./KioskGymCongrats";
import { GymScoreContext, type OnKidSet } from "./KioskGymKidParts";
import { KioskGymNumberPad } from "./KioskGymNumberPad";
import { GymWeightContext } from "./KioskGymWeights";
import { personStyle } from "@/lib/personColors";
import { PLACE_KEY, gymPlace, placeFrom } from "@/lib/gymPlace";
import { KioskAvatar } from "./KioskAvatar";
import { KioskGymLock } from "./KioskGymLock";
import { KioskGymRest } from "./KioskGymRest";
import type { OnCheck } from "./KioskGymSections";
import { KioskGymWorkouts } from "./KioskGymWorkouts";
import { ExitContext } from "./KioskHoldToExit";
import { GLASS, useScreenShape } from "./kioskLayout";
import { KioskModeBar } from "./KioskModeBar";
import { MusicTab, useQuickMusic, type MusicSource } from "./KioskMusic";
import { KIOSK_NAV, KIOSK_TEXT } from "./kioskSizes";
import { KioskTabBar, tabButtonClass, type KioskTabItem } from "./KioskTabBar";
import { KioskTabBoundary } from "./KioskTabBoundary";
import type { KioskSummary } from "./kioskTypes";

/** Each tab's picture; the tabs themselves, and their order, come from gymBarPlaces. */
const PLACE_ICONS: Record<GymPlaceId, KioskTabItem<GymPlaceId>["Icon"]> = {
  workouts: Dumbbell,
  workout: workoutKindIcon("workout"),
  run: workoutKindIcon("run"),
  music: Music,
};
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
  /** The kids' workouts today, oldest first, locked or not; null until first loaded. */
  kids: GymKidWorkout[] | null;
  /** Why they couldn't be loaded, when there's nothing to show. */
  problem: string | null;
  /** The weather now for the resting screen (GET /api/kiosk/gym/weather); null with no weather place set. */
  weather?: GymWeather | null;
  /** What to say about saving the parents' checks, if anything ("Not saved yet. Trying again…"). */
  checkLine?: string | null;
}

/** A kid's score saved (answer) or undone (the best after), for the screen to show. */
export type OnKidScore = (workout: GymKidWorkout, exercise: GymKidExercise, value: number) => Promise<ScoreAnswer>;
export type OnUndoScore = (workout: GymKidWorkout, exercise: GymKidExercise, scoreId: string) => Promise<string | null>;

/** How long Undo stays for a score just saved (the server allows 15 s; this leaves room for the round trip). */
const SCORE_UNDO_SHOW_MS = 13_000;

export function KioskGymScreen({ state, music, photoPath, preview = false, startResting = false, onUnlock, onLock, onCheck, onKidSet, onKidScore, onUndoScore, onWeight, onTouch, onRest }: {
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
  /** Checks off a part of the parents' workout (the last one finishes it), or takes it back; shown at once. */
  onCheck: OnCheck;
  /** A kid's set done (true) or taken back (false); resolves to the server's answer. */
  onKidSet: OnKidSet;
  /** A kid's score for an exercise that keeps one; resolves to the server's answer. */
  onKidScore: OnKidScore;
  /** Takes back the score this screen just saved; resolves to null, else what to say. */
  onUndoScore: OnUndoScore;
  /** A parent's weight on an exercise of the shared card; resolves to null once saved, else what to say. None: no chips. */
  onWeight?: (workout: GymWorkout, exercise: GymExercise, memberId: string, lbs: number) => Promise<string | null>;
  /** Any touch: keeps the workouts open (the server's ten minutes start again). */
  onTouch: () => void;
  /** The screen went to rest: lock the workouts now if there's a PIN. */
  onRest: () => void;
}) {
  const shape = useScreenShape();
  // Leaving, only where the page offers it (a browser signed in to HomeHub): Exit in the tab bar, or holding the
  // date on the resting screen. Never on the paired tablet.
  const exit = useContext(ExitContext);
  // Reloaded for a new version a moment ago: back where it was (lib/gymPlace.ts), a picked part until the first touch.
  const [back] = useState(() => {
    if (preview) return null;
    try { return placeFrom(sessionStorage.getItem(PLACE_KEY), Date.now()); } catch { return null; }
  });
  const backAt = useRef(back?.picked ?? null);
  useEffect(() => { if (!preview) try { sessionStorage.removeItem(PLACE_KEY); } catch { /* it's old in 2 minutes */ } }, [preview]);
  const [tab, setTab] = useState<GymTab>(back?.tab ?? "workouts");
  // Tapping the tab you're on draws it again from the top (its pagers back to the first page), like the kitchen.
  const [tabReset, setTabReset] = useState(0);
  // The kind picked by its tab; none: the kind of the first workout not done yet.
  const [picked, setPicked] = useState<GymWorkoutKind | null>(back?.kind ?? null);
  const [resting, setResting] = useState(back?.resting ?? startResting);
  const lastTouch = useRef(back?.lastTouch ?? Date.now());
  const isDark = useDark(state.look);
  const keyboardUp = useKeyboardUp();
  const quickMusic = useQuickMusic(resting, music);
  // The keypad over the screen, opened from the locked card while kids' workouts show.
  const [keypad, setKeypad] = useState(false);
  // The number pad for a kid's score, and the line after a save (with Undo).
  const [scoring, setScoring] = useState<{ workout: GymKidWorkout; exercise: GymKidExercise } | null>(null);
  const [saved, setSaved] = useState<{ id: number; workout: GymKidWorkout; exercise: GymKidExercise; scoreId: string; line: string; problem?: string } | null>(null);
  const savedCount = useRef(0);
  // The weight pad: a tab per person taking part, each prefilled with their weight today, else their last.
  // `moved`: reached by Save on the person before, so this pad holds Save a moment (PAD_SETTLE_MS).
  const [weighing, setWeighing] = useState<{ workout: GymWorkout; exercise: GymExercise; memberId: string; moved?: boolean } | null>(null);
  const openWeight = useCallback((workout: GymWorkout, exercise: GymExercise) => {
    const first = workout.participants.find(person => exercise.weights?.some(weight => weight.memberId === person.id));
    if (first) setWeighing({ workout, exercise, memberId: first.id });
  }, []);
  const weighed = weighing && (state.today?.workouts.find(entry => entry.id === weighing.workout.id)?.exercises.find(entry => entry.id === weighing.exercise.id) ?? weighing.exercise);
  const weighPeople = weighing ? weighing.workout.participants.filter(person => weighed?.weights?.some(weight => weight.memberId === person.id)) : [];
  const weightOf = (memberId: string) => { const entry = weighed?.weights?.find(weight => weight.memberId === memberId); return entry ? entry.today ?? entry.last : null; };
  const saveWeight = async (lbs: number): Promise<string | null> => {
    if (!weighing || !onWeight) return null;
    const problem = await onWeight(weighing.workout, weighing.exercise, weighing.memberId, lbs);
    if (problem) return problem;
    // Saved: on to the next person, closing after the last.
    const at = weighPeople.findIndex(person => person.id === weighing.memberId);
    const next = weighPeople[at + 1];
    // Closing after the last person: a second tap on the closing pad lands on nothing underneath.
    if (!next) swallowGhostTaps(document);
    setWeighing(next ? { ...weighing, memberId: next.id, moved: true } : null);
    return null;
  };
  const kids = state.kids ?? [];
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(current => current?.id === saved.id ? null : current), SCORE_UNDO_SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const openScore = useCallback((workout: GymKidWorkout, exercise: GymKidExercise) => setScoring({ workout, exercise }), []);
  const saveScore = async (value: number): Promise<string | null> => {
    if (!scoring) return null;
    const { workout, exercise } = scoring;
    const answer = await onKidScore(workout, exercise, value);
    if (!answer.ok) return answer.problem;
    // A second tap on the closing pad's Save lands on nothing underneath.
    swallowGhostTaps(document);
    setScoring(null);
    setWeighing(null);
    const id = ++savedCount.current;
    // A beaten best: "New best!" over the screen (after the pad's gone). A first score or any other: a line.
    if (answer.newBest && answer.previousBest !== null) {
      announceKidBest({ name: workout.kidName, kidColor: workout.kidColor, exercise: exercise.text, value: scoreText(answer.kind, answer.value) });
    }
    setSaved({ id, workout, exercise, scoreId: answer.scoreId, line: scoreSavedLine(answer, workout.kidName) });
    // The only game at the end, played: that finishes the workout (its trophy would say the same).
    const whole = kids.find(entry => entry.id === workout.id);
    if (whole && atEndGame(whole) && whole.exercises.filter(entry => entry.atEnd).length === 1 && whole.exercises.some(entry => entry.atEnd && entry.id === exercise.id)) {
      void onKidSet(whole, endGameSet(whole), true).then(finish => {
        if (finish.ok && finish.justFinished) announceKidFinished({ name: whole.kidName, kidColor: whole.kidColor, stars: finish.pointsEarned, workout: whole.name, from: null });
      });
    }
    return null;
  };
  const undoScore = async () => {
    if (!saved) return;
    const problem = await onUndoScore(saved.workout, saved.exercise, saved.scoreId);
    setSaved(current => current?.id === saved.id ? (problem ? { ...current, problem } : null) : current);
  };

  // A tab per kind once they're open and there are some (Workout too for a kid's, open or locked); until then one
  // Workouts tab stands for them all.
  const workouts = !state.locked && state.today && state.today.people.length > 0 ? state.today.workouts : [];
  const kinds = kindsWithKids(kindsToday(workouts), kids.length);
  const shown = shownKindWithKids(workouts, kids.length, picked);
  useEffect(() => {
    if (!state.locked) setKeypad(false);
  }, [state.locked]);
  // The tab on screen stays picked across the minute's reloads, checked off or not; if Harper took its last
  // workout away, the default.
  // (Not before the parents' workouts have loaded: a kid's would take the place of the tab that was picked.)
  const settled = state.locked || !!state.today;
  useEffect(() => {
    if (settled && shown && shown !== picked) setPicked(shown);
  }, [settled, shown, picked]);
  useEffect(() => {
    if (!preview) Object.assign(gymPlace, { tab, kind: picked, resting, lastTouch: lastTouch.current });
  });
  const tabs: Array<KioskTabItem<GymPlaceId>> = gymBarPlaces(kinds).map(place => ({ ...place, Icon: PLACE_ICONS[place.id] }));
  const active = gymActivePlace(tab, kinds, shown);

  const rest = useCallback(() => {
    setResting(true);
    setKeypad(false);
    setScoring(null);
    setWeighing(null);
    setSaved(null);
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
    const place = wakeTab(kinds);
    setTab(place.tab);
    setPicked(place.kind);
    setTabReset(count => count + 1);
  };
  const openMusic = () => {
    lastTouch.current = Date.now();
    setResting(false);
    setTab("music");
  };
  const pick = (next: GymPlaceId) => {
    if (next === active) { setTabReset(count => count + 1); return; }
    if (next === "music" || next === "workouts") { setTab(next); return; }
    setTab("workouts");
    setPicked(next);
  };
  const lock = () => { onLock(); setTab("workouts"); setPicked(null); };
  const touch = () => {
    lastTouch.current = Date.now();
    gymPlace.lastTouch = lastTouch.current;
    backAt.current = null;
    if (!resting) onTouch();
  };

  // On the workouts the bar is a few small buttons in the corner (owner, 2026-12-29: the exercises as large as they can
  // be), and only what goes somewhere: the one kind of workout there is needs no button of its own.
  const smallBar = tab === "workouts" && (state.locked ? kids.length > 0 : !!state.today);
  // Words that wouldn't fit beside each other (the narrow column by a finished or locked workout) go under each other.
  const small = `flex h-11 ${kinds.length > 1 ? "min-w-11" : "min-w-fit"} flex-1 items-center justify-center gap-1.5 rounded-xl px-1 text-sm font-semibold`;
  const corner = (
    <nav className="flex w-full shrink-0 flex-wrap gap-1" aria-label="Screens" data-testid="gym-corner-bar">
      {tabs.filter(place => kinds.length > 1 || place.id === "music").map(({ id, label, Icon }) => (
        <button key={id} type="button" onClick={() => pick(id)} aria-label={label} aria-current={active === id ? "page" : undefined}
          className={`${small} ${active === id ? "bg-primary text-primary-foreground" : `text-foreground/80 ${GLASS}`}`}><Icon className="h-5 w-5 shrink-0" aria-hidden />{kinds.length > 1 ? null : label}</button>
      ))}
      {state.pinSet && !state.locked && <button type="button" onClick={lock} aria-label="Lock the workouts" className={`${small} text-foreground/80 ${GLASS}`}><Lock className="h-5 w-5 shrink-0" aria-hidden />{kinds.length > 1 ? null : "Lock"}</button>}
      {exit && <button type="button" onClick={exit} aria-label="Exit the gym screen" data-testid="kiosk-exit-button" className={`${small} min-w-11! text-foreground/80 ${GLASS}`}><LogOut className="h-5 w-5 shrink-0" aria-hidden /></button>}
    </nav>
  );
  const lockButton = state.pinSet && !state.locked ? (
    <button key="lock" type="button" onClick={lock} aria-label="Lock the workouts"
      className={tabButtonClass(false, shape.compact)}>
      <Lock className={KIOSK_NAV.icon[shape.compact ? "compact" : "normal"]} />
      <span className={`max-w-full whitespace-nowrap px-0.5 ${KIOSK_NAV.label}`}>Lock</span>
    </button>
  ) : null;
  // The clock bar held the way out; with it gone, a browser signed in to HomeHub gets a button (the tablet never does).
  const exitButton = exit ? (
    <button key="exit" type="button" onClick={exit} aria-label="Exit the gym screen" className={tabButtonClass(false, shape.compact)} data-testid="kiosk-exit-button">
      <LogOut className={KIOSK_NAV.icon[shape.compact ? "compact" : "normal"]} />
      <span className={`max-w-full whitespace-nowrap px-0.5 ${KIOSK_NAV.label}`}>Exit</span>
    </button>
  ) : null;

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
        <KioskGymRest music={quickMusic} weather={state.weather ?? null} compact={shape.compact} onWake={wake} onOpenMusic={openMusic} />
      ) : (
        <>
          {/* With the keyboard up the tab bar steps aside, so Music keeps rows of results above the keys (any tap on a
              button there closes the keyboard, and it comes back). */}
          <GymScoreContext.Provider value={openScore}>
          <GymWeightContext.Provider value={GYM_WEIGHTS_SHOWN && onWeight && !state.locked ? openWeight : null}>
          <main className={`min-h-0 flex-1 overflow-hidden ${smallBar ? "p-1.5" : "px-3 pb-2 pt-3"}`}>
            <KioskTabBoundary key={`${active}:${tabReset}`} glass={GLASS}>
              {tab === "workouts" && (
                // Locked, the keypad stands for the workouts; with kids' workouts today, theirs show beside one
                // compact locked card that opens it.
                state.locked
                  ? state.kids === null
                    ? <Waiting problem={null} />
                    : kids.length > 0
                      ? <KioskGymWorkouts bar={corner} today={null} kids={kids} kind="workout" onCheck={onCheck} onKidSet={onKidSet} onOpenLock={() => setKeypad(true)} />
                      : <KioskGymLock onUnlock={onUnlock} wide={shape.wide} compact={shape.compact} preview={preview} />
                  : state.today
                    ? <KioskGymWorkouts bar={corner} today={state.today} kids={kids} kind={shown} startAt={backAt.current} onCheck={onCheck} checkLine={state.checkLine} onKidSet={onKidSet} />
                    : <Waiting problem={state.problem} />
              )}
              {tab === "music" && <MusicTab source={music} />}
            </KioskTabBoundary>
          </main>
          </GymWeightContext.Provider>
          </GymScoreContext.Provider>
          {scoring && (
            <KioskGymNumberPad
              label={`${scoring.workout.kidName}'s score for ${scoring.exercise.text}`}
              heading={(
                <div className={`flex min-w-0 items-center gap-3 ${shape.wide ? "" : "justify-center"}`}>
                  <KioskAvatar memberId={null} name={scoring.workout.kidName} initials={null} color={scoring.workout.kidColor} className="h-12 w-12 shrink-0 text-xl font-bold" />
                  <div className="min-w-0 text-left">
                    <p className="break-words text-2xl font-semibold leading-tight">{scoring.workout.kidName}</p>
                    <p className="break-words text-lg leading-snug text-muted-foreground">{scoring.exercise.text}</p>
                  </div>
                </div>
              )}
              aside={scoring.exercise.score?.best != null && (
                <p className="mt-2 text-lg font-medium leading-snug">
                  {bestToBeatLine(scoring.exercise.score.kind, scoring.exercise.score.best)}
                </p>
              )}
              format={scoring.exercise.score && scoring.exercise.score.kind !== "highest"
                ? { maxDigits: 4, display: digits => padDisplay("fastest", digits), value: digits => padValue("fastest", digits), hint: "Minutes and seconds: 1 3 8 is 1:38" }
                : { maxDigits: 4, display: digits => padDisplay("highest", digits), value: digits => padValue("highest", digits) }}
              compact={shape.compact} wide={shape.wide}
              onSave={saveScore} onClose={() => setScoring(null)} />
          )}
          {weighing && weighed && !state.locked && (() => {
            const person = weighPeople.find(entry => entry.id === weighing.memberId) ?? weighPeople[0];
            if (!person) return null;
            const last = weightOf(person.id);
            return (
              <KioskGymNumberPad key={`${weighing.exercise.id}:${person.id}`}
                label={`${person.name}'s weight for ${weighed.name}`}
                heading={(
                  <div className={`flex min-w-0 flex-col gap-3 ${shape.wide ? "" : "items-center"}`}>
                    <p className="break-words text-2xl font-semibold leading-tight">{weighed.name}</p>
                    {/* One tab per person: whose weight this is. */}
                    <div className="flex flex-wrap gap-2" role="tablist" aria-label="Whose weight">
                      {weighPeople.map(entry => {
                        const on = entry.id === person.id;
                        const theirs = weightOf(entry.id);
                        return (
                          <button key={entry.id} type="button" role="tab" aria-selected={on}
                            onClick={() => setWeighing({ ...weighing, memberId: entry.id, moved: false })}
                            className={`flex h-12 items-center gap-2 rounded-2xl px-3 text-lg font-semibold ${on ? "bg-primary/15 ring-2 ring-primary" : "bg-muted/60"}`}>
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-base" style={personStyle(entry.color)}>{entry.name.slice(0, 1).toUpperCase()}</span>
                            <span className="break-words">{entry.name.split(/\s+/)[0]}</span>
                            {theirs !== null && <span className="tabular-nums text-muted-foreground">{weightDigits(theirs)}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                aside={last !== null && (weighed.weights?.find(entry => entry.memberId === person.id)?.today === null) && (
                  <p className="mt-2 text-lg leading-snug text-muted-foreground">Last time: {weightDigits(last)} lb</p>
                )}
                format={WEIGHT_PAD}
                initial={last !== null ? weightDigits(last) : ""}
                settleMs={weighing.moved ? PAD_SETTLE_MS : 0}
                compact={shape.compact} wide={shape.wide}
                onSave={saveWeight} onClose={() => setWeighing(null)} />
            );
          })()}
          {!keyboardUp && (
            <div className="relative shrink-0">
              {!smallBar && <KioskTabBar tabs={tabs} active={active} onPick={pick} compact={shape.compact} trailing={[lockButton, exitButton]} />}
              {/* The label fades in for a few seconds after a tap in the gap above the tabs, taking no room and no taps:
                  at the top it would sit on the cards' names and Done. */}
              {!smallBar && <KioskModeBar exitHint={false} inGap />}
              {saved && (
                // Over the bottom of the cards, clear of the tab bar (however tall) and its label: the line and Undo.
                <div className="pointer-events-none absolute inset-x-0 bottom-full z-30 mb-3.5 flex justify-center px-4" data-testid="gym-score-saved">
                  <div role="status" className="pointer-events-auto flex max-w-[40rem] items-center gap-3 rounded-2xl bg-foreground px-4 py-2 text-background shadow-xl">
                    <p className="min-w-0 break-words text-lg font-medium leading-snug">{saved.problem ?? saved.line}</p>
                    {!saved.problem && (
                      <button type="button" onClick={() => void undoScore()} className="h-11 shrink-0 rounded-xl bg-background/15 px-4 text-lg font-semibold active:bg-background/25">
                        Undo
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
          {keypad && state.locked && (
            // The parents' keypad over the kids' cards; the X, or the right PIN, closes it.
            <div className="fixed inset-0 z-40 flex items-center justify-center bg-background/60 p-4 backdrop-blur-md"
              role="dialog" aria-modal="true" aria-label="Unlock the parents' workouts" data-kiosk-overlay data-testid="gym-keypad">
              <button type="button" onClick={() => setKeypad(false)} aria-label="Close"
                className="absolute right-4 top-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/80 text-foreground active:bg-muted">
                <X className="h-6 w-6" />
              </button>
              <div className="h-full w-full max-w-5xl">
                <KioskGymLock onUnlock={onUnlock} wide={shape.wide} compact={shape.compact} preview={preview} parentsOnly />
              </div>
            </div>
          )}
        </>
      )}
      {/* A kid finishing: their stars and "Great job!", above whatever's showing, and now and then a cartoon friend. */}
      <KioskGymCelebrations kids={kids} />
    </div>
  );
}

/** Backdrop takes a summary; the gym's look carries the same three fields. */
function backdropSummary(look: GymLook): Pick<KioskSummary, "background" | "photoVersion" | "theme"> {
  return { background: (look.background ?? undefined) as KioskSummary["background"], photoVersion: look.photoVersion, theme: look.theme ?? undefined };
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

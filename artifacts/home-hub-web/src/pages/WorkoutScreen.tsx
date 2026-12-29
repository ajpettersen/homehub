import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { applyTheme } from "@/lib/themes";
import { applyClockFont } from "@/lib/kioskClockFonts";
import { memberAvatarsKey } from "@/lib/memberAvatars";
import { isWallScreenApp, signedInToApp } from "@/lib/wallScreen";
import { gymWeatherOf, stillHereWhen, type GymLook, type GymToday, type GymWeather, type GymWorkout, type GymExercise } from "@/lib/gymScreen";
import {
  afterTap, onKidBest, onKidFinished, scoreAnswerOf, setAnswerOf, withAnswer, withBest,
  type GymKidExercise, type GymKidWorkout, type GymKidsToday, type ScoreAnswer, type SetAnswer,
} from "@/lib/gymKids";
import { PLACE_KEY, gymPlace, gymReloadDue, placeText } from "@/lib/gymPlace";
import { overlayUp } from "@/lib/kioskCelebrate";
import { RELOADED_AT_KEY, runningBuild } from "@/lib/kioskVersionReload";
import { KioskGymScreen, type GymScreenState } from "@/components/kiosk/KioskGymScreen";
import { ExitContext } from "@/components/kiosk/KioskHoldToExit";
import type { MusicSource } from "@/components/kiosk/KioskMusic";
import { useKioskFullscreen } from "@/components/kiosk/useKioskFullscreen";
import { savedToday, useGymChecks } from "@/components/kiosk/useGymChecks";
import { useGymCheers } from "@/components/kiosk/useGymCheers";

// The gym screen's data: a paired screen whose role is "workout" (Settings →
// Wall screen → Screens; pages/KioskEntry.tsx opens this). Everything comes
// from /api/kiosk/gym/* and /api/kiosk/workout/*, which only a workout screen
// may use; components/kiosk/KioskGymScreen.tsx draws it. The server decides
// whether the workouts are locked and for how long: this page only asks. The
// kids' workouts (/api/kiosk/gym/kids, lib/gymKids.ts) are open while locked:
// kids use the screen on their own, and the PIN guards only the parents'.
// It speaks only the kids' congratulations, in the gym's own voice
// (components/kiosk/useGymCheers.ts).

const GYM_MUSIC: MusicSource = { base: "/api/kiosk/gym/music", fixed: true };
const REFRESH_MS = 60_000;
/** The resting screen's weather is read this often (the server keeps its forecast 15 minutes). */
const WEATHER_MS = 15 * 60_000;
const DEFAULT_LOOK: GymLook = { background: null, photoVersion: null, theme: null, clockFont: null, display: null };
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

interface LockAnswer extends GymLook { pinSet: boolean; locked: boolean; remainingMs: number | null; buildId?: string | null }

/** Tells /kiosk (KioskEntry) to check this screen's role again now. */
function roleMayHaveChanged() {
  window.dispatchEvent(new Event("homehub:kiosk-role-check"));
}

export default function WorkoutScreen() {
  const queryClient = useQueryClient();
  const [lock, setLock] = useState<LockAnswer | null>(null);
  const [lockProblem, setLockProblem] = useState<string | null>(null);
  const [today, setToday] = useState<GymToday | null>(null);
  const [todayProblem, setTodayProblem] = useState<string | null>(null);
  const [kids, setKids] = useState<GymKidsToday | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [weather, setWeather] = useState<GymWeather | null>(null);
  const goFullscreen = useKioskFullscreen(!signedIn);
  // A kid's congratulations, said in this screen's voice (cheer() where their workout finishes).
  useGymCheers(true);
  const lastStillHere = useRef(0);
  const stillHereTimer = useRef<number | undefined>(undefined);

  // The resting screen's weather (open while locked): a failed read keeps the last one.
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const response = await fetch("/api/kiosk/gym/weather", { cache: "no-store", credentials: "include" });
        if (response.ok && live) setWeather(gymWeatherOf(await response.json().catch(() => null)));
      } catch { /* keep the last reading */ }
    };
    void load();
    const timer = window.setInterval(() => void load(), WEATHER_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, []);

  const markLocked = useCallback(() => {
    setLock(current => current && { ...current, locked: true });
    setToday(null);
  }, []);

  // A new version of HomeHub: this page reloads for it, on an answer that names it (so the server is there), when
  // nobody is using the screen (lib/gymPlace.ts). Music plays on the speakers, so it goes on.
  const build = useRef<string | null>(null);
  const unsaved = useRef(false);
  const cheeredAt = useRef<number | null>(null);
  useEffect(() => {
    const cheered = () => { cheeredAt.current = Date.now(); };
    const stops = [onKidFinished(cheered), onKidBest(cheered)];
    return () => stops.forEach(stop => stop());
  }, []);
  const pickUpVersion = useCallback((latest: string | null | undefined) => {
    build.current = runningBuild(build.current, latest);
    const now = Date.now();
    let lastReloadAt: number | null = null;
    try { lastReloadAt = Number(localStorage.getItem(RELOADED_AT_KEY)) || null; } catch { /* blocked */ }
    if (!gymReloadDue({
      running: build.current, latest, now, lastTouch: gymPlace.lastTouch, lastReloadAt,
      padUp: overlayUp(), unsaved: unsaved.current, cheeredAt: cheeredAt.current,
    })) return;
    try {
      localStorage.setItem(RELOADED_AT_KEY, String(now));
      sessionStorage.setItem(PLACE_KEY, placeText(gymPlace, now));
    } catch { return; /* nothing kept: a reload could loop, and would lose the place */ }
    window.location.reload();
  }, []);

  const loadLock = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/gym/lock", { cache: "no-store", credentials: "include" });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); return; }
      if (!response.ok) throw new Error(String(response.status));
      const answer = await response.json() as LockAnswer;
      setLock(answer);
      setLockProblem(null);
      if (answer.locked) setToday(null);
      pickUpVersion(answer.buildId);
    } catch {
      // Keep what we had; with nothing yet, the workouts say so.
      setLockProblem("Couldn't reach HomeHub. Trying again in a minute.");
    }
  }, [pickUpVersion]);

  const open = !!lock && !lock.locked;
  // Checks saved so far: a reading that left before one was saved is out of date, and asked again.
  const saves = useRef(0);
  const loadToday = useCallback(async (): Promise<void> => {
    const asked = saves.current;
    try {
      const response = await fetch(`/api/kiosk/workout/today?timezone=${encodeURIComponent(timezone())}`, { cache: "no-store", credentials: "include" });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); return; }
      if (response.status === 423) { markLocked(); return; }
      const body = await response.json().catch(() => null) as GymToday | { error?: string } | null;
      if (!response.ok || !body || !("workouts" in body)) throw new Error((body as { error?: string } | null)?.error ?? "Couldn't load today's workouts.");
      if (asked !== saves.current) { void loadToday(); return; }
      setToday(body);
      setTodayProblem(null);
    } catch (err) {
      // Keep showing what we had; only an empty screen shows the problem.
      setTodayProblem((err as Error).message || "Couldn't load today's workouts.");
    }
  }, [markLocked]);

  // The kids' workouts today, locked or not: whatever's in Kids → Routines for the gym screen, again every minute.
  const loadKids = useCallback(async () => {
    try {
      const response = await fetch(`/api/kiosk/gym/kids?timezone=${encodeURIComponent(timezone())}`, { cache: "no-store", credentials: "include" });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); return; }
      const body = await response.json().catch(() => null) as GymKidsToday | null;
      if (!response.ok || !body || !Array.isArray(body.workouts)) throw new Error(String(response.status));
      setKids(body);
    } catch {
      // Keep showing what we had (none: as if no kid had one, so a locked screen shows its keypad); the next minute
      // tries again.
      setKids(current => current ?? { today: "", workouts: [] });
    }
  }, []);

  useEffect(() => {
    void signedInToApp().then(value => setSignedIn(value === true && !isWallScreenApp()));
  }, []);

  useEffect(() => {
    void loadKids();
    const timer = window.setInterval(() => void loadKids(), REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void loadKids(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [loadKids]);

  useEffect(() => {
    void loadLock();
    const timer = window.setInterval(() => void loadLock(), REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void loadLock(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [loadLock]);

  // Today's workouts while they're open: what Harper or the app dated today, again every minute.
  useEffect(() => {
    if (!open) return;
    void loadToday();
    const timer = window.setInterval(() => void loadToday(), REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void loadToday(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [open, loadToday]);

  useEffect(() => { if (lock?.theme) applyTheme(lock.theme); }, [lock?.theme]);
  useEffect(() => { applyClockFont(lock?.clockFont ?? null); }, [lock?.clockFont]);
  useEffect(() => () => window.clearTimeout(stillHereTimer.current), []);

  const onUnlock = useCallback(async (pin: string): Promise<string | null> => {
    try {
      const response = await fetch("/api/kiosk/gym/unlock", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }),
      });
      if (response.status === 403) { roleMayHaveChanged(); return null; }
      const body = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      // 401 is a wrong PIN, or a screen no longer paired: /kiosk checks which (a paired gym screen stays).
      if (response.status === 401) roleMayHaveChanged();
      if (!response.ok || !body?.ok) return body?.error ?? "Couldn't check the PIN. Try again.";
      lastStillHere.current = Date.now();
      setLock(current => current && { ...current, locked: false });
      // Their photos are behind the PIN too.
      void queryClient.invalidateQueries({ queryKey: memberAvatarsKey("gym") });
      return null;
    } catch {
      return "Couldn't reach HomeHub. Try again.";
    }
  }, [queryClient]);

  const onLock = useCallback(() => {
    markLocked();
    void fetch("/api/kiosk/gym/lock", { method: "POST", credentials: "include" }).catch(() => undefined);
  }, [markLocked]);

  // A touch keeps the workouts open: the server hears about it at most every 20 seconds, and once more after the last.
  const pinSet = !!lock?.pinSet;
  const sendStillHere = useCallback(async () => {
    lastStillHere.current = Date.now();
    try {
      const response = await fetch("/api/kiosk/gym/still-here", { method: "POST", credentials: "include" });
      if (response.status === 423) markLocked();
    } catch { /* the next touch tries again */ }
  }, [markLocked]);
  const onTouch = useCallback(() => {
    if (!pinSet || !open || stillHereTimer.current !== undefined) return;
    const when = stillHereWhen(lastStillHere.current, Date.now());
    if (when === "now") { void sendStillHere(); return; }
    stillHereTimer.current = window.setTimeout(() => { stillHereTimer.current = undefined; void sendStillHere(); }, when);
  }, [pinSet, open, sendStillHere]);

  const onRest = useCallback(() => {
    window.clearTimeout(stillHereTimer.current);
    stillHereTimer.current = undefined;
    if (pinSet && open) onLock();
  }, [pinSet, open, onLock]);

  // A part of the parents' workout checked off: shown at once, kept and tried again until it's saved.
  const checks = useGymChecks({
    today, open, timezone, onLocked: markLocked, onUnpaired: roleMayHaveChanged, reload: loadToday,
    onSaved: useCallback((workoutId, saved) => {
      saves.current += 1;
      setToday(current => current && savedToday(current, workoutId, saved));
    }, []),
  });

  unsaved.current = checks.unsaved;

  // A kid's set: shown done (or not) at once, then as the server has it. Only the last set waits for the server,
  // since it pays the stars; the card says "Great job!" once the server says it did (components/kiosk/KioskGymKidParts.tsx).
  const onKidSet = useCallback(async (workout: GymKidWorkout, set: number, done: boolean): Promise<SetAnswer> => {
    const replace = (next: (current: GymKidWorkout) => GymKidWorkout) => setKids(current => current && {
      ...current, workouts: current.workouts.map(entry => (entry.id === workout.id ? next(entry) : entry)),
    });
    // Back to how its sets were (`workout` may be a card's copy, with only what there is to do now).
    const undo = () => replace(current => ({ ...current, setsDone: workout.setsDone, finished: workout.finished }));
    replace(current => afterTap(current, done));
    try {
      const response = await fetch(`/api/kiosk/gym/kids/${encodeURIComponent(workout.id)}/sets/${set}`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ timezone: timezone(), done }),
      });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); undo(); return { ok: false, problem: "", reload: false }; }
      const answer = setAnswerOf(response.status, await response.json().catch(() => null));
      if (answer.ok) replace(current => withAnswer(current, answer));
      else {
        // Back as it was, then as the server has it (another tap, a parent's change, a new day).
        undo();
        if (answer.reload) void loadKids();
      }
      return answer;
    } catch {
      undo();
      void loadKids();
      return { ok: false, problem: "Couldn't reach HomeHub. Try again.", reload: false };
    }
  }, [loadKids]);

  // A kid's score (personal bests): the card's best changes once the server answers. Never logged.
  const onKidScore = useCallback(async (workout: GymKidWorkout, exercise: GymKidExercise, value: number): Promise<ScoreAnswer> => {
    try {
      const response = await fetch(`/api/kiosk/gym/kids/${encodeURIComponent(workout.id)}/exercises/${encodeURIComponent(exercise.id)}/score`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ timezone: timezone(), value }),
      });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); return { ok: false, problem: "Couldn't save that. Try again.", reload: false }; }
      const answer = scoreAnswerOf(response.status, await response.json().catch(() => null));
      if (answer.ok) setKids(current => current && { ...current, workouts: withBest(current.workouts, workout.id, exercise.id, answer.best) });
      else if (answer.reload) void loadKids();
      return answer;
    } catch {
      return { ok: false, problem: "Couldn't reach HomeHub. Try again.", reload: false };
    }
  }, [loadKids]);
  const onUndoScore = useCallback(async (workout: GymKidWorkout, exercise: GymKidExercise, scoreId: string): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/gym/kids/scores/${encodeURIComponent(scoreId)}/undo`, { method: "POST", credentials: "include" });
      const body = await response.json().catch(() => null) as { best?: unknown; error?: unknown } | null;
      if (!response.ok) return response.status === 409 ? "Too late to undo. A parent can fix it in the app." : "Couldn't undo that. Try again.";
      const best = typeof body?.best === "number" ? body.best : null;
      setKids(current => current && { ...current, workouts: withBest(current.workouts, workout.id, exercise.id, best) });
      return null;
    } catch {
      return "Couldn't reach HomeHub. Try again.";
    }
  }, []);

  // A parent's weight on the shared card: saved, then today's workouts read again (the chip shows it). Never logged.
  const onWeight = useCallback(async (workout: GymWorkout, exercise: GymExercise, memberId: string, lbs: number): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/workout/${encodeURIComponent(workout.id)}/exercises/${encodeURIComponent(exercise.id)}/weights`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ timezone: timezone(), memberId, lbs }),
      });
      if (response.status === 401 || response.status === 403) { roleMayHaveChanged(); return null; }
      if (response.status === 423) { markLocked(); return null; }
      const answer = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) return answer?.error ?? "Couldn't save that.";
      await loadToday();
      return null;
    } catch {
      return "Couldn't reach HomeHub. Try again.";
    }
  }, [loadToday, markLocked]);

  const state: GymScreenState = {
    look: lock ?? DEFAULT_LOOK,
    pinSet,
    locked: !!lock?.locked,
    today: open ? checks.today : null,
    checkLine: checks.line,
    kids: kids?.workouts ?? null,
    problem: lock ? todayProblem : lockProblem,
    weather,
  };
  const exit = signedIn ? () => window.location.assign(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/`) : undefined;
  return (
    <ExitContext.Provider value={exit}>
      {/* Full screen on the first tap when the browser didn't open that way (never on a parent's computer). */}
      <div className="contents" onPointerDown={goFullscreen}>
        <KioskGymScreen state={state} music={GYM_MUSIC} photoPath="/api/kiosk/gym/photo"
          onUnlock={onUnlock} onLock={onLock} onCheck={checks.onCheck} onKidSet={onKidSet} onKidScore={onKidScore} onUndoScore={onUndoScore} onWeight={onWeight} onTouch={onTouch} onRest={onRest} />
      </div>
    </ExitContext.Provider>
  );
}

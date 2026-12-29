import { useCallback, useEffect, useState } from "react";
import { applyTheme } from "@/lib/themes";
import { applyClockFont } from "@/lib/kioskClockFonts";
import { GymPreviewNotAdmin, loadGymPreview, type GymPreviewData } from "@/lib/gymPreview";
import type { GymToday, GymWeather, GymWorkout } from "@/lib/gymScreen";
import { answerHere, scoreAnswerHere, withAnswer, withBest, type GymKidExercise, type GymKidWorkout } from "@/lib/gymKids";
import { KioskGymScreen } from "@/components/kiosk/KioskGymScreen";
import type { MusicSource, MusicSpeaker } from "@/components/kiosk/KioskMusic";

// The gym screen inside the preview (pages/GymPreview.tsx draws this page in a frame the tablet's size). It is
// the screen's own code, fed from the signed-in app's routes instead of /api/kiosk (lib/gymPreview.ts): today's
// workouts for the screen's people, the kids' gym workouts from Kids → Routines, the wall screen's look, and a
// made-up song for the music and made-up weather for the resting screen. Nothing is sent anywhere: any four digits open the keypad, Done, a kid's sets and
// Lock change only what this page shows (no stars are given), and the music's buttons are off.

/** A made-up song in the screen's room, every control off (no new music power: AJ's preview only shows it). */
function sampleMusic(room: string | null): MusicSource {
  const name = room ?? "Gym";
  const speaker: MusicSpeaker = { id: "here", name, type: "Speaker", isActive: true, volumePercent: 40, supportsVolume: true };
  return {
    base: "/api/kiosk/gym/music",
    fixed: true,
    sample: {
      note: "A sample song. Music controls work on the gym screen.",
      state: {
        problem: null, message: null, defaultPlace: null, place: { name },
        nowPlaying: {
          isPlaying: true, title: "Sample song", subtitle: "Sample artist", imageUrl: null, durationMs: 214_000, progressMs: 71_000,
          speaker, canSkip: true, playModes: { shuffle: false, repeat: "off" },
        },
        speakers: [speaker],
        playlists: [
          { id: "sample-1", name: "Sample playlist", imageUrl: null, trackCount: 24 },
          { id: "sample-2", name: "Another sample playlist", imageUrl: null, trackCount: 40 },
        ],
      },
    },
  };
}

/** Made-up weather for the resting screen (the app has no weather route; the gym screen reads the household's). */
const sampleWeather = (night: boolean): GymWeather => ({ temperatureF: 28, code: 3, isDay: !night, highF: 34, lowF: 19 });

export default function GymPreviewFrame() {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const view = params.get("view") === "locked" ? "locked" : params.get("view") === "rest" ? "rest" : "open";
  const night = params.get("time") === "night";
  const [data, setData] = useState<GymPreviewData | { problem: string } | null>(null);
  const [locked, setLocked] = useState(view === "locked");
  const [done, setDone] = useState<Record<string, boolean>>({});
  // The kids' sets as tapped here, by workout; the next load starts them again.
  const [kidSets, setKidSets] = useState<Record<string, GymKidWorkout>>({});

  // Once, and again when the window comes back (Harper may have changed today's plan meanwhile).
  useEffect(() => {
    let live = true;
    const load = () => loadGymPreview(params.get("screen"), night)
      .then(result => { if (live) setData(result); })
      .catch(err => {
        if (live) setData({ problem: err instanceof GymPreviewNotAdmin ? "Only a household admin can preview the gym screen." : "The preview couldn't load. Try again." });
      });
    void load();
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; document.removeEventListener("visibilitychange", onVisible); };
  }, [params, night]);

  const look = data && "look" in data ? data.look : null;
  useEffect(() => { if (look?.theme) applyTheme(look.theme); }, [look?.theme]);
  useEffect(() => { if (look) applyClockFont(look.clockFont); }, [look]);
  // The app's own light or dark (this browser's choice) mustn't tint the screen: the preview's Day / Night decides.
  useEffect(() => {
    const apply = () => document.documentElement.classList.toggle("dark", night);
    apply();
    const timer = window.setTimeout(apply, 0);
    return () => window.clearTimeout(timer);
  }, [night]);

  const onUnlock = useCallback(async (pin: string) => {
    if (!/^\d{4}$/.test(pin)) return "Use 4 digits.";
    setLocked(false);
    return null;
  }, []);
  const onToggle = useCallback(async (workout: GymWorkout, value: boolean) => {
    setDone(current => ({ ...current, [workout.id]: value }));
    return null;
  }, []);
  // A kid's set, answered here as the server would (in order, the last one done comes back); nothing is saved.
  const onKidSet = useCallback(async (workout: GymKidWorkout, set: number, value: boolean) => {
    const answer = answerHere(workout, set, value);
    if (answer.ok) setKidSets(current => ({ ...current, [workout.id]: withAnswer(workout, answer) }));
    return answer;
  }, []);
  // A kid's score, answered here as the server would (a first score is the best; a tie isn't a new one); nothing is saved.
  const [bests, setBests] = useState<Record<string, number>>({});
  const onKidScore = useCallback(async (workout: GymKidWorkout, exercise: GymKidExercise, value: number) => {
    const kind = exercise.score?.kind ?? "highest";
    const answer = scoreAnswerHere(kind, value, exercise.score?.best ?? null, `preview-${Date.now()}`);
    if (answer.ok) setBests(current => ({ ...current, [`${workout.id}|${exercise.id}`]: answer.best }));
    return answer;
  }, []);
  const onUndoScore = useCallback(async () => "In this preview, scores aren't saved.", []);
  const nothing = useCallback(() => undefined, []);
  const lockNow = useCallback(() => setLocked(true), []);

  if (!data) {
    return <div className="flex h-[100dvh] items-center justify-center bg-background text-muted-foreground">Loading the preview…</div>;
  }
  if ("problem" in data) {
    return <div role="alert" className="flex h-[100dvh] items-center justify-center bg-background px-8 text-center text-lg text-foreground">{data.problem}</div>;
  }
  const today: GymToday = { ...data.today, workouts: data.today.workouts.map(workout => (workout.id in done ? { ...workout, done: done[workout.id] } : workout)) };
  const kids = Object.entries(bests).reduce((list, [at, best]) => {
    const [workoutId, exerciseId] = at.split("|");
    return withBest(list, workoutId, exerciseId, best);
  }, data.kids.map(workout => kidSets[workout.id] ?? workout));
  return (
    // The tablet's own light look (pages/KioskEntry.tsx), so the preview shows what the gym sees.
    <div data-kiosk-light className="contents">
      <KioskGymScreen
        state={{ look: data.look, pinSet: data.pinSet || view === "locked", locked, today: locked ? null : today, kids, problem: null, weather: sampleWeather(night) }}
        music={sampleMusic(data.room)}
        photoPath="/api/household/kiosk-photo"
        preview
        startResting={view === "rest"}
        onUnlock={onUnlock}
        onLock={lockNow}
        onToggle={onToggle}
        onKidSet={onKidSet}
        onKidScore={onKidScore}
        onUndoScore={onUndoScore}
        onTouch={nothing}
        onRest={nothing}
      />
    </div>
  );
}

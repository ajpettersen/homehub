import { useCallback, useEffect, useState } from "react";
import { applyTheme } from "@/lib/themes";
import { applyClockFont } from "@/lib/kioskClockFonts";
import { gymRoomsLabel, gymWorkoutOf, localDate, todaysWorkouts, type AppWorkout, type GymLook, type GymPerson, type GymToday, type GymWorkout } from "@/lib/gymScreen";
import { KioskGymScreen } from "@/components/kiosk/KioskGymScreen";
import type { MusicSource, MusicSpeaker } from "@/components/kiosk/KioskMusic";

// The gym screen inside the preview (pages/GymPreview.tsx draws this page in a frame the tablet's size). It is
// the screen's own code, fed from the signed-in app's routes instead of /api/kiosk: today's workouts for the
// screen's people, the wall screen's look, and a made-up song for the music. Nothing is sent anywhere: any four
// digits open the keypad, Done and Lock change only what this page shows, and the music's buttons are off.

interface ScreenRow { id: string; role: string; memberIds: number[]; gym?: { pinSet: boolean; musicRooms: Array<{ id: string; name: string }> } }
interface Member { id: string | number; name: string; role: string; color: string | null }

interface PreviewData {
  today: GymToday;
  look: GymLook;
  pinSet: boolean;
  room: string | null;
}

class NotAdmin extends Error {}

async function get<T>(url: string): Promise<T | null> {
  const response = await fetch(url, { credentials: "include", cache: "no-store" });
  if (response.status === 403) throw new NotAdmin();
  if (!response.ok) return null;
  return await response.json() as T;
}

async function loadPreview(screenId: string | null, night: boolean): Promise<PreviewData> {
  const today = localDate();
  const [screens, members, background, theme, font, week] = await Promise.all([
    get<{ screens?: ScreenRow[] }>("/api/household/kiosk-screens"),
    get<Member[]>("/api/family-members"),
    get<{ background: string | null; photoVersion: string | null }>("/api/household/kiosk-background"),
    get<{ theme: string | null }>("/api/household/theme"),
    get<{ font: string | null }>("/api/household/kiosk-clock-font"),
    // A week from today: the list is household-wide, as on the Workouts page; only today's are kept.
    get<AppWorkout[]>(`/api/workout-sessions?weekStart=${today}`),
  ]);
  const screen = screens?.screens?.find(row => row.role === "workout" && (!screenId || row.id === screenId)) ?? null;
  const parents = (members ?? []).filter(member => member.role === "parent");
  // The screen's people; with no gym screen yet, every parent.
  const people: GymPerson[] = (screen ? screen.memberIds.map(id => parents.find(parent => String(parent.id) === String(id))).filter(Boolean) as Member[] : parents)
    .map(member => ({ id: String(member.id), name: member.name, color: member.color }));
  const picked = todaysWorkouts(week ?? [], people.map(person => person.id), today);
  const full = await Promise.all(picked.map(async workout => (await get<AppWorkout>(`/api/workouts/${encodeURIComponent(workout.id)}`)) ?? workout));
  return {
    today: { date: today, people, workouts: full.map(gymWorkoutOf) },
    look: {
      background: background?.background ?? null,
      photoVersion: background?.photoVersion ?? null,
      theme: theme?.theme ?? null,
      clockFont: font?.font ?? null,
      // The preview's Day / Night, not the clock.
      display: { themeMode: night ? "dark" : "light", darkFrom: null, darkUntil: null },
    },
    pinSet: !!screen?.gym?.pinSet,
    room: gymRoomsLabel((screen?.gym?.musicRooms ?? []).map(room => room.name)),
  };
}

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

export default function GymPreviewFrame() {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const view = params.get("view") === "locked" ? "locked" : params.get("view") === "rest" ? "rest" : "open";
  const night = params.get("time") === "night";
  const [data, setData] = useState<PreviewData | { problem: string } | null>(null);
  const [locked, setLocked] = useState(view === "locked");
  const [done, setDone] = useState<Record<string, boolean>>({});

  // Once, and again when the window comes back (Harper may have changed today's plan meanwhile).
  useEffect(() => {
    let live = true;
    const load = () => loadPreview(params.get("screen"), night)
      .then(result => { if (live) setData(result); })
      .catch(err => {
        if (live) setData({ problem: err instanceof NotAdmin ? "Only a household admin can preview the gym screen." : "The preview couldn't load. Try again." });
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
  const nothing = useCallback(() => undefined, []);
  const lockNow = useCallback(() => setLocked(true), []);

  if (!data) {
    return <div className="flex h-[100dvh] items-center justify-center bg-background text-muted-foreground">Loading the preview…</div>;
  }
  if ("problem" in data) {
    return <div role="alert" className="flex h-[100dvh] items-center justify-center bg-background px-8 text-center text-lg text-foreground">{data.problem}</div>;
  }
  const today: GymToday = { ...data.today, workouts: data.today.workouts.map(workout => (workout.id in done ? { ...workout, done: done[workout.id] } : workout)) };
  return (
    <KioskGymScreen
      state={{ look: data.look, pinSet: data.pinSet || view === "locked", locked, today: locked ? null : today, problem: null }}
      music={sampleMusic(data.room)}
      photoPath="/api/household/kiosk-photo"
      preview
      startResting={view === "rest"}
      onUnlock={onUnlock}
      onLock={lockNow}
      onToggle={onToggle}
      onTouch={nothing}
      onRest={nothing}
    />
  );
}

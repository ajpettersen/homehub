import { gymRoomsLabel, gymWorkoutOf, localDate, todaysWorkouts, type AppWorkout, type GymLook, type GymPerson, type GymToday } from "./gymScreen.ts";
import type { GymKidWorkout } from "./gymKids.ts";

// What the gym screen's preview (pages/GymPreviewFrame.tsx) reads, from the signed-in app's own routes
// instead of /api/kiosk: Settings' list of screens, the family, the wall screen's look and today's workouts.
// Only the list of screens decides who may look: it's a household admin's, so its 403 is the one "not an
// admin". Every other read the preview can do without. Workouts are for parents' own accounts, so an admin
// who isn't a parent gets 403 there: the preview then shows no workouts, as on a day with none. A look that
// doesn't load is the default look. The kids' gym workouts come from Kids → Routines' own list (kidWorkoutsFromApp):
// what the screen would show today, before any set is done (the preview never knows the sets, nor the weather, so a
// snowy-days exercise shows as on a day with no forecast).

interface ScreenRow { id: string; role: string; memberIds: number[]; gym?: { pinSet: boolean; musicRooms: Array<{ id: string; name: string }> } }
interface Member { id: string | number; name: string; role: string; color: string | null; birthDate?: string | null }

/** A routine as Kids → Routines lists it (GET /api/routines). */
export interface AppRoutine {
  id: string | number; memberId: string | number; name: string; days: number; points: number;
  showsOn?: string; sets?: number;
  steps: Array<{ id: string | number; text: string; icon: string; onlyWhen?: string | null; keepScore?: string | null; onceAtEnd?: boolean }>;
}

export interface GymPreviewData {
  today: GymToday;
  /** The kids' gym workouts today, oldest kid first. */
  kids: GymKidWorkout[];
  look: GymLook;
  pinSet: boolean;
  room: string | null;
}

/** Settings' list of screens refused: only a household admin can preview the gym screen. */
export class GymPreviewNotAdmin extends Error {}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** One read: null when it fails or is refused, except the one refusal that means "not an admin". */
async function read<T>(fetcher: Fetcher, url: string, refusedMeansNotAdmin = false): Promise<T | null> {
  const response = await fetcher(url, { credentials: "include", cache: "no-store" });
  if (response.status === 403 && refusedMeansNotAdmin) throw new GymPreviewNotAdmin();
  if (!response.ok) return null;
  return await response.json() as T;
}

/** `screenId`: the screen picked in Settings, else the first gym screen; `night`: the preview's Day / Night. */
export async function loadGymPreview(screenId: string | null, night: boolean, fetcher: Fetcher = (url, init) => fetch(url, init)): Promise<GymPreviewData> {
  const today = localDate();
  const [screens, members, background, theme, font, week, routines] = await Promise.all([
    read<{ screens?: ScreenRow[] }>(fetcher, "/api/household/kiosk-screens", true),
    read<Member[]>(fetcher, "/api/family-members"),
    read<{ background: string | null; photoVersion: string | null }>(fetcher, "/api/household/kiosk-background"),
    read<{ theme: string | null }>(fetcher, "/api/household/theme"),
    read<{ font: string | null }>(fetcher, "/api/household/kiosk-clock-font"),
    // A week from today: the list is household-wide, as on the Workouts page; only today's are kept.
    read<AppWorkout[]>(fetcher, `/api/workout-sessions?weekStart=${today}`),
    read<AppRoutine[]>(fetcher, "/api/routines"),
  ]);
  const screen = screens?.screens?.find(row => row.role === "workout" && (!screenId || row.id === screenId)) ?? null;
  const parents = (Array.isArray(members) ? members : []).filter(member => member.role === "parent");
  // The screen's people; with no gym screen yet, every parent.
  const people: GymPerson[] = (screen ? screen.memberIds.map(id => parents.find(parent => String(parent.id) === String(id))).filter(Boolean) as Member[] : parents)
    .map(member => ({ id: String(member.id), name: member.name, color: member.color }));
  const picked = todaysWorkouts(Array.isArray(week) ? week : [], people.map(person => person.id), today);
  // A workout whose details don't load shows as the list has it (no exercises).
  const full = await Promise.all(picked.map(async workout => (await read<AppWorkout>(fetcher, `/api/workouts/${encodeURIComponent(workout.id)}`)) ?? workout));
  return {
    today: { date: today, people, workouts: full.map(gymWorkoutOf) },
    kids: kidWorkoutsFromApp(Array.isArray(routines) ? routines : [], Array.isArray(members) ? members : [], today),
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

/** Whether a routine runs on `day` ("YYYY-MM-DD"): its days are a bit mask, Sunday = 1. The server's runsOn. */
function runsOn(days: number, day: string): boolean {
  return (days & (1 << new Date(`${day}T12:00:00Z`).getUTCDay())) !== 0;
}

/**
 * The kids' gym workouts on `day`, as the gym screen would get them (routes/kioskGymKids.ts): every child's routine
 * shown on the gym screen that runs that day, oldest kid first (no birthday after those with one, then by name), by
 * first name, no set done yet.
 */
export function kidWorkoutsFromApp(routines: AppRoutine[], members: Member[], day: string): GymKidWorkout[] {
  const kids = new Map(members.filter(member => member.role === "child").map(member => [String(member.id), member]));
  const birth = (member: Member) => (typeof member.birthDate === "string" && member.birthDate ? member.birthDate : null);
  return routines
    .filter(routine => routine.showsOn === "gym" && runsOn(routine.days, day) && kids.has(String(routine.memberId)))
    .map(routine => ({ routine, kid: kids.get(String(routine.memberId))! }))
    .sort((a, b) => {
      const ab = birth(a.kid), bb = birth(b.kid);
      if (ab !== bb) return ab === null ? 1 : bb === null ? -1 : ab < bb ? -1 : 1;
      return a.kid.name.localeCompare(b.kid.name) || Number(a.kid.id) - Number(b.kid.id) || Number(a.routine.id) - Number(b.routine.id);
    })
    .map(({ routine, kid }) => ({
      id: String(routine.id),
      kidName: kid.name.trim().split(/\s+/)[0] ?? kid.name,
      kidColor: kid.color,
      name: routine.name,
      points: routine.points,
      sets: Math.max(1, routine.sets ?? 3),
      setsDone: 0,
      finished: false,
      // An exercise that keeps score shows its chip ("+ Score": the preview reads no scores and saves none).
      exercises: routine.steps.map(step => ({
        id: String(step.id), text: step.text, icon: step.icon,
        ...(step.keepScore === "highest" || step.keepScore === "fastest" || step.keepScore === "longest" ? { score: { kind: step.keepScore, best: null } } : {}),
        ...(step.onceAtEnd ? { atEnd: true } : {}),
      })),
    }));
}

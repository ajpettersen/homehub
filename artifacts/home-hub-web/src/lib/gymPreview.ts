import { gymRoomsLabel, gymWorkoutOf, localDate, todaysWorkouts, type AppWorkout, type GymLook, type GymPerson, type GymToday } from "./gymScreen.ts";

// What the gym screen's preview (pages/GymPreviewFrame.tsx) reads, from the signed-in app's own routes
// instead of /api/kiosk: Settings' list of screens, the family, the wall screen's look and today's workouts.
// Only the list of screens decides who may look: it's a household admin's, so its 403 is the one "not an
// admin". Every other read the preview can do without. Workouts are for parents' own accounts, so an admin
// who isn't a parent gets 403 there: the preview then shows no workouts, as on a day with none. A look that
// doesn't load is the default look.

interface ScreenRow { id: string; role: string; memberIds: number[]; gym?: { pinSet: boolean; musicRooms: Array<{ id: string; name: string }> } }
interface Member { id: string | number; name: string; role: string; color: string | null }

export interface GymPreviewData {
  today: GymToday;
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
  const [screens, members, background, theme, font, week] = await Promise.all([
    read<{ screens?: ScreenRow[] }>(fetcher, "/api/household/kiosk-screens", true),
    read<Member[]>(fetcher, "/api/family-members"),
    read<{ background: string | null; photoVersion: string | null }>(fetcher, "/api/household/kiosk-background"),
    read<{ theme: string | null }>(fetcher, "/api/household/theme"),
    read<{ font: string | null }>(fetcher, "/api/household/kiosk-clock-font"),
    // A week from today: the list is household-wide, as on the Workouts page; only today's are kept.
    read<AppWorkout[]>(fetcher, `/api/workout-sessions?weekStart=${today}`),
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

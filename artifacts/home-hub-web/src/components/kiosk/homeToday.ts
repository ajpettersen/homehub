// "Home today" on the wall screen (owner, 2026-12-22: "if a kid is staying
// home from school what does the routine do?"). A parent taps Home today for
// one kid in the app; the summary's `homeToday` lists their member ids for
// the screen's day only (api-server lib/kidHomeTodayRules.ts). For those kids,
// today:
//
//   - no School morning column, and no School morning view at all when every
//     kid who'd have a column is home;
//   - their own departure (one naming only them) doesn't count down or take
//     over; a shared one runs for the others, without them; an unnamed
//     morning one stops only when every school kid is home;
//   - "Everyone's ready!" and "Chores after the bus · N waiting" count only
//     kids going to school;
//   - Home (its Today card, School today card, routine pill) doesn't nag them
//     about their morning routine or chores, and their morning routine doesn't
//     pop up. Their chores stay doable on Kids → Chores, their routines on
//     Kids → Routines, and their reminders are unchanged.
//
// Only on a school day (`schoolDay`: isSchoolDay, components/kiosk/kioskSchool.ts):
// on a weekend, a day off or Calendar's one-tap "No school today" (the server
// then sends no ids, api-server homeTodayCounts) nobody is home from school,
// and their chores are on Home like everyone's.
//
// Everything here is pure (the summary's lists in, the same lists minus the
// kids at home out), so test/kiosk-home-today.test.mjs can check it. Names are
// matched by first name, like the rest of the School morning code, except a
// first name a kid going to school shares (it couldn't tell them apart).

/** Morning ends at noon, as in schoolMorningView.ts (MORNING_UNTIL_MIN). */
const MORNING_UNTIL = "12:00";

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
const morning = (time: string | null | undefined) => typeof time === "string" && /^\d{2}:\d{2}$/.test(time) && time < MORNING_UNTIL;

export interface HomeToday {
  /** First names (lowercase) of the kids home today. Empty: everything as usual. */
  names: Set<string>;
  /** Every kid who'd have a School morning column is home: no view, and the unnamed bus stops too. */
  everyone: boolean;
}

export const NOBODY_HOME: HomeToday = { names: new Set(), everyone: false };

/**
 * Who's home today, from the summary's kids and `homeToday` ids. `routines`
 * and `recessNames` say which kids go to school (a morning routine or a
 * recess time, else every kid), as the School morning view picks its columns.
 */
export function homeToday(input: {
  kids: Array<{ id: string; name: string }> | undefined;
  homeToday: unknown;
  routines?: Array<{ kidName: string; startsAt: string }>;
  recessNames?: string[];
  /** isSchoolDay for today. Not a school day: nobody is home from school (missing: assumed one, for older callers). */
  schoolDay?: boolean;
}): HomeToday {
  if (input.schoolDay === false) return NOBODY_HOME;
  const kids = input.kids ?? [];
  const ids = new Set(Array.isArray(input.homeToday) ? input.homeToday.filter((id): id is string => typeof id === "string") : []);
  const home = kids.filter(kid => ids.has(kid.id));
  if (home.length === 0) return NOBODY_HOME;
  const going = new Set(kids.filter(kid => !ids.has(kid.id)).map(kid => firstName(kid.name)));
  const names = new Set(home.map(kid => firstName(kid.name)).filter(name => name && !going.has(name)));
  if (names.size === 0) return NOBODY_HOME;
  const withRoutine = new Set((input.routines ?? []).filter(routine => morning(routine.startsAt)).map(routine => firstName(routine.kidName)));
  const withRecess = new Set((input.recessNames ?? []).map(firstName));
  const schoolKids = kids.filter(kid => withRoutine.has(firstName(kid.name)) || withRecess.has(firstName(kid.name)));
  const everyone = (schoolKids.length ? schoolKids : kids).every(kid => names.has(firstName(kid.name)));
  return { names, everyone };
}

export function isHomeToday(home: HomeToday, name: string | null | undefined): boolean {
  return home.names.size > 0 && home.names.has(firstName(name));
}

/**
 * Today's departures for the kids going to school: kids at home come off a
 * departure's people; one only for kids at home is dropped (all day: a pickup
 * for a kid at home is no more use than their bus); one naming nobody is
 * dropped in the morning when every school kid is home (the bus), and left in
 * the afternoon (it may not be about the kids). Unchanged when nobody's home.
 */
export function departuresForSchool<D extends { time: string; people?: Array<{ name: string }> }>(departures: D[] | undefined, home: HomeToday): D[] | undefined {
  if (!departures || home.names.size === 0) return departures;
  return departures.flatMap(departure => {
    const people = departure.people ?? [];
    if (people.length === 0) return home.everyone && morning(departure.time) ? [] : [departure];
    const going = people.filter(person => !isHomeToday(home, person.name));
    if (going.length === 0) return [];
    return going.length === people.length ? [departure] : [{ ...departure, people: going }];
  });
}

/** Routines without the morning ones of kids at home (bedtime and after-school ones stay). */
export function routinesForSchool<R extends { kidName: string; startsAt: string }>(routines: R[], home: HomeToday): R[] {
  if (home.names.size === 0) return routines;
  return routines.filter(routine => !(morning(routine.startsAt) && isHomeToday(home, routine.kidName)));
}

/** Kids going to school (the School morning view's columns and "Everyone's ready!"). */
export function kidsForSchool<K extends { name: string }>(kids: K[], home: HomeToday): K[] {
  if (home.names.size === 0) return kids;
  return kids.filter(kid => !isHomeToday(home, kid.name));
}

/** Home's chores without those of kids at home (they stay on Kids → Chores). */
export function choresForHome<C extends { assigneeName: string | null }>(chores: C[], home: HomeToday): C[] {
  if (home.names.size === 0) return chores;
  return chores.filter(chore => !isHomeToday(home, chore.assigneeName));
}

/** The summary's routine progress (`summary.routines`, untyped) without the morning ones of kids at home: pop-ups and Home's pill. */
export function summaryRoutinesForSchool(routines: unknown, home: HomeToday): unknown[] {
  const list = Array.isArray(routines) ? routines : [];
  if (home.names.size === 0) return list;
  return list.filter(routine => {
    const r = routine as { kidName?: unknown; startsAt?: unknown } | null;
    return !(r && typeof r.kidName === "string" && typeof r.startsAt === "string" && morning(r.startsAt) && isHomeToday(home, r.kidName));
  });
}

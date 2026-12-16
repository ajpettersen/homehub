// ── Home's school morning card ───────────────────────────────────────────────
//
// On school days, from an hour before a kid's morning bus (or other departure,
// Settings → Wall screen → Leaving & countdowns) until it leaves, Home shows
// one card while the kids get dressed: today's lunch and each kid's recess
// weather. (What to wear left the wall screen on 2026-12-15.)
//
//   Lunch · Beef Sambusa or Cheez Dippin' Bitez        (one menu shared by the kids)
//   Brody   Recess 11:30 · 34°, feels like 28°
//   Holden  Recess 12:15 · 38°
//
// A menu labelled with one kid's name folds into that kid's row; one labelled
// "Holden/Brody/Daphne" is shown once. A kid's departure is their own (they're
// on it), else the household's morning one (no one named), else the earliest
// morning departure. Kids with no recess time and no lunch of their own get no
// row. Pure, for test/kiosk-school-morning.test.mjs.

/** The card opens this long before the bus. */
export const SCHOOL_MORNING_LEAD_MIN = 60;
/** Departures before this hour count as the morning one. */
const MORNING_UNTIL_MIN = 12 * 60;
/** "feels like" only when it's this different from the temperature. */
const FEELS_DIFFERENT_F = 3;
/** Rows the card ever shows (lunch rows first). */
export const SCHOOL_MORNING_MAX_ROWS = 6;

interface HourLike { time: string; tempF: number; feelsLikeF: number }
interface LunchDayLike { date: string; entrees: string[] }
interface LunchLike { label: string; today: LunchDayLike | null }
interface DepartureLike { time: string; people?: Array<{ name: string }> }
interface KidLike { name: string; color: string | null }
export interface KidRecessTimes { name: string; color: string | null; times: string[] }

export interface RecessWeather { time: string; tempF: number; feelsLikeF: number | null }
export type SchoolMorningRow =
  /** A menu shown once: `label` names whose it is when it isn't obvious (null: "Lunch"). */
  | { kind: "lunch"; key: string; label: string | null; entrees: string[] }
  /** A kid: their own lunch folded in (if the menu is only theirs) and their recess weather. */
  | { kind: "kid"; key: string; name: string; color: string | null; entrees: string[] | null; recess: RecessWeather[] };

export interface SchoolMorning { rows: SchoolMorningRow[] }

function minutesOf(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0].toLowerCase();

/** The departure a kid leaves on this morning, or null. */
export function morningDepartureFor<D extends DepartureLike>(kidName: string, departures: D[]): D | null {
  const morning = departures.filter(departure => minutesOf(departure.time) < MORNING_UNTIL_MIN)
    .sort((a, b) => minutesOf(a.time) - minutesOf(b.time));
  const kid = firstName(kidName);
  return morning.find(departure => departure.people?.some(person => firstName(person.name) === kid))
    ?? morning.find(departure => !departure.people?.length)
    ?? morning[0]
    ?? null;
}

/** From an hour before the departure until it leaves. */
export function inSchoolMorningWindow(departureTime: string, now: Date): boolean {
  const nowMinutes = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const leaves = minutesOf(departureTime);
  return nowMinutes >= leaves - SCHOOL_MORNING_LEAD_MIN && nowMinutes < leaves;
}

/** Which of the kids a menu's label names ("Holden/Brody/Daphne", "Brody & Holden", "Brody's lunch"). */
export function kidsOnMenu<K extends KidLike>(label: string, kids: K[]): K[] {
  const words = new Set(label.toLowerCase().split(/[/,&+]|\band\b|\s+/).map(word => word.replace(/['’]s$/, "").trim()).filter(Boolean));
  return kids.filter(kid => words.has(firstName(kid.name)));
}

/** The forecast for a recess: the nearest hour (11:30 reads noon, 11:20 reads 11). */
export function weatherAt(hourly: HourLike[] | undefined, today: string, time: string): { tempF: number; feelsLikeF: number } | null {
  const [hours, minutes] = time.split(":").map(Number);
  const hour = Math.min(23, minutes >= 30 ? hours + 1 : hours);
  const found = hourly?.find(entry => entry.time === `${today}T${String(hour).padStart(2, "0")}:00`);
  return found ? { tempF: found.tempF, feelsLikeF: found.feelsLikeF } : null;
}

export function schoolMorning(input: {
  schoolDay: boolean; today: string; now: Date;
  kids: KidLike[]; kidRecesses: KidRecessTimes[] | undefined;
  lunches: LunchLike[]; departures: DepartureLike[];
  hourly: HourLike[] | undefined;
  /** Every kid, whatever the time (the School morning view decides its own window). */
  always?: boolean;
}): SchoolMorning | null {
  const { schoolDay, today, now, kids, departures } = input;
  if (!schoolDay) return null;
  const open = (name: string) => {
    if (input.always) return true;
    const departure = morningDepartureFor(name, departures);
    return !!departure && inSchoolMorningWindow(departure.time, now);
  };
  // No kids on file: the household's morning departure decides.
  const anyOpen = kids.length ? kids.some(kid => open(kid.name)) : open("");
  if (!anyOpen) return null;
  const openKids = kids.filter(kid => open(kid.name));

  const menus = input.lunches.flatMap(lunch => lunch.today && lunch.today.date === today && lunch.today.entrees.length
    ? [{ label: lunch.label, entrees: lunch.today.entrees, kids: kidsOnMenu(lunch.label, kids) }] : []);
  const folded = new Map<string, string[]>();
  const lunchMenus: Array<{ label: string; entrees: string[]; names: string[] }> = [];
  for (const menu of menus) {
    const going = menu.kids.filter(kid => openKids.includes(kid));
    if (menu.kids.length === 1) {
      if (going.length === 1) folded.set(going[0].name, menu.entrees);
    } else if (menu.kids.length === 0 || going.length > 0) {
      lunchMenus.push({ label: menu.label, entrees: menu.entrees, names: menu.kids.map(kid => kid.name) });
    }
  }
  // One shared menu reads "Lunch"; several say whose (their kids' names, else the menu's own label).
  const lunchRows: SchoolMorningRow[] = lunchMenus.map((menu, index) => ({
    kind: "lunch", key: `lunch:${index}:${menu.label}`,
    label: lunchMenus.length > 1 || folded.size > 0 ? (menu.names.length ? menu.names.join(" & ") : menu.label) : null,
    entrees: menu.entrees,
  }));

  const recessOf = new Map((input.kidRecesses ?? []).map(kid => [firstName(kid.name), kid.times]));
  const kidRows: SchoolMorningRow[] = openKids.flatMap(kid => {
    const recess = (recessOf.get(firstName(kid.name)) ?? []).flatMap(time => {
      const weather = weatherAt(input.hourly, today, time);
      return weather ? [{ time, tempF: weather.tempF, feelsLikeF: Math.abs(weather.feelsLikeF - weather.tempF) >= FEELS_DIFFERENT_F ? weather.feelsLikeF : null }] : [];
    });
    const entrees = folded.get(kid.name) ?? null;
    return recess.length || entrees ? [{ kind: "kid" as const, key: `kid:${kid.name}`, name: kid.name, color: kid.color, entrees, recess }] : [];
  });

  const rows = [...lunchRows, ...kidRows].slice(0, SCHOOL_MORNING_MAX_ROWS);
  if (rows.length === 0) return null;
  return { rows };
}

/** "11:30", "12:15" (no AM/PM: recess is always daytime). */
export function recessClockText(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

/** "Recess 11:30 · 34°, feels like 28° · 1:30 · 38°" */
export function recessText(recess: RecessWeather[]): string {
  // "feels like" on the first recess only: it's what they dress for, and two would crowd the row.
  return recess.map((entry, index) =>
    `${index === 0 ? "Recess " : ""}${recessClockText(entry.time)} · ${entry.tempF}°${index === 0 && entry.feelsLikeF !== null ? `, feels like ${entry.feelsLikeF}°` : ""}`,
  ).join(" · ");
}

/** "Day 3" for a school rotation day 1–6 (the summary's `school.rotationDay`), else null. */
export function rotationDayText(day: number | null | undefined): string | null {
  return typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 6 ? `Day ${day}` : null;
}

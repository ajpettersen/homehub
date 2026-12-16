/**
 * School lunch on the wall screen: the summary's school shape and the one
 * school-day check (isSchoolDay). Home shows lunch on the school morning card
 * (KioskSchoolMorning.tsx); the Meals tab in KioskMealsLunch.tsx.
 */

export interface LunchDay { date: string; entrees: string[]; sides: string[]; note: string | null }
export interface KioskLunch { label: string; status: "ok" | "pending" | "failed"; today: LunchDay | null; tomorrow: LunchDay | null }
/** A weekday the school calendar (Settings → Calendar & weather) says is different: no school, a late start, an early release. */
export interface KioskSchoolDay { date: string; kind: "off" | "late" | "early"; time: string | null; delayMinutes: number | null }
export interface KioskSchool {
  recess: { label: string; time: string } | null;
  /** Each kid's recess times (first name, colour, "HH:MM"), for kids that have one; missing from older servers. */
  kidRecesses?: Array<{ name: string; color: string | null; times: string[] }>;
  lunches: KioskLunch[];
  /** Yesterday to two weeks ahead; absent when no school calendar is set up. Never shown, only decides school days. */
  days?: KioskSchoolDay[];
  /** This week's school lunch and breakfast by day, Monday to Friday (the Meals tab; food names only). Missing from older servers. */
  menuWeek?: KioskMenuWeek[];
  /** Today's school rotation day ("Day 3", 1–6): the school calendar's, else counted from a parent's "today is Day N". Missing from older servers. */
  rotationDay?: number | null;
}
/** One school menu's week: lunch entrees, or breakfast items. */
export interface KioskMenuWeek { label: string; kind: "lunch" | "breakfast"; days: Array<{ date: string; items: string[] }> }

/** Calendar events that mean "no school" (all-day ones only). */
const NO_SCHOOL = /no school|school (is )?closed|\b(winter|spring|christmas|holiday|thanksgiving|fall|mid-?winter|summer) break\b|teacher (work|prep|in-?service)|staff development|non[- ]?school day|snow day|e-?learning day|distance learning day/i;

interface DayEvent { title: string; start: string; end: string | null; allDay: boolean }

function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Whether `date` is a school day: a weekday, not a day off on the school
 * calendar, with no all-day "No school" or break event on the family
 * calendar, and (when a lunch menu is set and read) a menu with lunch on it.
 * Nutrislice has no lunch on days off.
 */
export function isSchoolDay(date: string, events: DayEvent[], school: KioskSchool | null | undefined): boolean {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6) return false;
  if (school?.days?.some(day => day.date === date && day.kind === "off")) return false;
  const offToday = events.some(event => {
    if (!event.allDay || !NO_SCHOOL.test(event.title)) return false;
    const last = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
    return event.start <= date && date <= last;
  });
  if (offToday) return false;
  const read = (school?.lunches ?? []).filter(lunch => lunch.status === "ok");
  if (read.length === 0) return true;
  const known = read.some(lunch => lunch.today?.date === date || lunch.tomorrow?.date === date);
  if (known) {
    return read.some(lunch => {
      const day = lunch.today?.date === date ? lunch.today : lunch.tomorrow?.date === date ? lunch.tomorrow : null;
      return !!day && day.entrees.length > 0;
    });
  }
  // Other days of the week: this week's lunch menus, when they cover the date.
  const week = (school?.menuWeek ?? []).filter(menu => menu.kind === "lunch" && menu.days.some(day => day.date === date));
  if (week.length > 0) return week.some(menu => menu.days.some(day => day.date === date && day.items.length > 0));
  return true;
}

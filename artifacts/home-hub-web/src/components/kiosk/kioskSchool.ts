/**
 * School on the wall screen: the summary's school shape and the one
 * school-day check (isSchoolDay).
 */

/** A weekday the school calendar (Settings → Calendar & weather) says is different: no school, a late start, an early release. */
export interface KioskSchoolDay {
  date: string; kind: "off" | "late" | "early"; time: string | null; delayMinutes: number | null;
  /** Why a day is off, one of the server's fixed words, when its title says (never the title). Missing from older servers. */
  reason?: DayOffReason;
}
export interface KioskSchool {
  recess: { label: string; time: string } | null;
  /** Each kid's recess times (first name, colour, "HH:MM"), for kids that have one; missing from older servers. */
  kidRecesses?: Array<{ name: string; color: string | null; times: string[] }>;
  /** About three weeks back (where a break began) to two weeks ahead; absent when no school calendar is set up. Never shown, only decides school days. */
  days?: KioskSchoolDay[];
  /** This week's school breakfast by day, Monday to Friday (the Meals tab; food names only). Missing from older servers. */
  menuWeek?: KioskMenuWeek[];
  /** Today's school rotation day ("Day 3", 1–6): the school calendar's, else counted from a parent's "today is Day N". Missing from older servers. */
  rotationDay?: number | null;
}
/** One school's breakfast on its school days this week. */
export interface KioskMenuWeek { label: string; kind: "breakfast"; days: Array<{ date: string; items: string[] }> }

/** Words that have to do with a day off (all-day events only). Whether school is really off is `saysDayOff`. */
export const NO_SCHOOL = /no school|school (is )?closed|\b(winter|spring|christmas|holiday|thanksgiving|fall|mid-?winter|summer) break\b|teacher (work|prep|in-?service)|staff development|non[- ]?school day|snow day|e-?learning day|distance learning day/i;
const DAY_OFF = NO_SCHOOL;

/**
 * Whether a title really says there's no school. A day kept in case of snow ("Snow Day if needed", "Possible
 * Snow Day") is a school day until the school says otherwise; "No School - Snow Day if needed" is still off.
 */
export function saysDayOff(title: string): boolean {
  const incase = /\b(?:if|as|when) (?:needed|necessary|required|used)\b|\b(?:possible|possibly|potential|potentially|tentative|tentatively|maybe|may be|contingency|make[- ]?up)\b|\bday\s*\?/i.test(title);
  return DAY_OFF.test(incase ? title.replace(/\b(?:snow|weather|e-?learning|distance learning) days?\b/gi, " ") : title);
}

/** Why there's no school. The same words and rules as the server's (api-server lib/schoolCalendar.ts; test/kiosk-news-fresh.test.mjs compares them). */
export type DayOffReason = "winter" | "spring" | "summer" | "break" | "holiday" | "teacher" | "snow";
/** The reason a "no school" title gives, or null: only words that leave no doubt. */
export function dayOffReason(title: string): DayOffReason | null {
  // "Spring holiday" is one day; "spring holidays" are the break.
  const time = String.raw`[- ]?(?:holiday )?(?:break|vacation|recess|holidays)\b`;
  // A day kept in case of snow, or given back for one, isn't a snow day.
  if (/\bsnow day\b/i.test(title) && !/\b(?:if|unless|built[- ]?in|make[- ]?up|potential|possible|possibly|tentative|maybe|may be|contingency|reserved?|bank(?:ed)?|unused|extra|backup)\b|\?/i.test(title)) return "snow";
  if (new RegExp(String.raw`(?<!mid[- ]?)\b(?:winter|christmas)${time}`, "i").test(title)) return "winter";
  if (new RegExp(String.raw`\b(?:spring|easter)${time}`, "i").test(title)) return "spring";
  if (new RegExp(String.raw`\bsummer${time}`, "i").test(title)) return "summer";
  if (new RegExp(String.raw`\b(?:mid-?winter|fall|autumn|thanksgiving|holiday|february|mid-?term|semester)${time}`, "i").test(title)) return "break";
  if (/\bteachers?['’]? (?:work|prep|planning|in-?service|workshop|development|professional|duty|records|day)|\bstaff (?:development|work|in-?service)\b|\bprofessional (?:development|learning)\b|\b(?:pd|p\.d\.) day\b|\bworkshop day\b/i.test(title)) return "teacher";
  if (/\b(?:labor|memorial|presidents'?|president's|independence|new year'?s|christmas|thanksgiving|veterans'?|indigenous peoples'?|columbus) day\b|\bmartin luther king\b|\bmlk\b|\bjuneteenth\b|\bgood friday\b|\b(?:school|winter|spring|easter|christmas|summer|fall|autumn|thanksgiving|february) holiday\b/i.test(title)) return "holiday";
  return null;
}

interface DayEvent { title: string; start: string; end: string | null; allDay: boolean }

function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Whether `date` is a school day: a weekday, not a day off on the school
 * calendar, and with no all-day "No school" or break event on the family
 * calendar. An empty school breakfast menu doesn't count as no school: a
 * school can skip breakfast on a day with school, like a late start.
 */
export function isSchoolDay(date: string, events: DayEvent[], school: KioskSchool | null | undefined): boolean {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6) return false;
  if (school?.days?.some(day => day.date === date && day.kind === "off")) return false;
  return !events.some(event => {
    if (!event.allDay || !saysDayOff(event.title)) return false;
    const last = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
    return event.start <= date && date <= last;
  });
}

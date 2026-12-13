import { Sandwich } from "lucide-react";
import { KIOSK_TEXT } from "./kioskSizes";

/**
 * School lunch on the wall screen's Home, on school-day mornings: what each
 * kid's school serves today (from Nutrislice, Settings → Calendar & weather).
 */

export interface LunchDay { date: string; entrees: string[]; sides: string[]; note: string | null }
export interface KioskLunch { label: string; status: "ok" | "pending" | "failed"; today: LunchDay | null; tomorrow: LunchDay | null }
/** A weekday the school calendar (Settings → Calendar & weather) says is different: no school, a late start, an early release. */
export interface KioskSchoolDay { date: string; kind: "off" | "late" | "early"; time: string | null; delayMinutes: number | null }
export interface KioskSchool {
  recess: { label: string; time: string } | null;
  /** Every recess (up to two), earliest first; older servers send only `recess`. */
  recesses?: Array<{ label: string; time: string }>;
  lunches: KioskLunch[];
  /** Yesterday to two weeks ahead; absent when no school calendar is set up. Never shown, only decides school days. */
  days?: KioskSchoolDay[];
}

/** Lunch shows until this time on the screen's clock (it's served around 11–12:30). */
const LUNCH_UNTIL_MINUTES = 12 * 60 + 30;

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
  return read.some(lunch => {
    const day = lunch.today?.date === date ? lunch.today : lunch.tomorrow?.date === date ? lunch.tomorrow : null;
    return !!day && day.entrees.length > 0;
  });
}

/** Today's lunches worth showing now, or none (not a school day, past lunchtime, nothing on the menu). */
export function lunchesToShow(school: KioskSchool | null | undefined, today: string, now: Date, schoolDay: boolean): Array<{ label: string; day: LunchDay }> {
  if (!school || !schoolDay) return [];
  if (now.getHours() * 60 + now.getMinutes() >= LUNCH_UNTIL_MINUTES) return [];
  return school.lunches.flatMap(lunch => lunch.today && lunch.today.date === today && lunch.today.entrees.length > 0 ? [{ label: lunch.label, day: lunch.today }] : []);
}

const CHROME = { normal: 64, compact: 56 };
const ONE_MENU = { normal: 64, compact: 56 };
const MENU_ROW = { normal: 44, compact: 40 };

export function lunchCardHeight(count: number, compact: boolean): number {
  if (count === 0) return 0;
  const size = compact ? "compact" : "normal";
  return CHROME[size] + (count === 1 ? ONE_MENU[size] : count * MENU_ROW[size]);
}

const or = (names: string[]) => names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export function LunchCard({ lunches, glass, compact, height }: { lunches: Array<{ label: string; day: LunchDay }>; glass: string; compact: boolean; height: number }) {
  const one = lunches.length === 1 ? lunches[0] : null;
  return (
    <section className={`flex shrink-0 flex-col overflow-hidden rounded-[1.75rem] ${compact ? "px-4 py-2" : "px-5 py-3"} ${glass}`} style={{ height }} aria-label="School lunch today">
      <h2 className={`flex h-10 shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/15 text-orange-700 dark:text-orange-300"><Sandwich className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="min-w-0 flex-1 truncate">{one ? `${one.label}'s lunch today` : "School lunch today"}</span>
      </h2>
      {one ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center">
          <p className={`truncate leading-tight ${compact ? "text-lg" : "text-xl"}`}>{or(one.day.entrees)}</p>
          {one.day.sides.length > 0 && <p className={`mt-0.5 truncate text-muted-foreground ${compact ? "text-sm" : "text-base"}`}>with {one.day.sides.join(" · ")}</p>}
        </div>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col justify-center">
          {lunches.map(lunch => (
            <li key={lunch.label} className="flex min-w-0 items-center gap-3" style={{ height: MENU_ROW[compact ? "compact" : "normal"] }}>
              <span className="w-24 shrink-0 truncate text-base font-medium text-orange-700 dark:text-orange-300">{lunch.label}</span>
              <span className={`min-w-0 flex-1 truncate ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row}`}>{or(lunch.day.entrees)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

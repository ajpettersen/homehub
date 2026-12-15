import { WeatherEffect } from "@/components/kiosk/KioskWeatherEffect";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { noteScreenTab } from "@/lib/kioskMic";
import {
  Backpack, CalendarClock, CalendarDays, Check, Users,
  Baby, BellRing, ChefHat, ChevronLeft, ChevronRight, Delete, X, Home, ListChecks, Loader2, Moon, Music, PartyPopper, ShoppingCart, Smile, Undo2, UtensilsCrossed, Volume2, Wrench, WifiOff,
  type LucideIcon,
} from "lucide-react";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { isWallScreenApp, openWallScreen, signOut, signedInToApp as checkSignedInToApp, takePairAfterSignIn } from "@/lib/wallScreen";
import { kioskAudioLocked, unlockKioskAudio } from "@/lib/kioskAudio";
import { presetFor, themeBackdropStyle, presetStyle, type KioskBackground } from "@/lib/kioskBackgrounds";
import { applyTheme, themeById } from "@/lib/themes";
import { kioskIsDark, type KioskDisplay } from "@/lib/kioskTheme";
import { timerAlarmFrom, type KioskTimerAlarm } from "@/lib/kioskTimerAlarm";
import { BrandedSplash } from "@/components/brand/BrandedSplash";
import { KioskRadarButton } from "@/components/kiosk/KioskRadar";
import { KioskModeBar } from "@/components/kiosk/KioskModeBar";
import { KIOSK_NAV, KIOSK_ROW, KIOSK_TAP, KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import { useKioskFullscreen } from "@/components/kiosk/useKioskFullscreen";
import { useTabletBatteryReport } from "@/components/kiosk/useTabletBatteryReport";
import {
  ReminderAlerts, activeReminders, minutesSince, reminderTimeLabel, useReminderAnnouncements, type KioskReminder,
} from "@/components/kiosk/KioskReminders";
import { KioskCooking } from "@/components/kiosk/KioskCooking";
import { MAX_TIMERS, TIMER_CARD, TimerAlarm, TimerFocus, TimerGrid, TimerStrip, fitTimers, useKioskTimers, type KioskTimer } from "@/components/kiosk/KioskTimers";
import { VoiceButton, VoiceSheet, useKioskVoice } from "@/components/kiosk/KioskVoice";
import { WakeIndicator, useWakeWord, wakeLabel, withFakeWake } from "@/components/kiosk/KioskWake";
import { MusicTab, useQuickMusic, type QuickMusic } from "@/components/kiosk/KioskMusic";
import { activeDeparture } from "@/components/kiosk/departureTimes";
import { CountdownStrip, DeparturePill, useDeparturePillShowing, DepartureTakeover, type KioskCountdown, type KioskDeparture } from "@/components/kiosk/KioskDepartures";
import { CamerasTile, HOME_ROW_TILE, NARROW_ROW_TILE, MusicTile, TemperatureTile, TilePlaceholder, TileShell, type TileSize } from "@/components/kiosk/KioskHomeTiles";
import { kioskCameraOpen, loadKioskCameras, openKioskCamera, useKioskCameras } from "@/components/kiosk/KioskCameraView";
import type { RingViewCamera } from "@/components/ring/RingLiveView";
import { KioskThermostatsView, useKioskThermostats, type KioskThermostatsData } from "@/components/kiosk/KioskThermostats";
import { FantasyTab, useKioskFantasy, type KioskFantasy } from "@/components/kiosk/KioskFantasy";
import { BabysitterTab, useKioskBabysitter } from "@/components/kiosk/KioskBabysitter";
import { PointsBar, RewardsSheet, type KioskPoints } from "@/components/kiosk/KioskPoints";
import { GroceryAskLine, KID_BAR_HEIGHT, KidRequestSheet, KidRequestsBar, useGroceryOnTheWay, type KioskGroceryRequest, type KioskKid } from "@/components/kiosk/KidRequests";
import { UpForGrabsSheet, type KioskPosting } from "@/components/kiosk/UpForGrabs";
import { KidPicture } from "@/components/kiosk/KidPicture";
import { choreColumns, columnGrid, columnPage, withRecentlyDone } from "@/components/kiosk/kidChoreColumns";
import {
  CalendarTab, PeopleDots, WORK_TITLE, WorkMark, calendarColors, colorOf, isWorkEvent, type CalendarColor, type KioskCalendar, type KioskEvent,
  eventWhen,
} from "@/components/kiosk/KioskCalendar";
import { canPlayInThisBrowser, useWebPlayback } from "@/components/music/useWebPlayback";
import { TodayWeather, WeatherPicture, dayParts, todayWeatherHeight, weatherWord, type KioskWeather } from "@/components/kiosk/KioskWeather";
import { forecastNotable } from "@/components/kiosk/forecastPlan";
import { schoolMorning } from "@/components/kiosk/schoolMorning";
import { SchoolMorningCard, schoolMorningHeight } from "@/components/kiosk/KioskSchoolMorning";
import { SchoolMorningView } from "@/components/kiosk/KioskSchoolMorningView";
import { choresWaitUntil, inMorningWindow, nextMorningDeparture, schoolMorningShowing, schoolMorningWindow, verseHours, verseShowing, type MorningWindow, type SchoolMorningConfig } from "@/components/kiosk/schoolMorningView";
import { HomePillButton, usePopupsShowing, KioskPopups } from "@/components/kiosk/KioskPopups";
import { idleBackToHome, tapTab } from "@/components/kiosk/kioskTabReset";
import { leavePill, leavePopups, rainPopups, routinePill, routinePopups, thermostatPill, thermostatPopups, type PopupItem } from "@/lib/kioskPopups";
import { KioskTabBoundary } from "@/components/kiosk/KioskTabBoundary";
import { KioskTicker, TICKER_HEIGHT, tickerItems } from "@/components/kiosk/KioskTicker";
import { KioskFrame, useFrameSleep } from "@/components/kiosk/KioskFrame";
import { frameScheduledNow, inNightClockHours, type KioskFrame as KioskFrameSettings } from "@/lib/kioskFrame";
import { nightDimFrom } from "@/lib/kioskNight";
import { setWallNightClock, setWallNightSetting } from "@/lib/wallAppNight";
import { KidsSectionSwitch, type KidsSection } from "@/components/kiosk/KioskKids";
import { ColoringSection } from "@/components/kiosk/KioskColoring";
import { DotLabels, dotLabels } from "@/components/kiosk/personDots";
import { KioskAvatar } from "@/components/kiosk/KioskAvatar";
import { AvatarNamesContext, idsByName } from "@/lib/memberAvatars";
import type { KioskNotesBoard } from "@/components/kiosk/KioskNotes";
import { HomeNowStrip } from "@/components/kiosk/KioskHomeNow";
import { WeatherAlertBanner, WEATHER_ALERT_HEIGHT } from "@/components/kiosk/KioskWeatherAlert";
import { activeWeatherAlerts, type KioskWeatherAlert } from "@/components/kiosk/weatherAlerts";
import { HOME_NOW_MAX_ROWS, homeNowHeight, homeNowItems } from "@/lib/kioskHomeNow";
import { RoutinesSection, openRoutinesLeft, useKioskRoutines, type KioskRoutines } from "@/components/kiosk/KioskRoutines";
import { listenForKioskErrors, setCrashReportTab } from "@/lib/kioskCrashReport";
import { isSchoolDay, type KioskSchool } from "@/components/kiosk/KioskLunch";
import { MealsLunchStrip, mealsTabLunch, schoolMenusOn } from "@/components/kiosk/KioskMealsLunch";

interface KioskChore {
  /** `icon`: its picture (a routine icon key: a parent's pick, else guessed from the title); missing from older servers. */
  id: string; title: string; icon?: string; assigneeName: string | null; assigneeColor: string | null;
  assigneeInitials: string | null; dueDate: string | null; isOverdue: boolean; points: number; awaitingApproval: boolean;
}
interface KioskMeal { id: string; dayOfWeek: number; mealType: string; meal: string; hasRecipe?: boolean }
interface KioskMaintenance { id: string; title: string; propertyName: string; nextDueDate: string; isOverdue: boolean }
interface KioskSummary {
  householdName: string;
  /** National Weather Service alerts, most serious first (null = none set up or couldn't read). */
  weatherAlerts?: KioskWeatherAlert[] | null;
  today: string;
  weekStart: string;
  weather: KioskWeather | null;
  /** Tomorrow's meals by date (next week's plan on a Sunday). Missing from older servers. */
  tomorrowMeals?: Array<{ mealType: string; meal: string }>;
  /** Recess time and school lunch (Settings → Calendar & weather). Missing from older servers. */
  school?: KioskSchool | null;
  /** The School morning view: on/off, fallback start, today's kids' Hatch wake-up, breakfast. Missing from older servers. */
  schoolMorning?: SchoolMorningConfig | null;
  photoVersion: string | null;
  /** Whether leaving asks for a PIN. Missing from servers older than the exit PIN. */
  exitPinSet?: boolean;
  /** Missing from servers older than the background presets. */
  background?: KioskBackground;
  /** When the screen is light or dark. Missing from servers older than migration 0067's setting. */
  display?: KioskDisplay;
  /** Falling snow and rain behind Home; missing (an older server) means on. */
  weatherEffects?: boolean;
  /** Settings → Wall screen → Dim at night: the wall app turns the backlight down while the night clock is up. */
  nightDim?: { enabled: boolean; level: number };
  /** How the timer-done alarm sounds; missing from an older server, so defaults then. */
  timerAlarm?: Partial<KioskTimerAlarm> | null;
  /** Kids → Coloring is on (Settings → Wall screen → Coloring pages). */
  coloringPages?: boolean;
  /** The picture frame (Settings → Wall screen → Picture frame): idle timing and/or schedule. Null when off; missing before migration 0095's server. */
  frame?: KioskFrameSettings | null;
  /** The household's colour theme id (lib/themes.ts); the screen wears it like the app. */
  theme?: string;
  meals: KioskMeal[];
  chores: KioskChore[];
  maintenance: KioskMaintenance[];
  reminders: KioskReminder[];
  /** Today's school-run departures and the nearest countdowns (Leaving & countdowns). Missing from older servers. */
  departures?: KioskDeparture[];
  countdowns?: KioskCountdown[];
  /** `pending`: calendars still downloading after a server restart; the next refresh has them. */
  calendar: KioskCalendar;
  /** Kids' chore points and rewards. Null/missing before the points migration. */
  points?: KioskPoints | null;
  /** The household's kids, oldest first. Missing from older servers. */
  kids?: KioskKid[];
  /** Kids' grocery requests waiting for a parent. */
  groceryRequests?: KioskGroceryRequest[];
  /** The family message board (missing from a server that predates it). */
  notes?: KioskNotesBoard;
  /** Bonus chores a kid can take (migration 0077). */
  upForGrabs?: KioskPosting[];
  /** Kids' routines today, progress only (pop-ups and Home's pill; lib/kioskPopups.ts). */
  routines?: unknown[];
}

// Kids holds chores, the kids' fantasy teams and grocery asks, as sections (components/kiosk/KioskKids.tsx).
type Tab = "home" | "sitter" | "calendar" | "kids" | "meals" | "music";
type LoadState =
  | { kind: "loading" }
  | { kind: "needsPairing"; message?: string }
  | { kind: "notConfigured" }
  | { kind: "error"; message: string }
  | { kind: "ready"; summary: KioskSummary };

const REFRESH_MS = 60_000;
/** While a calendar is still downloading (right after a server restart), check back sooner. */
const PENDING_REFRESH_MS = 10_000;
const BACK_TO_HOME_MS = 2 * 60_000;
const NO_REMINDERS: KioskReminder[] = [];
const NIGHT_PEEK_MS = 2 * 60_000;
const MEAL_ORDER = ["breakfast", "lunch", "dinner"];
// Meal plans store 0 = Sunday; the screen lists weeks starting Monday.
const WEEK_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Tab bar buttons: tall with the label under the icon, or one slim row on a short window (wide enough for both side by side). */
const NAV_BUTTON = KIOSK_NAV.button;
const NAV_ICON = KIOSK_NAV.icon;

const TABS: Array<{ id: Tab; label: string; Icon: LucideIcon }> = [
  { id: "home", label: "Home", Icon: Home },
  { id: "calendar", label: "Calendar", Icon: CalendarDays },
  { id: "kids", label: "Kids", Icon: Smile },
  { id: "meals", label: "Meals", Icon: UtensilsCrossed },
  { id: "music", label: "Music", Icon: Music },
  // Only while a parent has the Babysitter tab switched on (People → Babysitter info).
  // Last, so switching it on never moves the tabs the kids know by place (family survey, 2026-12-15).
  { id: "sitter", label: "Sitter", Icon: Baby },
];

/** Open-Meteo gives sunrise/sunset as local wall-clock text like "2026-10-07T18:24". */
function clockTime(localIso: string | null): string | null {
  const match = localIso ? /T(\d{2}):(\d{2})/.exec(localIso) : null;
  if (!match) return null;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() + days);
  return getLocalDateOnly(date);
}

function dayHeading(dateOnly: string, today: string): string {
  if (dateOnly === today) return "Today";
  if (dateOnly === addDays(today, 1)) return "Tomorrow";
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

function shortDay(dateOnly: string, today: string): string {
  if (dateOnly === today || dateOnly === addDays(today, 1)) return dayHeading(dateOnly, today);
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function eventsOnDay(events: KioskEvent[], day: string): KioskEvent[] {
  return events.filter(event => {
    if (event.allDay) {
      const lastDay = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
      return event.start <= day && day <= lastDay;
    }
    return getLocalDateOnly(new Date(event.start)) === day;
  }).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
}

function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Frosted glass over the full-screen background: white by day, dark at night. */
// Tinted with the household theme's card and page colours.
// Tinted with the household theme: its page colour (a pastel on the bright themes) and a border from its glow.
const GLASS = "border border-[hsl(var(--glow-a)/0.7)] bg-background/78 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-background/60";
const ON_PHOTO = "text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]";

// Icon chips: the theme's own colours for the main ones, so the screen wears the theme.
const TONES = {
  primary: "bg-primary/12 text-primary",
  secondary: "bg-secondary text-secondary-foreground",
  accent: "bg-accent text-accent-foreground",
  sky: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
  green: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  violet: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
};
type Tone = keyof typeof TONES;

/** Card padding plus its title row. */
const CARD_CHROME = 78;

/** A glass card whose body fills the space it's given (for lists that fit, never scroll). */
function Card({ title, Icon, children, className = "", tone = "primary", aside, rows }: {
  title: string; Icon: LucideIcon; children: React.ReactNode; className?: string; tone?: Tone; aside?: React.ReactNode;
  /** For a card that grows into free space: never taller than these rows need, so the photo shows around it. */
  /** `full`: the screen has room for every row, so ask for it (a card sized by its own content would otherwise stay as small as it first measured). */
  rows?: { count: number; height: number; cap?: boolean; full?: boolean };
}) {
  const maxHeight = rows?.cap ? CARD_CHROME + Math.max(1, rows.count) * rows.height : undefined;
  // Never squeezed below its first row (plus "+N more"), so a card can't end up all title.
  const minHeight = !rows ? undefined
    : rows.full && rows.count > 0 ? CARD_CHROME + rows.count * rows.height
    : CARD_CHROME + (rows.count === 0 ? 52 : rows.height + (rows.count > 1 ? MORE_ROW : 0));
  return (
    <section className={`flex min-h-0 shrink-0 flex-col rounded-[1.75rem] px-5 pb-3 pt-4 ${GLASS} ${className}`} style={{ maxHeight, minHeight }}>
      <h2 className={`mb-2 flex shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES[tone]}`}><Icon className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="flex-1">{title}</span>
        {aside}
      </h2>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className={`py-2 text-muted-foreground ${KIOSK_TEXT.body}`}>{children}</p>;
}

/**
 * The screen's shape. The wall tablet is tall, but the same page opens on
 * laptops and wide monitors, so layouts check these instead of assuming.
 */
interface ScreenShape {
  short: boolean;
  wide: boolean;
  /** A short laptop window: slimmer clock, tab bar, pagers and sheets so the content keeps its room. */
  compact: boolean;
  /** Tall enough (the portrait tablet) for full-size reminder cards stacked above the tab. */
  tall: boolean;
}
function useScreenShape(): ScreenShape {
  const read = () => ({
    short: window.innerHeight < 900,
    wide: window.innerWidth > window.innerHeight * 1.15,
    compact: window.innerHeight < 680,
    tall: window.innerHeight >= 1100,
  });
  const [shape, setShape] = useState<ScreenShape>(read);
  useEffect(() => {
    const update = () => setShape(current => {
      const next = read();
      return next.short === current.short && next.wide === current.wide && next.compact === current.compact && next.tall === current.tall ? current : next;
    });
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return shape;
}

/** The height of an element, kept current as the screen around it changes (banners, timers…). */
function useHeight<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, height];
}

const MORE_ROW = 48;

/**
 * As many rows as fit, never a scrollbar. When some don't fit, the last row
 * becomes `more(hidden)` (e.g. a button to the tab that shows them all).
 */
function FitList<T>({ items, rowHeight, keyOf, render, more }: {
  items: T[]; rowHeight: number; keyOf: (item: T) => string; render: (item: T) => React.ReactNode; more: (hidden: number) => React.ReactNode;
}) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const overflow = height > 0 && items.length * rowHeight > height;
  const shown = overflow ? items.slice(0, Math.max(1, Math.floor((height - MORE_ROW) / rowHeight))) : items;
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
      <ul>
        {shown.map(item => <li key={keyOf(item)} style={{ height: rowHeight }} className="flex items-center">{render(item)}</li>)}
        {overflow && <li style={{ height: MORE_ROW }} className="flex items-center">{more(items.length - shown.length)}</li>}
      </ul>
    </div>
  );
}

function MoreButton({ hidden, label, onClick }: { hidden: number; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-12 w-full items-center gap-2 rounded-2xl px-3 text-base font-semibold text-primary active:bg-primary/10">
      + {hidden} more <span className="font-normal text-muted-foreground">· {label}</span> <ChevronRight className="ml-auto h-6 w-6" />
    </button>
  );
}

interface PagedRow { key: string; height: number; node: React.ReactNode; heading?: boolean }
const PAGER_HEIGHT = 72;
const COMPACT_PAGER_HEIGHT = 60;

/**
 * Rows split into pages that each fit, with big Back/Next buttons instead of
 * scrolling. A heading (a day, a person) is repeated at the top of a page
 * that continues its group, and never left alone at the bottom of one.
 * `pager`: "below" (the default), "compact" (a slimmer bar below, for short
 * windows) or "side" (a column on the right, for short and wide windows,
 * where height is scarce and width isn't).
 */
function PagedList({ rows, resetKey, pager = "below" }: { rows: PagedRow[]; resetKey?: string; pager?: "below" | "compact" | "side" }) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [resetKey]);
  const side = pager === "side";
  const pagerHeight = side ? 0 : pager === "compact" ? COMPACT_PAGER_HEIGHT : PAGER_HEIGHT;

  const pages = useMemo(() => {
    if (height <= 0) return [rows];
    const total = rows.reduce((sum, row) => sum + row.height, 0);
    const budget = total > height ? height - pagerHeight : height;
    const result: PagedRow[][] = [];
    let current: PagedRow[] = [];
    let used = 0;
    let heading: PagedRow | null = null;
    const nextPage = () => { if (current.length) result.push(current); current = []; used = 0; };
    rows.forEach((row, index) => {
      if (row.heading) {
        heading = row;
        const following = rows[index + 1];
        const needs = row.height + (following && !following.heading ? following.height : 0);
        if (used + needs > budget) nextPage();
      } else if (used + row.height > budget) {
        nextPage();
        if (heading) { current.push({ ...heading, key: `${heading.key}-again` }); used += heading.height; }
      }
      current.push(row);
      used += row.height;
    });
    nextPage();
    return result.length ? result : [[]];
  }, [rows, height, pagerHeight]);

  const shown = Math.min(page, pages.length - 1);
  const button = `flex items-center justify-center gap-2 rounded-2xl text-base font-semibold disabled:opacity-35 ${side ? "h-12 w-full" : pager === "compact" ? "h-12 flex-1" : "h-12 flex-1"}`;
  return (
    <div ref={ref} className={`flex min-h-0 flex-1 overflow-hidden ${side ? "flex-row gap-5" : "flex-col"}`}>
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        {pages[shown].map(row => <div key={row.key} style={{ height: row.height }} className="flex items-center">{row.node}</div>)}
      </div>
      {pages.length > 1 && (
        <div style={side ? undefined : { height: pagerHeight }} className={`flex shrink-0 items-center gap-3 ${side ? "w-40 flex-col justify-center" : "pt-2"}`}>
          <button type="button" disabled={shown === 0} onClick={() => setPage(shown - 1)} className={`${button} bg-muted/70 active:bg-muted`}>
            <ChevronLeft className="h-6 w-6" /> Back
          </button>
          <span className="w-24 text-center text-base font-medium tabular-nums text-muted-foreground">{shown + 1} of {pages.length}</span>
          <button
            type="button"
            disabled={shown >= pages.length - 1}
            onClick={() => setPage(shown + 1)}
            className={`${button} bg-primary text-primary-foreground active:bg-primary/90`}
          >
            Next <ChevronRight className="h-6 w-6" />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * How a tab's PagedList should place its Back/Next buttons on this screen:
 * beside the list on any short, wide screen (a landscape tablet has width to
 * spare and no height), so a pager bar never costs a row there.
 */
function pagerFor(shape: ScreenShape): "below" | "compact" | "side" {
  if (shape.short && shape.wide) return "side";
  return shape.compact ? "compact" : "below";
}

/**
 * Lets a chore row check itself off, and undo that for a few seconds
 * (api-server lib/kioskChoreUndo.ts); null where the screen can't (it never is today).
 * `recent`: chores checked off here moments ago, still shown, with Undo.
 */
interface ChoreActions {
  complete: (chore: KioskChore) => Promise<string | null>;
  undo: (id: string) => Promise<string | null>;
  recent: ReadonlySet<string>;
}
const ChoreActionsContext = createContext<ChoreActions | null>(null);
const CONFIRM_MS = 4_000;
/** How long Undo shows after Done (the server allows a little longer, for a slow network). */
const UNDO_SHOW_MS = 10_000;

/**
 * Done (tap, then tap again to confirm), then Undo for a few seconds.
 * `tile`: the Kids tab's narrow columns, where it's a round button with just
 * the check (words only once it's confirming or undoing).
 */
function DoneButton({ chore, tile = false }: { chore: KioskChore; tile?: boolean | "narrow" }) {
  const actions = useContext(ChoreActionsContext);
  const [step, setStep] = useState<"idle" | "confirm" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  const justDone = !!actions?.recent.has(chore.id);

  useEffect(() => {
    if (step !== "confirm") return;
    const timer = window.setTimeout(() => setStep("idle"), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [step]);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [error]);

  if (!actions || chore.awaitingApproval) return null;
  const onTap = async () => {
    if (justDone) {
      if (step === "saving") return;
      setStep("saving");
      const problem = await actions.undo(chore.id);
      setStep("idle");
      if (problem) setError(problem);
      return;
    }
    if (step === "idle") { setError(null); setStep("confirm"); return; }
    if (step !== "confirm") return;
    setStep("saving");
    const problem = await actions.complete(chore);
    setStep("idle");
    if (problem) setError(problem);
  };
  const errorLine = error && <p role="alert" className={`${tile ? "max-w-[8rem] text-xs" : "max-w-[11rem] text-sm"} font-semibold leading-tight text-destructive`}>{error}</p>;
  if (justDone) {
    return (
      <div className="flex shrink-0 items-center gap-2">
        {errorLine}
        <button
          type="button"
          onClick={() => void onTap()}
          disabled={step === "saving"}
          aria-label={`Undo: ${chore.title} isn't done`}
          className={`flex min-h-12 items-center rounded-full border-2 border-amber-500/60 bg-amber-50 font-semibold text-amber-900 active:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-200 ${tile === "narrow" ? "gap-1 px-2.5 text-sm" : tile ? "gap-2 px-3 text-base" : "gap-2 px-4 text-base"}`}
        >
          {step === "saving" ? <Loader2 className="h-6 w-6 animate-spin" /> : <Undo2 className="h-6 w-6" />}
          Undo
        </button>
      </div>
    );
  }
  const label = step === "idle" ? "Done" : step === "confirm" ? (tile ? "Sure?" : "Tap to confirm") : "Saving";
  return (
    <div className="flex shrink-0 items-center gap-2">
      {errorLine}
      <button
        type="button"
        onClick={() => void onTap()}
        disabled={step === "saving"}
        aria-label={step === "confirm" ? `Confirm ${chore.title} is done` : `Mark ${chore.title} done`}
        className={`flex min-h-12 items-center justify-center gap-2 rounded-full text-base font-semibold transition-colors ${tile && step === "idle" ? (tile === "narrow" ? "w-12" : "w-14 min-h-14") : tile === "narrow" ? "px-3" : "px-4"} ${step === "idle"
          ? "border-2 border-emerald-500/40 text-emerald-700 active:bg-emerald-500/10 dark:text-emerald-400"
          : "bg-emerald-600 text-white shadow-md shadow-emerald-600/30"}`}
      >
        {step === "saving" ? <Loader2 className="h-6 w-6 animate-spin" /> : <Check className={tile && step === "idle" ? (tile === "narrow" ? "h-7 w-7" : "h-8 w-8") : "h-6 w-6"} />}
        {!(tile && step === "idle") && label}
      </button>
    </div>
  );
}

/** A person's dot: their photo, else their letters (distinct across the household, components/kiosk/personDots.ts), or for no one in particular, "Anyone". */
function Avatar({ name, initials, color, size = "h-10 w-10 text-sm" }: { name: string | null; initials: string | null; color: string | null; size?: string }) {
  if (name) return <KioskAvatar name={name} initials={initials} color={color} className={`shrink-0 font-semibold ${size}`} decorative={false} />;
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-muted-foreground ${size}`} aria-label="Anyone">
      <Users className="h-[55%] w-[55%]" aria-hidden="true" />
    </span>
  );
}

const CHORE_ROW = KIOSK_ROW.normal;
function ChoreRow({ chore, showPerson = true }: { chore: KioskChore; showPerson?: boolean }) {
  const justDone = !!useContext(ChoreActionsContext)?.recent.has(chore.id);
  return (
    <div className="flex w-full items-center gap-3 border-b border-border/60 last:border-0" style={{ height: CHORE_ROW }}>
      {showPerson && <Avatar name={chore.assigneeName} initials={chore.assigneeInitials} color={chore.assigneeColor} />}
      <KidPicture icon={chore.icon} size="sm" done={justDone} />
      <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.row} ${justDone ? "text-muted-foreground line-through" : ""}`}>{chore.title}</span>
      {chore.awaitingApproval && <span className="shrink-0 rounded-full bg-amber-100 px-3 py-1 text-sm font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">Check pending</span>}
      {chore.isOverdue && <span className="shrink-0 rounded-full bg-destructive/10 px-3 py-1 text-sm font-medium text-destructive">Overdue</span>}
      <DoneButton chore={chore} />
    </div>
  );
}

/** The house photo or a preset, covering the whole screen behind everything. */
function Backdrop({ summary, isDay, calm, now }: { summary: KioskSummary; isDay: boolean; calm: boolean; now: Date }) {
  // No choice saved (or a photo that's gone): the household theme's own background.
  const background = summary.background ?? (summary.photoVersion ? "photo" : "theme");
  const usePhoto = background === "photo" && !!summary.photoVersion;
  const themed = !usePhoto && (background === "theme" || background === "photo");
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      {usePhoto ? (
        <img
          src={`/api/kiosk/photo?v=${encodeURIComponent(summary.photoVersion ?? "")}`}
          alt=""
          className="h-full w-full scale-105 object-cover motion-safe:animate-[kiosk-drift_60s_ease-in-out_infinite_alternate]"
        />
      ) : (
        <div className="h-full w-full" style={themed ? themeBackdropStyle(themeById(summary.theme), isDay) : presetStyle(presetFor(summary.background, now), isDay)} />
      )}
      {/* Shade the top for the clock and, on the busier tabs, everything a little more. */}
      {/* The theme background keeps its clock side deep already, so it needs only a little, or the pastels go murky. */}
      <div className={`absolute inset-0 bg-gradient-to-b transition-colors duration-700 ${isDay ? (themed ? "from-black/25 via-transparent to-black/5" : "from-black/50 via-black/10 to-black/35") : "from-black/65 via-black/30 to-black/60"}`} />
      <div className={`absolute inset-0 bg-black transition-opacity duration-700 ${calm ? "opacity-25" : "opacity-0"}`} />
    </div>
  );
}

/**
 * Clock, date and weather straight on the photo. Big on Home, smaller
 * elsewhere, and one slim line on a short window so it never crowds the content.
 */
function TopBar({ now, size }: { now: Date; size: "big" | "normal" | "compact" }) {
  const [time, meridiem] = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).split(" ");
  const big = size === "big";
  const compact = size === "compact";
  return (
    <header className={`flex shrink-0 justify-between gap-4 px-7 ${compact ? "items-center pb-2 pt-1.5" : big ? "items-start pb-4 pt-4" : "items-start pb-3 pt-3"} ${ON_PHOTO}`}>
      <HoldToExit className={compact ? "flex min-w-0 flex-wrap items-baseline gap-x-4" : ""}>
        <p className={`font-serif font-medium leading-[0.9] tracking-tight tabular-nums ${big ? "text-[5rem]" : compact ? "text-4xl" : "text-5xl"}`}>
          {time}<span className={`ml-2 font-normal tracking-normal text-white/80 ${big ? "text-3xl" : "text-xl"}`}>{meridiem}</span>
        </p>
        <p className={`truncate font-medium text-white/90 ${big ? "mt-2 text-xl" : compact ? "text-lg" : "mt-1 text-lg"}`}>
          {now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
        </p>
      </HoldToExit>
      {/* Weather lives on Home only. */}
    </header>
  );
}

/** "HH:MM" on the screen's clock, for putting events and reminders in one list. */
function localClock(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

type TodayItem =
  | { kind: "event"; key: string; sort: string; event: KioskEvent }
  | { kind: "reminder"; key: string; sort: string; reminder: KioskReminder }
  | { kind: "maintenance"; key: string; sort: string; task: KioskMaintenance };

/** `day`: the day the row is listed under (today or tomorrow), for "Starts" / "Last day". */
function TodayRow({ item, now, today, day = today, colors, compact = false }: { item: TodayItem; now: Date; today: string; day?: string; colors: Map<string, CalendarColor>; compact?: boolean }) {
  if (item.kind === "event") {
    const isPast = !item.event.allDay && new Date(item.event.end ?? item.event.start) <= now;
    const color = colorOf(colors, item.event);
    const work = isWorkEvent(item.event);
    return (
      <div style={color.vars} className={`flex w-full items-center ${compact ? "gap-3" : "gap-4"} ${isPast ? "opacity-45" : ""}`}>
        <span className={`h-8 w-1.5 shrink-0 rounded-full ${color.dot} ${work ? "opacity-60" : ""}`} />
        <span className={`shrink-0 ${KIOSK_TEXT.meta} ${compact ? "w-[5.25rem]" : "w-24"} ${color.text}`}>{eventWhen(item.event, day, now)}</span>
        {work && <WorkMark className="h-5 w-5" />}
        <span className={`min-w-0 flex-1 truncate ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} ${work ? WORK_TITLE : ""}`}>{item.event.title}</span>
        <PeopleDots event={item.event} className="h-3.5 w-3.5" />
      </div>
    );
  }
  if (item.kind === "reminder") {
    const { reminder } = item;
    const due = !reminder.doneToday && minutesSince(reminder.time, now) >= 0;
    return (
      <div className={`flex w-full items-center ${compact ? "gap-3" : "gap-4"} ${reminder.doneToday ? "opacity-45" : ""}`}>
        {/* Takes the event bar's 6px, so the time and title line up with the events' (overhanging into the gap, not out of the list). */}
        <BellRing className={`-mr-[10px] h-4 w-4 shrink-0 ${due ? "text-violet-600 dark:text-violet-400" : "text-muted-foreground"}`} />
        <span className={`${compact ? "w-[5.25rem]" : "w-24"} shrink-0 ${KIOSK_TEXT.meta} text-violet-600 dark:text-violet-400`}>{reminderTimeLabel(reminder.time)}</span>
        <span className={`min-w-0 flex-1 truncate ${compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} ${reminder.doneToday ? "line-through" : ""}`}>{reminder.title}</span>
        {reminder.personName && <Avatar name={reminder.personName} initials={reminder.personInitials} color={reminder.personColor} size="h-9 w-9 text-sm" />}
        {reminder.doneToday && <Check className="h-6 w-6 shrink-0 text-emerald-600" aria-label="Done" />}
      </div>
    );
  }
  const { task } = item;
  return (
    <div className="flex w-full items-center gap-4">
      <Wrench className="h-5 w-5 shrink-0 text-muted-foreground" />
      <span className={`w-24 shrink-0 ${KIOSK_TEXT.meta} ${task.isOverdue ? "text-destructive" : "text-muted-foreground"}`}>
        {task.isOverdue ? "Overdue" : shortDay(task.nextDueDate, today)}
      </span>
      <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.row}`}>{task.title}</span>
    </div>
  );
}

/** Home: a calm glance that fills the screen. Fixed heights, so it can be fitted exactly. */
const HOME_GAP = 12;
/** Home shorter than this (in px, the tab's own area) keeps the top band to one line. */
const HOME_SHORT_BELOW = 700;
const HOME_ROW = KIOSK_ROW;
const HOME_DAY_HEADING = 36;
/** "Coming up" card padding plus its title row (which holds the "+N more" button): pt-3 + h-12 + mb-0.5 + pb-3, compact pt-2 + h-12 + pb-2. */
const HOME_CARD_CHROME = { normal: 74, compact: 64 };
const HOME_TILES = { normal: 80, compact: 68 };
/** The clock and weather never get less than this; whatever Home doesn't need also goes to them. */
/** compactWide: a short landscape window (1280x650 under the Kiosk mode strip) still fits the clock, date and weather in a line at 108. */
const HERO_MIN = { tall: 200, wide: 150, compact: 96, compactWide: 108 };
/**
 * Landscape: the clock, date and weather take just this much at the top of
 * the left column (the owner found the old, stretchy hero mostly blank
 * space); what's left goes to the forecast, today's chores and dinner.
 */
const HERO_WIDE = 156;
/** On a bigger landscape screen (the 12.7" tablet, a monitor) the clock gets this share of Home's height instead, when that's more. */
const HERO_WIDE_SHARE = 0.18;
/** From this width, "Coming up" (long titles) gets the wider column: 5 to 6. */
const HOME_WIDE_SPLIT_MIN_WIDTH = 1400;
/** The tile row has five slots from this width of Home (a window about 32 px wider); narrower, four. */
const HOME_FIVE_TILES_MIN_WIDTH = 1200;
/** "Coming up" takes as many rows as its column has room for (the owner found a 5-row cap left Home looking empty). */
const HOME_COMING_UP_MAX = Number.POSITIVE_INFINITY;
/** A quiet "Coming up" ends this far under its last row. */
const COMING_UP_ROOM = 16;
/** Pills on the clock (thermostat, bus, leave-by, routine), most urgent first. */
const HOME_PILLS_MAX = 2;
/** The Today card: padding, tonight's dinner (one row), the "Chores today" title, then whole chore rows. */
const TODAY_PAD = { normal: 24, compact: 16 };
const TODAY_HEAD = 44;
/** On a school morning or a short window the chores list can shrink to this many rows (plus "+N more"). */
const TODAY_MIN_ROWS = 2;
function todayCardHeight(compact: boolean, choreRows: number): number {
  return TODAY_PAD[compact ? "compact" : "normal"] + KIOSK_ROW[compact ? "compact" : "normal"] + TODAY_HEAD + choreRows * CHORE_ROW;
}
/** Landscape with the forecast folded away: the clock gets this share of the column instead. */
const HERO_WIDE_FOLDED_SHARE = 0.3;
/**
 * Portrait with something coming up: the clock takes this share of Home on a
 * busy day, up to the larger share on a quiet one, and the cards fill the rest.
 */
const HERO_TALL_SHARE = { busy: 0.22, quiet: 0.34 };
/** Morning, midday and evening need about this much width. */
const FORECAST_MIN_WIDTH = 400;
/** Wide screens: a column at least this wide puts the weather beside the clock rather than under it. */
const HERO_SIDE_BY_SIDE_MIN_WIDTH = 560;
/** The hero height that fits two rows of pills plus the "Kiosk mode" label in its corner (48 + 8 + 48 + 8 + 28, py-2); its "hold the clock" line adds 16. */
const HERO_CORNER_THREE_ROWS = 156;
/** The corner's rows one under another: py-2 plus each row and the 8 px gaps between them (pills and the Radar button are 48 px). */
function heroCornerHeight(rows: number[]): number {
  return 16 + rows.reduce((sum, row) => sum + row, 0) + Math.max(0, rows.length - 1) * 8;
}

/** Width and height of an element, kept current. */
function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSize(current => current.width === element.clientWidth && current.height === element.clientHeight
      ? current : { width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/**
 * `heading`: a day name, never left alone at the bottom. `note`: text that
 * isn't an item (not counted in "+N more"). `work`: a work event, which only
 * gets a slot once every family thing that day has one. `day`: the item's
 * date, so "+N more" can open the Calendar page that has them.
 */
/** `extra`: later in the week, only to fill space left over; never counted in "+N more". */
interface HomeRow { key: string; height: number; heading?: boolean; note?: boolean; work?: boolean; today?: boolean; day?: string; extra?: boolean; node: React.ReactNode }
interface HomeFit { shown: HomeRow[]; hidden: number; hiddenWork: number; height: number; firstHiddenDay: string | null }

const isHomeItem = (row: HomeRow) => !row.heading && !row.note;

/** The rows that fit in `space` (at most `maxItems` items), in order, never ending on a lone heading. */
function fitInOrder(rows: HomeRow[], space: number, maxItems: number): { shown: HomeRow[]; height: number } {
  const shown: HomeRow[] = [];
  let used = 0;
  let items = 0;
  for (const row of rows) {
    if (used + row.height > space || (isHomeItem(row) && items >= maxItems)) break;
    shown.push(row);
    used += row.height;
    if (isHomeItem(row)) items += 1;
  }
  while (shown.length && shown[shown.length - 1].heading) used -= shown.pop()!.height;
  return { shown, height: used };
}

/**
 * What fits, family first: while a family thing on some day (today, tomorrow)
 * doesn't fit, that day's last-shown work event gives up its slot. Hidden
 * ones are counted apart, so the card can say "+2 more · +3 work".
 */
function fitHomeRows(rows: HomeRow[], space: number, maxItems: number): HomeFit {
  let candidates = rows;
  let fit = fitInOrder(candidates, space, maxItems);
  for (;;) {
    const shownKeys = new Set(fit.shown.map(row => row.key));
    const daysMissingFamily = new Set(candidates
      .filter(row => row.day && !row.extra && isHomeItem(row) && !row.work && !shownKeys.has(row.key))
      .map(row => row.day));
    const lastWork = [...fit.shown].reverse().find(row => row.work && !row.extra && row.day && daysMissingFamily.has(row.day));
    if (!lastWork) break;
    candidates = candidates.filter(row => row !== lastWork);
    fit = fitInOrder(candidates, space, maxItems);
  }
  const shownKeys = new Set(fit.shown.map(row => row.key));
  const left = rows.filter(row => isHomeItem(row) && !row.extra && !shownKeys.has(row.key));
  return { ...fit, hidden: left.filter(row => !row.work).length, hiddenWork: left.filter(row => row.work).length, firstHiddenDay: left.find(row => row.day)?.day ?? null };
}

/**
 * The clock, date and weather, straight on the photo. They take whatever
 * height Home has left and scale to it (container units), so a quiet day
 * gets a big clock instead of empty glass.
 */
/** "Holden's birthday · in 5 days": the nearest countdown, for the line under the clock's date. */
function countdownWhen(daysLeft: number): string {
  return daysLeft <= 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
}

function HomeHero({ summary, now, stacked, height, modeLabel = false, pills, pillCount = 0 }: {
  summary: KioskSummary; now: Date;
  /** How many pills `pills` holds (the corner stacks them in a column when the hero is tall enough for all of them). */
  pillCount?: number;
  /** Small pills for things still going on (the bus, a routine, a thermostat): top right, or bottom right when the "Kiosk mode" label is up there. */
  pills?: React.ReactNode;
  /** The fading "Kiosk mode" label lives on the hero's empty right side (Home, every shape). */
  modeLabel?: boolean;
  /** A fixed height (portrait with cards to fill); otherwise it takes whatever Home has left. */
  height?: number;
  /** Wide screens: the hero is a column, so the weather goes under the date. */
  stacked: boolean;
}) {
  const { weather } = summary;
  const canExit = useContext(ExitContext) !== undefined;
  // Only the nearest countdown, one quiet line (the Calendar tab has them all).
  const countdown = (summary.countdowns ?? []).filter(item => item.daysLeft >= 0).sort((a, b) => a.daysLeft - b.daysLeft)[0];
  // The right corner holds the fading "Kiosk mode" label and the pills, in one column so they never overlap:
  // at the top when the weather sits under the clock (its row and the Radar button run along the bottom),
  // at the bottom when the weather is beside the clock (the Radar button is up by the temperature).
  const atTop = stacked;
  const label = modeLabel && <KioskModeBar exitHint={canExit} inHero="inline" />;
  // Its own column beside the clock (not laid over it), so a short hero can never put a pill on the Radar button.
  // Beside the clock, the Radar button joins that column too, so the clock keeps the width it had.
  // A short hero (a short window's 108 px) has room for two rows in its corner and nothing more. There the rows
  // fill from the top, pills first (they're the urgent things; the forecast card and the rain pop-up also say
  // rain), so a third row is cut off whole below the hero instead of a pill being cut off at its top
  // (two 48 px rows and their gap fill 104 of the 108 px, hence the slimmer padding).
  const short = !stacked && height !== undefined && height < HERO_CORNER_THREE_ROWS + (canExit ? 16 : 0);
  const radarInCorner = !stacked && !!(label || pills) && !!weather?.radar;
  // A column is as wide as its widest item (a pill, ~180 px); a wrapping row is as wide as its items side by side
  // (~280 px), which took the width the clock and weather need (2026-12-14, the bigger clock). So: one column when
  // the hero is tall enough, counted from what is really there; else the Radar button and the label share the
  // column's last row (a 198 px hero with two pills cut the Radar button off at its top as a wrapping row).
  const labelHeight = label ? 28 + (canExit ? 16 : 0) : 0;
  const pillRows = Array.from({ length: pillCount }, () => 48);
  const radarRow = radarInCorner ? [48] : [];
  const labelRow = label ? [labelHeight] : [];
  const fits = (rows: number[]) => !stacked && !short && height !== undefined && height >= heroCornerHeight(rows);
  const column = fits([...radarRow, ...pillRows, ...labelRow]);
  const pairedColumn = !column && radarInCorner && !!label && fits([...pillRows, Math.max(48, labelHeight)]);
  const corner = (label || pills) && (
    // Beside the clock a short hero's items wrap into rows (width for height) rather than one tall column.
    // A column is no wider than a pill (16rem): their max-w-[min(16rem,100%)] doesn't count when the column sizes
    // itself, so a long pill's full text made it 45% wide.
    <div className={`z-20 flex shrink-0 gap-2 ${short ? "py-0.5" : "py-2"} ${atTop ? "max-w-[45%] flex-col items-end self-start"
      : column ? "max-w-[min(45%,16rem)] flex-col items-end justify-end self-stretch"
      // The label with its "hold the clock" line plus the Radar button is ~266 px.
      : pairedColumn ? "max-w-[min(45%,17rem)] flex-col items-end justify-end self-stretch"
      : short ? "max-w-[45%] flex-wrap content-start items-start justify-end self-stretch"
      : "max-w-[45%] flex-wrap content-end items-end justify-end self-stretch"}`}>
      {atTop ? <>{label}{pills}</>
        : short ? <>{pills}{radarInCorner && <KioskRadarButton show />}{label}</>
        : pairedColumn ? <>{pills}<div className="flex items-end gap-2">{label}<KioskRadarButton show /></div></>
        : <>{radarInCorner && <KioskRadarButton show />}{pills}{label}</>}
    </div>
  );
  // The clock and weather size themselves against what the corner leaves (container units).
  const frame = (body: React.ReactNode) => (
    <section className={`relative flex min-h-0 min-w-0 gap-2 overflow-hidden px-3 ${height ? "shrink-0" : "flex-1"} ${ON_PHOTO}`} style={{ height }} aria-label="Clock and weather">
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col justify-center" style={{ containerType: "size" }}>{body}</div>
      {corner}
    </section>
  );
  const [time, meridiem] = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).split(" ");
  // With no weather beside it, the clock can take more of the width.
  // Capped well below the old 18rem: big enough to read across the kitchen, not a poster.
  // The Radar button (fixed, ~114 px) beside the temperature takes width the clock would use: without the
  // extra cap, "12:58 PM" and "-12°" on a 1280×600 window ran the clock under the weather.
  const radarWidth = weather?.radar && !radarInCorner ? "calc(26cqw - 3rem), " : "";
  // Beside the weather, the widest time ("12:58 PM", about 2.55 clocks wide) plus the gap and the weather (about
  // 9.5 of its font: an icon, "-12°" and "Now: Partly cloudy"; the Radar button beside the temperature adds ~8rem)
  // must fit the width, or the clock runs under the weather (2026-12-14: 27cqw alone overlapped by 58 px at 1472×920).
  const gap = "clamp(1.5rem, 4cqw, 3rem)";
  const besideWeather = weather
    ? `calc((100cqw - ${gap} - 9.5 * max(1rem, min(1.25rem, 3.2cqw))${weather.radar && !radarInCorner ? " - 8rem" : ""}) / 2.55), calc((100cqw - ${gap}) / 3.7), `
    : "";
  const clock = stacked ? "min(50cqh, 33cqw, 11rem)" : `min(58cqh, ${weather ? 27 : 33}cqw, ${besideWeather}${radarWidth}12rem)`;
  const date = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  // When pills or the weather leave the clock little width, "Mon, Dec 14" rather than "Monday, December …".
  const shortDate = now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  // Under the clock and the weather together (the clock's own width cut it to "Holden's …").
  const countdownLine = countdown && (
    // Gone when the hero is too short to spare the line.
    <p className="mt-[0.4em] flex min-w-0 items-center gap-[0.35em] font-medium leading-tight text-white/85 [@container(max-height:140px)]:hidden" style={{ fontSize: `max(1rem, calc(${clock} * 0.14))` }} aria-label="Countdown">
      {countdown.emoji ? <span aria-hidden="true">{countdown.emoji}</span> : <CalendarClock className="h-[1em] w-[1em] shrink-0" aria-hidden="true" />}
      <span className="min-w-0 truncate">{countdown.name}</span>
      <span className="shrink-0 tabular-nums text-white/70">· {countdownWhen(countdown.daysLeft)}</span>
    </p>
  );
  const clockText = (
    <HoldToExit>
      <p className="font-serif font-medium leading-[0.9] tracking-tight tabular-nums" style={{ fontSize: clock }}>
        {time}<span className="ml-[0.12em] font-normal tracking-normal text-white/80" style={{ fontSize: `calc(${clock} * 0.3)` }}>{meridiem}</span>
      </p>
      <p className="mt-[0.25em] truncate font-medium leading-tight text-white/90" style={{ fontSize: `max(1.125rem, calc(${clock} * 0.19))` }}>
        <span className={stacked ? "" : "[@container(max-width:520px)]:hidden"}>{date}</span>
        {!stacked && <span className="hidden [@container(max-width:520px)]:inline">{shortDate}</span>}
      </p>
    </HoldToExit>
  );
  if (stacked) {
    return frame(
        <div className="relative min-w-0">
          {clockText}
          {weather && (
            <div className="mt-[0.6em] flex min-w-0 items-center gap-[0.5em]" style={{ fontSize: `max(1rem, calc(${clock} * 0.12))` }}>
              <WeatherPicture code={weather.code} isDay={weather.isDay} className="h-[2.6em] w-[2.6em] drop-shadow-md" />
              <span className="font-serif text-[2.4em] font-medium leading-none tabular-nums">{weather.temperatureF}°</span>
              <span className="min-w-0 truncate font-medium leading-snug">Now: {weatherWord(weather.code, weather.isDay)}<br />High {weather.highF}° · Low {weather.lowF}°</span>
              {/* Only when the server says rain or storms are near; gone when the hero is too short for it. */}
              <KioskRadarButton show={weather.radar} className="ml-[0.5em] [@container(max-height:180px)]:hidden" />
            </div>
          )}
          {countdownLine}
        </div>
    );
  }
  return frame(<>
      {/* The weather right beside the clock, not pushed to the far edge with a gap between. */}
      <div className="flex min-w-0 items-stretch" style={{ gap }}>
        <div className="min-w-0">{clockText}</div>
        <div className="flex shrink-0 flex-col items-start gap-3 text-left">
          {weather && (
            // Readable across the room, never taller than the hero (it's ~7em tall), and gone when there's no room at all.
            <div className="my-auto [@container(max-height:100px)]:hidden" style={{ fontSize: `min(max(1rem, min(1.25rem, 3.2cqw), calc(${clock} * 0.12)), 14cqh)` }}>
              <div className="flex items-center gap-[0.4em]">
                <WeatherPicture code={weather.code} isDay={weather.isDay} className="h-[3em] w-[3em] drop-shadow-md" />
                <span className="font-serif text-[3.4em] font-medium leading-none tabular-nums">{weather.temperatureF}°</span>
                {/* Beside the temperature (48 px, fits whenever the weather shows); only when rain or storms are near. */}
                <KioskRadarButton show={weather.radar && !radarInCorner} className="ml-[0.6em]" />
              </div>
              <p className="mt-[0.3em] font-medium">Now: {weatherWord(weather.code, weather.isDay)}</p>
              <p className="font-medium text-white/85">High {weather.highF}° · Low {weather.lowF}°</p>
            </div>
          )}
        </div>
      </div>
      {countdownLine}
  </>);
}

/** Who has chores, in one order on Home and Kids: kids oldest first (the server's order), then anyone else by name, then "Anyone". */
function byKidOrder(kids: Array<{ name: string }>): (a: string, b: string) => number {
  const age = (name: string) => { const index = kids.findIndex(kid => kid.name === name); return index < 0 ? kids.length : index; };
  return (a, b) => (a === "Anyone" ? 1 : b === "Anyone" ? -1 : age(a) - age(b) || a.localeCompare(b));
}

interface HomeTileItem { key: string; node: (size: TileSize, width: number) => React.ReactNode }

/** Home's own feeds (music, thermostats): true until their first answer comes back. */
interface HomePending { music: boolean; thermostats: boolean; cameras: boolean }

/**
 * What Home looked like last time: which tiles and whether the alert line
 * showed. On the next start (or a slow answer) those slots are kept, so Home
 * paints once in its final layout instead of drawing a short row and then
 * jumping when the music and thermostats answer.
 */
const HOME_LAYOUT_KEY = "homehub-kiosk-home-layout";
interface HomeLayoutMemory { tiles: string[]; alert: boolean }
function readHomeLayout(): HomeLayoutMemory {
  try {
    const saved = JSON.parse(localStorage.getItem(HOME_LAYOUT_KEY) ?? "null") as Partial<HomeLayoutMemory> | null;
    return { tiles: Array.isArray(saved?.tiles) ? saved!.tiles.filter((key): key is string => typeof key === "string") : [], alert: saved?.alert === true };
  } catch {
    return { tiles: [], alert: false };
  }
}
function saveHomeLayout(memory: HomeLayoutMemory): void {
  try { localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(memory)); } catch { /* blocked: the next start just isn't as steady */ }
}

/**
 * Home holds its first paint until its size stops changing (Android's
 * full-screen hides the system bars a moment after start, which changes the
 * height), at most HOME_SETTLE_MAX_MS. Once per page: switching tabs doesn't
 * wait again.
 */
const HOME_SETTLE_QUIET_MS = 600;
const HOME_SETTLE_MAX_MS = 1500;
let homeSettledOnce = false;
/** How long a remembered tile's slot waits for its feed's first answer. */
const HOME_FEEDS_WAIT_MS = 10_000;

// The School morning view: the day it was left with Home, and the day it last popped up (so a reload doesn't pop it again).
const MORNING_AWAY_KEY = "homehub.kiosk.schoolMorning.away";
const MORNING_POPPED_KEY = "homehub.kiosk.schoolMorning.popped";
function readMorningDay(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeMorningDay(key: string, day: string | null): void {
  try { if (day) localStorage.setItem(key, day); else localStorage.removeItem(key); } catch { /* blocked: it just pops up again after a reload */ }
}
/** Home's School morning tile: "Bus at 7:55" (the next one still to come). */
function morningTileLine(window: MorningWindow, now: Date): string {
  const { departure, msLeft } = nextMorningDeparture(window, now);
  const [hour, minute] = departure.time.split(":").map(Number);
  return `${departure.name} ${msLeft > 0 ? "at" : "left at"} ${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

/**
 * Home's tiles (components/kiosk/KioskHomeTiles.tsx), only the ones that have
 * something to say: music while something is playing, the cameras, the main
 * floor's temperature. The message board's tile left Home on 2026-12-15 (its
 * slot is `staticTile`, kept for a still, no-tap tile the owner may want there). Dinner and chores are the Today
 * card; a grocery ask lives in Kids → Grocery.
 */
function homeTileItems({ compact, onOpen, music, readings, cameras, pending, remembered, onThermostats, staticTile = null, calendarNote, onSchoolMorning }: {
  summary: KioskSummary; compact: boolean; onOpen: (tab: Tab) => void; music: QuickMusic; readings: KioskThermostatsData | null;
  /** The cameras a parent allowed for this screen (none: no tile). */
  cameras: RingViewCamera[];
  /** Feeds whose first answer hasn't come back yet. */
  pending: HomePending;
  /** The tiles Home showed last time (localStorage): a pending one keeps its slot with a placeholder. */
  remembered: ReadonlySet<string>;
  onThermostats: () => void;
  /**
   * The slot where the message board's tile was (removed 2026-12-15): a still tile that needs no tap, sitting
   * between music and the cameras. Null until one is chosen.
   */
  staticTile?: HomeTileItem | null;
  /** Landscape with nothing coming up: "Coming up" as a tile, not a wide card holding one line. */
  calendarNote?: string;
  /** The School morning view was left with Home while its window lasts: a tile brings it back. */
  onSchoolMorning?: { open: () => void; line: string } | null;
}): HomeTileItem[] {
  const value = compact ? "text-base" : KIOSK_TEXT.value;
  const calendar: HomeTileItem | null = calendarNote ? {
    key: "calendar",
    node: size => (
      <TileShell size={size} glass={GLASS} tone={TONES.primary} icon={<CalendarDays />} label="Coming up" onClick={() => onOpen("calendar")}>
        <span className={`block truncate text-muted-foreground ${value}`}>{calendarNote}</span>
      </TileShell>
    ),
  } : null;
  // Still on the way, and it was there last time: the same slot, empty, so the row doesn't redraw.
  // A slot is kept until every feed has answered, so the row changes at most once, not once per feed.
  const waiting = pending.music || pending.thermostats || pending.cameras;
  const placeholder = (key: string): HomeTileItem => ({ key, node: size => <TilePlaceholder size={size} glass={GLASS} /> });
  // Only while something is playing (paused counts: it can be resumed here); otherwise the Music tab has it all.
  const playing = !music.unavailable && !!music.nowPlaying;
  const musicTile: HomeTileItem | null = playing ? {
    key: "music",
    // Playlist buttons: about 100 px each across the tile, none on a short window (one line of content there).
    node: (size, width) => <MusicTile size={size} glass={GLASS} tone={TONES.violet} music={music} onOpenMusic={() => onOpen("music")} chipRoom={compact ? 0 : Math.floor((width - 32) / 100)} narrow={width < NARROW_ROW_TILE} />,
  } : waiting && remembered.has("music") ? placeholder("music") : null;
  // Nothing connected ({ thermostats: [] }) or no route yet: no tile.
  const main = readings && readings.thermostats.length ? readings : null;
  const temperatureTile: HomeTileItem | null = main ? {
    key: "temperature",
    node: size => <TemperatureTile size={size} glass={GLASS} tone={TONES.amber} data={main} onOpen={onThermostats} />,
  } : waiting && remembered.has("temperature") ? placeholder("temperature") : null;
  // "Who's out there?": one tap opens the live view (the picker, or the only camera). Never a picture here.
  const camerasTile: HomeTileItem | null = cameras.length ? {
    key: "cameras",
    node: (size, width) => <CamerasTile size={size} glass={GLASS} tone={TONES.sky} cameras={cameras} onOpen={() => openKioskCamera()} narrow={width < NARROW_ROW_TILE} />,
  } : waiting && remembered.has("cameras") ? placeholder("cameras") : null;
  // Back to the School morning view (it replaces the School today card while its window lasts).
  const schoolTile: HomeTileItem | null = onSchoolMorning ? {
    key: "school-morning",
    node: size => (
      <TileShell size={size} glass={GLASS} tone="bg-orange-500/15 text-orange-700 dark:text-orange-300" icon={<Backpack />} label="School morning" onClick={onSchoolMorning.open}>
        <span className={`block truncate ${value}`}>{onSchoolMorning.line}</span>
      </TileShell>
    ),
  } : null;
  // When room runs out the temperature goes first (a thermostat alert still pops up and leaves a pill).
  return [schoolTile, calendar, musicTile, staticTile, camerasTile, temperatureTile].filter((item): item is HomeTileItem => !!item);
}

/** `cols` is the number of slots. Landscape's row passes the number of tiles, so they share it evenly with no hole. */
function HomeTileGrid({ items, size, cols, height, width }: { items: HomeTileItem[]; size: TileSize; cols: number; height: number; width: number }) {
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const tileWidth = (width - HOME_GAP * (cols - 1)) / cols;
  return (
    <div className="grid shrink-0 gap-3" style={{ height, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
      {items.map((item, index) => {
        // An odd one out at the end of a two-across grid takes the whole row, so there's no hole.
        const spans = cols === 2 && items.length % 2 === 1 && index === items.length - 1;
        return <div key={item.key} className="min-h-0 min-w-0" style={spans ? { gridColumn: "1 / -1" } : undefined}>{item.node(size, spans ? width : tileWidth)}</div>;
      })}
    </div>
  );
}

/**
 * Today: tonight's dinner as one line, then today's chores with Done buttons
 * (kids check off from Home), oldest kid first. Whole rows only; whatever
 * doesn't fit is "+N more" in the chores title, which opens Kids.
 */
function HomeToday({ summary, compact, height, onOpen, choresAfter = null }: {
  summary: KioskSummary; compact: boolean; height: number; onOpen: (tab: Tab) => void;
  /** Before the bus on a school day ("HH:MM"): chores wait until it has left (the summary's chores are empty then). */
  choresAfter?: string | null;
}) {
  const todayDow = new Date(`${summary.today}T12:00:00`).getDay();
  const dinner = summary.meals.find(meal => meal.dayOfWeek === todayDow && meal.mealType === "dinner");
  // Taking turns, oldest kid first (each kid's first chore, then each kid's second…), so every kid sees one of theirs.
  const order = byKidOrder(summary.kids ?? []);
  const byKid = new Map<string, KioskChore[]>();
  for (const chore of summary.chores) {
    const key = chore.assigneeName ?? "Anyone";
    byKid.set(key, [...(byKid.get(key) ?? []), chore]);
  }
  const lists = [...byKid.entries()].sort(([a], [b]) => order(a, b)).map(([, list]) => list);
  const chores: KioskChore[] = [];
  for (let i = 0; chores.length < summary.chores.length; i++) for (const list of lists) if (list[i]) chores.push(list[i]);
  const rowHeight = KIOSK_ROW[compact ? "compact" : "normal"];
  const fits = Math.max(0, Math.floor((height - todayCardHeight(compact, 0)) / CHORE_ROW));
  // "+N more" needs a hidden chore to point at, so a list one row too long shows one row fewer.
  const shown = chores.slice(0, fits);
  const hidden = chores.length - shown.length;
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  return (
    <section className={`flex min-h-0 shrink-0 flex-col overflow-hidden rounded-[1.75rem] ${compact ? "px-4 py-2" : "px-5 py-3"} ${GLASS}`} style={{ height }} aria-label="Today">
      <button type="button" onClick={() => onOpen("meals")} className="flex w-full min-w-0 shrink-0 items-center gap-4 border-b border-border/60 text-left active:opacity-70" style={{ height: rowHeight }}>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${TONES.accent}`}><UtensilsCrossed className="h-5 w-5" /></span>
        <span className={`w-[4.5rem] shrink-0 text-muted-foreground ${KIOSK_TEXT.meta}`}>Dinner</span>
        <span className={`min-w-0 flex-1 truncate ${text} ${dinner ? "" : "text-muted-foreground"}`}>{dinner ? dinner.meal : "Not planned yet"}</span>
      </button>
      <h2 className={`flex shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label}`} style={{ height: TODAY_HEAD }}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES.secondary}`}><ListChecks className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="flex-1 truncate">Chores today</span>
        {choresAfter ? (
          <span className={`normal-case tracking-normal text-muted-foreground ${KIOSK_TEXT.meta}`}>After the bus</span>
        ) : chores.length === 0 ? (
          <span className={`normal-case tracking-normal text-foreground ${KIOSK_TEXT.meta}`}>All done 🎉</span>
        ) : hidden > 0 ? (
          <button type="button" onClick={() => onOpen("kids")} className={`-mr-2 flex h-11 shrink-0 items-center gap-1.5 rounded-2xl px-3 normal-case tracking-normal text-primary active:bg-primary/10 ${KIOSK_TEXT.button}`}>
            +{hidden} more <ChevronRight className="h-5 w-5" />
          </button>
        ) : (
          <span className={`normal-case tracking-normal tabular-nums ${KIOSK_TEXT.meta}`}>{chores.length} left</span>
        )}
      </h2>
      <ul className="min-h-0">
        {shown.map(chore => <li key={chore.id} style={{ height: CHORE_ROW }} className="flex items-center"><ChoreRow chore={chore} /></li>)}
      </ul>
    </section>
  );
}

function DayHeading({ children }: { children: React.ReactNode }) {
  return <p className={`w-full pt-2 text-muted-foreground ${KIOSK_TEXT.label}`}>{children}</p>;
}

/**
 * "Chores left today", the same count as the app's Home (api-server
 * lib/kioskChores.ts choreLeftToday): due today or earlier, or undated; not
 * one waiting for a parent's approval, and not a one-off due later (Kids →
 * Chores still lists those, so a kid can get ahead).
 */
function choresLeftToday(chores: KioskChore[], today: string): KioskChore[] {
  return chores.filter(chore => !chore.awaitingApproval && (!chore.dueDate || chore.dueDate <= today));
}

function HomeTab({ summary: fullSummary, now, onOpen, onOpenTarget, shape, timers, onRemoveTimer, onOpenTimer, onRefresh, music, thermostats, cameras, pending, answered, dueReminderIds, thermostatsWanted, onThermostatsShown, schoolMorningTile }: {
  summary: KioskSummary; now: Date; onOpen: (tab: Tab) => void; shape: ScreenShape;
  /** While the School morning window lasts (and the view was left): its tile, in place of the School today card. */
  schoolMorningTile?: { open: () => void; line: string } | null;
  /** A tab or a Kids section ("kids/routines"), for the pills and the "now" strip's lines. */
  onOpenTarget: (target: string) => void;
  timers: KioskTimer[]; onRemoveTimer: (id: string) => void; onOpenTimer: (id: string) => void; onRefresh: () => void;
  /** Home's feeds live in Kiosk, so coming back to Home doesn't start them over. */
  music: QuickMusic; thermostats: KioskThermostatsData; cameras: RingViewCamera[]; pending: HomePending;
  /** Both feeds really answered (not just waited out): only then is what Home shows worth remembering. */
  answered: boolean;
  /** Reminders up in the banner right now: not listed in "Coming up" as well. */
  dueReminderIds: ReadonlySet<string>;
  /** A thermostat pop-up was tapped: open the thermostats, then call onThermostatsShown. */
  thermostatsWanted: boolean; onThermostatsShown: () => void;
}) {
  // Home shows and counts only today's chores (Kids → Chores lists them all). On a school day they wait for the
  // bus: the morning routine is the morning's list (owner, 2026-12-15; before, "All done" showed while routines weren't).
  const choresWait = choresWaitUntil(fullSummary.departures ?? [], isSchoolDay(fullSummary.today, fullSummary.calendar.events, fullSummary.school), now);
  const waitingForBus = choresWait !== null;
  const summary = useMemo(() => ({ ...fullSummary, chores: waitingForBus ? [] : choresLeftToday(fullSummary.chores, fullSummary.today) }), [fullSummary, waitingForBus]);
  const [memory] = useState(readHomeLayout);
  const remembered = useMemo(() => new Set(memory.tiles), [memory]);
  const [sheet, setSheet] = useState<"thermostats" | null>(null);
  useEffect(() => {
    if (!thermostatsWanted) return;
    setSheet("thermostats");
    onThermostatsShown();
  }, [thermostatsWanted, onThermostatsShown]);
  const today = summary.today;
  const tomorrow = addDays(today, 1);
  const colors = useMemo(() => calendarColors(summary.calendar), [summary.calendar]);
  const calendarLoading = (summary.calendar.pending?.length ?? 0) > 0;
  const compact = shape.compact;
  const rowHeight = HOME_ROW[compact ? "compact" : "normal"];
  const chrome = HOME_CARD_CHROME[compact ? "compact" : "normal"];
  const tilesHeight = HOME_TILES[compact ? "compact" : "normal"];
  const rowTileHeight = HOME_ROW_TILE[compact ? "compact" : "normal"];
  const choreCount = summary.chores.length;
  /** The Today card with this many chore rows (never more than there are chores). */
  const todayFor = (rowsWanted: number) => todayCardHeight(compact, Math.min(choreCount, rowsWanted));
  const todayMin = todayFor(TODAY_MIN_ROWS);

  // What's still to come today (events in their calendar's colour, and
  // reminders not yet due: a due one is in the banner), then tomorrow, as fixed-height rows.
  const rows = useMemo<HomeRow[]>(() => {
    const todayEvents = eventsOnDay(summary.calendar.events, today);
    const upcoming: TodayItem[] = [
      ...todayEvents.filter(event => event.allDay || new Date(event.end ?? event.start) > now)
        .map(event => ({ kind: "event" as const, key: `e${event.id}`, sort: event.allDay ? "00:00" : localClock(event.start), event })),
      ...summary.reminders.filter(reminder => !reminder.doneToday && !dueReminderIds.has(reminder.id) && minutesSince(reminder.time, now) < 0)
        .map(reminder => ({ kind: "reminder" as const, key: `r${reminder.id}`, sort: reminder.time, reminder })),
    ].sort((a, b) => a.sort.localeCompare(b.sort));
    const row = (item: TodayItem, day: string): HomeRow => ({
      key: item.key,
      height: rowHeight,
      today: day === today,
      day,
      work: item.kind === "event" && isWorkEvent(item.event),
      node: <TodayRow item={item} now={now} today={today} day={day} colors={colors} compact={compact} />,
    });
    const result: HomeRow[] = upcoming.map(item => row(item, today));
    const tomorrowEvents = eventsOnDay(summary.calendar.events, tomorrow);
    if (tomorrowEvents.length > 0) {
      if (result.length === 0) result.push({ key: "nothing-today", height: rowHeight, note: true, node: <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing else today.</p> });
      result.push({ key: "h-tomorrow", height: HOME_DAY_HEADING, heading: true, node: <DayHeading>Tomorrow</DayHeading> });
      result.push(...tomorrowEvents.map(event => row({ kind: "event", key: `t${event.id}`, sort: "", event }, tomorrow)));
    }
    // The rest of the week, only when today and tomorrow leave some of the few rows free.
    for (let n = 2; n <= 6; n++) {
      const day = addDays(today, n);
      const dayEvents = eventsOnDay(summary.calendar.events, day);
      if (dayEvents.length === 0) continue;
      if (result.length === 0) result.push({ key: "nothing-soon", height: rowHeight, note: true, node: <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing else today.</p> });
      result.push({ key: `h-${day}`, height: HOME_DAY_HEADING, heading: true, extra: true, node: <DayHeading>{dayHeading(day, today)}</DayHeading> });
      result.push(...dayEvents.map(event => ({ ...row({ kind: "event", key: `d${day}${event.id}`, sort: "", event }, day), extra: true })));
    }
    return result;
  }, [summary.calendar.events, summary.reminders, dueReminderIds, today, tomorrow, now, rowHeight, colors, compact]);

  // School days, from an hour before the bus until it leaves: one card with lunch and each kid's recess weather.
  const schoolDay = isSchoolDay(today, summary.calendar.events, summary.school);
  const morning = schoolMorningTile ? null : schoolMorning({
    schoolDay, today, now, kids: summary.kids ?? [], kidRecesses: summary.school?.kidRecesses,
    lunches: summary.school?.lunches ?? [], departures: summary.departures ?? [],
    hourly: summary.weather?.hourly,
  });
  const lunchHeight = schoolMorningHeight(morning, compact);
  const parts = summary.weather ? dayParts(summary.weather, today, tomorrow, now) : [];
  // The full card only when rain, snow or a big swing is coming; otherwise it
  // folds away (the clock's weather already says now, high and low).
  const fullForecast = parts.length > 0 && forecastNotable(parts, summary.weather?.radar);
  const forecastHeight = todayWeatherHeight();

  // Small pills on the clock for what's still going on after its pop-up closed.
  const routinePillItem = routinePill((summary as { routines?: unknown }).routines, now, today);
  const leavePillItem = leavePill(summary.calendar.events, now);
  const thermostatPillItem = thermostatPill(thermostats);
  // At most two, most urgent first (a cold cabin, the bus, leaving, a routine): the clock stays the main thing,
  // and a short hero beside the clock has room for two rows at most, one of them shared with the Radar button.
  const departureShowing = useDeparturePillShowing(summary.departures ?? [], today, now);
  const [leaveUp, routineUp, thermostatUp] = usePopupsShowing([leavePillItem?.popupKey, routinePillItem?.popupKey, thermostatPillItem?.popupKey], now);
  const pillList = [
    thermostatPillItem && !thermostatUp && <HomePillButton key="thermostat" pill={thermostatPillItem} now={now} glass={GLASS} onTap={() => setSheet("thermostats")} />,
    departureShowing && <DeparturePill key="departure" inline departures={summary.departures ?? []} today={today} now={now} glass={GLASS} />,
    leavePillItem && !leaveUp && <HomePillButton key="leave" pill={leavePillItem} now={now} glass={GLASS} onTap={() => onOpenTarget("calendar")} />,
    routinePillItem && !routineUp && <HomePillButton key="routine" pill={routinePillItem} now={now} glass={GLASS} onTap={() => onOpenTarget("kids/routines")} />,
  ].filter(Boolean).slice(0, HOME_PILLS_MAX);
  const pills = pillList.length > 0 ? <>{pillList}</> : undefined;

  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const [settled, setSettled] = useState(homeSettledOnce);
  useEffect(() => {
    if (settled) return;
    const timer = window.setTimeout(() => { homeSettledOnce = true; setSettled(true); }, HOME_SETTLE_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [settled]);
  useEffect(() => {
    if (settled || height === 0) return;
    const timer = window.setTimeout(() => {
      // The live size, not just the last one reported: a resize the observer hasn't delivered yet still counts.
      const element = ref.current;
      if (element && (element.clientWidth !== width || element.clientHeight !== height)) return;
      homeSettledOnce = true;
      setSettled(true);
    }, HOME_SETTLE_QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [settled, width, height, ref]);
  const measured = height > 0 && settled;
  // Nothing coming up: no point in a column for it, so the one-column layout (clock and weather across the top).
  const wide = shape.wide && rows.length > 0;
  // The stacked clock, date and weather (wide) need a little more than the one slim line.
  const heroMin = wide ? (compact ? HERO_MIN.compactWide : HERO_MIN.wide) : compact ? HERO_MIN.compact : HERO_MIN.tall;
  const comingUpMin = chrome + (rows.length === 0 ? 52 : rowHeight);

  // Who gets the height, most important first: the clock (at its smallest),
  // timers, the Today card, what's coming up (a few rows at most), the
  // forecast while it matters. Whatever's left is photo, or grows the clock.
  // The "now" strip comes first, above everything (empty since what to wear left the wall screen, 2026-12-15).
  // A weather alert ("breaking news", components/kiosk/KioskWeatherAlert.tsx) goes first in the same top band,
  // and leaves one "now" line under it. The news ticker takes the alert's place in the band while none is up.
  const weatherAlerts = activeWeatherAlerts(summary.weatherAlerts, now);
  const weatherAlertShowing = weatherAlerts.length > 0;
  // A short screen (a 1024×768 laptop, say) can't spare the band's full height: the Today card and the clock's
  // countdown line come first. There the alert is the slim size with no "now" line under it, and without an
  // alert there is at most one "now" line.
  const shortHome = height > 0 && height < HOME_SHORT_BELOW;
  const alertHeight = weatherAlertShowing ? WEATHER_ALERT_HEIGHT[compact || shortHome ? "compact" : "normal"] : 0;
  const nowMax = weatherAlertShowing ? (shortHome ? 0 : 1) : shortHome ? 1 : HOME_NOW_MAX_ROWS[compact ? "compact" : "normal"];
  const nowItems = homeNowItems({ summary: summary as unknown as Record<string, unknown> & { today: string }, now, openTab: onOpenTarget }, nowMax);
  // The news ticker (components/kiosk/KioskTicker.tsx; its lines come with the summary) takes the alert's place in
  // the band while no alert is up, and steps aside (`hidden`) while one is: the band holds one of them, never both.
  // The verse of the day: from the end of the night clock for the household's hours (Settings, default 3).
  const tickerLines = verseShowing(now, verseHours((summary as unknown as { ticker?: { verseHours?: unknown } | null }).ticker)) ? tickerItems(summary as unknown as { ticker?: { items?: unknown } | null }) : [];
  const tickerHeight = !weatherAlertShowing && tickerLines.length ? TICKER_HEIGHT[compact ? "compact" : "normal"] : 0;
  const bandTop = alertHeight || tickerHeight;
  const stripHeight = bandTop > 0
    ? bandTop + (nowItems.length > 0 ? homeNowHeight(nowItems.length, 8) : 0) + HOME_GAP
    : homeNowHeight(nowItems.length, HOME_GAP);
  const timerLayout = fitTimers(timers.length, width, Math.max(TIMER_CARD.small.height, height - stripHeight - heroMin - HOME_GAP), HOME_GAP);
  const tileItems = homeTileItems({
    summary, compact, onOpen, music, readings: thermostats, cameras, pending, remembered,
    onThermostats: () => setSheet("thermostats"),
    onSchoolMorning: schoolMorningTile,
    calendarNote: shape.wide && rows.length === 0 ? (calendarLoading ? "Loading calendar…" : summary.calendar.configured ? "Nothing else today" : "No calendar yet (Settings)") : undefined,
  });
  // Landscape: the tiles that have something to say along the bottom, in four slots (five on a wide
  // screen); slots without a tile are photo.
  const rowSlots = width >= HOME_FIVE_TILES_MIN_WIDTH && tileItems.length >= 5 ? 5 : 4;
  const rowTiles = shape.wide ? tileItems.slice(0, rowSlots) : [];
  // On a school morning the School today card comes before the tiles: a short window drops the row rather than the card.
  const schoolNeeds = wide && morning ? lunchHeight + HOME_GAP + comingUpMin : 0;
  const columnsWithoutRow = height - stripHeight - (timerLayout ? timerLayout.height + HOME_GAP : 0);
  const rowCrowdsSchool = schoolNeeds > 0 && columnsWithoutRow >= schoolNeeds && columnsWithoutRow - rowTileHeight - HOME_GAP < schoolNeeds;
  const showRow = rowTiles.length > 0 && height - stripHeight >= heroMin + rowTileHeight + HOME_GAP * 2 + comingUpMin && !rowCrowdsSchool;
  // Landscape with just one tile: it sits under the Today card and "Coming up" runs down beside it, rather than
  // a lone tile in a row with a hole beside it (or one stretched across the whole screen).
  const rowInColumn = wide && showRow && rowTiles.length === 1;
  // …in whichever column has more room to spare: under "Coming up" on a quiet calendar, under the chores on a busy one.
  const comingUpNeeds = chrome + rows.reduce((sum, row) => sum + row.height, 0) + (morning ? lunchHeight + HOME_GAP : 0);
  const choresNeed = todayCardHeight(compact, choreCount) + HOME_GAP + heroMin + (fullForecast ? forecastHeight + HOME_GAP : 0);
  const contentHeight = height - stripHeight - (timerLayout ? timerLayout.height + HOME_GAP : 0) - (showRow && !rowInColumn ? rowTileHeight + HOME_GAP : 0);
  const tileOnRight = rowInColumn && comingUpNeeds < choresNeed
    && contentHeight - (morning ? lunchHeight + HOME_GAP : 0) - rowTileHeight - HOME_GAP >= comingUpMin;
  // Portrait: slim tiles two across, two rows (three on a tall screen), only the ones there are.
  const portraitRows = !shape.wide ? (compact ? 1 : contentHeight >= 1000 ? 3 : 2) : 0;
  const portraitTiles = !shape.wide ? tileItems.slice(0, portraitRows * 2) : [];
  const portraitTilesHeight = portraitTiles.length ? Math.ceil(portraitTiles.length / 2) * (tilesHeight + HOME_GAP) - HOME_GAP : 0;
  let comingUp: ReturnType<typeof fitHomeRows> | null = null;
  /** A fixed clock height; undefined: the clock takes whatever is left (flex). */
  let heroHeight: number | undefined;
  let showTiles = false;
  let showForecast = false;
  let showLunch = false;
  let showToday = false;
  let todayHeight = 0;
  /** Landscape, quiet calendar: "Coming up" ends at its last row, its column's cards at the bottom. */
  let quiet = false;
  /** Whole extra chore rows for the Today card out of `space`, never more than there are chores; returns the height used. */
  const growToday = (space: number) => {
    if (!showToday) return 0;
    const rowsMore = Math.max(0, Math.min(Math.floor(space / CHORE_ROW), Math.round((todayFor(choreCount) - todayHeight) / CHORE_ROW)));
    todayHeight += rowsMore * CHORE_ROW;
    return rowsMore * CHORE_ROW;
  };
  /** Landscape, nothing coming up: "Coming up" is a tile in the row. */
  let calendarTile = false;
  const fitComingUp = (space: number) => {
    if (space < comingUpMin) return null;
    return rows.length === 0 ? { shown: [], hidden: 0, hiddenWork: 0, height: 52, firstHiddenDay: null } : fitHomeRows(rows, space - chrome, HOME_COMING_UP_MAX);
  };
  if (wide) {
    // Two columns: the clock, the forecast (while it matters) and Today on the left; lunch and what's coming up on the right.
    // Each card ends at its last row; the rest of each column is photo.
    const columnWidth = width >= HOME_WIDE_SPLIT_MIN_WIDTH ? (width - HOME_GAP) * 5 / 11 : (width - HOME_GAP) / 2;
    const fold = !fullForecast || columnWidth < FORECAST_MIN_WIDTH;
    // A pill beside the clock needs a little more height than the bare clock (it clipped the countdown line by 4 px at 1024×768).
    heroHeight = compact ? heroMin : Math.max(HERO_WIDE + (pillList.length > 0 ? 24 : 0), Math.round(contentHeight * (fold ? HERO_WIDE_FOLDED_SHARE : HERO_WIDE_SHARE)));
    let left = contentHeight - heroHeight - (rowInColumn && !tileOnRight ? rowTileHeight + HOME_GAP : 0);
    // The forecast (while it matters) only if Today still gets its short list under it.
    showForecast = !fold && left >= forecastHeight + HOME_GAP + todayMin + HOME_GAP;
    if (showForecast) left -= forecastHeight + HOME_GAP;
    showToday = left >= todayFor(1) + HOME_GAP;
    if (showToday) {
      todayHeight = todayFor(0);
      left -= todayHeight + HOME_GAP;
      left -= growToday(left);
    }
    // The column is filled: what the chores don't need grows the clock.
    heroHeight += Math.max(0, left);
    showLunch = !!morning && contentHeight >= lunchHeight + HOME_GAP + comingUpMin;
    comingUp = fitComingUp(contentHeight - (showLunch ? lunchHeight + HOME_GAP : 0) - (tileOnRight ? rowTileHeight + HOME_GAP : 0));
    // A quiet calendar (every row shown, a chore row or more to spare): "Coming up" ends at its last row and the
    // right column's cards sit at the bottom, photo above. The spare can't go left: the Today card already shows
    // every chore that fits, and the clock is at its biggest (10rem, or the column's width).
    quiet = !!comingUp && rows.length > 0 && comingUp.hidden === 0 && comingUp.hiddenWork === 0
      && contentHeight - (showLunch ? lunchHeight + HOME_GAP : 0) - (tileOnRight ? rowTileHeight + HOME_GAP : 0) - (chrome + comingUp.height + COMING_UP_ROOM) >= CHORE_ROW;
  } else if (!compact && rows.length > 0) {
    // Portrait: the clock and (while it matters) the forecast at the top, the cards at the bottom, photo between.
    const baseHero = Math.max(heroMin, Math.round(contentHeight * HERO_TALL_SHARE.busy));
    let left = contentHeight - baseHero;
    // Lunch first on school mornings: it's what the kids look for (a small portrait screen drops the Today card before it).
    showLunch = !!morning && left >= lunchHeight + HOME_GAP + comingUpMin + HOME_GAP;
    if (showLunch) left -= lunchHeight + HOME_GAP;
    showToday = left >= todayMin + HOME_GAP + comingUpMin + HOME_GAP;
    if (showToday) { todayHeight = todayMin; left -= todayHeight + HOME_GAP; }
    showTiles = portraitTiles.length > 0 && left >= portraitTilesHeight + HOME_GAP + comingUpMin + HOME_GAP;
    if (showTiles) left -= portraitTilesHeight + HOME_GAP;
    // The forecast only if "Coming up" still gets a few rows.
    const fewRows = chrome + rows.slice(0, 3).reduce((sum, row) => sum + row.height, 0);
    showForecast = fullForecast && left >= forecastHeight + HOME_GAP + fewRows + HOME_GAP;
    if (showForecast) left -= forecastHeight + HOME_GAP;
    // Up to four chores before "Coming up", while it keeps a few rows.
    left -= growToday(Math.min(left - HOME_GAP - fewRows - HOME_GAP, (4 - TODAY_MIN_ROWS) * CHORE_ROW));
    comingUp = fitComingUp(left - HOME_GAP);
    if (comingUp) left -= chrome + comingUp.height + HOME_GAP;
    // Then every chore that fits, then the clock takes the rest: no gap between the clock and the cards.
    left -= growToday(left);
    heroHeight = baseHero + Math.max(0, left);
  } else {
    let left = contentHeight - heroMin;
    showLunch = !!morning && left >= lunchHeight + HOME_GAP;
    if (showLunch) left -= lunchHeight + HOME_GAP;
    showToday = left >= todayFor(1) + HOME_GAP;
    if (showToday) { todayHeight = Math.min(todayMin, left - HOME_GAP); left -= todayHeight + HOME_GAP; }
    // Landscape: the row across the bottom (already out of contentHeight). Portrait: the slim tiles.
    showTiles = !shape.wide && portraitTiles.length > 0 && left >= portraitTilesHeight + HOME_GAP;
    if (showTiles) left -= portraitTilesHeight + HOME_GAP;
    // Landscape with nothing coming up: that's a tile in the row, so the photo keeps the room.
    calendarTile = shape.wide && rows.length === 0 && showRow;
    comingUp = calendarTile ? null : fitComingUp(left - HOME_GAP);
    if (comingUp) left -= chrome + comingUp.height + HOME_GAP;
    showForecast = fullForecast && !compact && left >= forecastHeight + HOME_GAP;
    if (showForecast) left -= forecastHeight + HOME_GAP;
    // More chores in what's left, keeping the clock at its smallest; the clock takes the rest.
    left -= growToday(left);
  }

  const comingUpCard = comingUp && (
    // Landscape: down to the bottom of its column, level with the Today card (a short card left a hole under it).
    // A quiet calendar: it ends at its last row, with a little room.
    <section className={`flex flex-col rounded-[1.75rem] ${wide && !quiet ? "min-h-0 flex-1" : "shrink-0"} ${compact ? "px-4 pb-2 pt-2" : "px-5 pb-3 pt-3"} ${GLASS}`} style={wide && !quiet ? { minHeight: chrome + comingUp.height } : { height: chrome + comingUp.height + (quiet ? COMING_UP_ROOM : 0) }} aria-label="Coming up">
      <h2 className={`flex h-12 shrink-0 items-center gap-3 text-muted-foreground ${KIOSK_TEXT.label} ${compact ? "" : "mb-0.5"}`}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${TONES.primary}`}><CalendarDays className="h-[1.1rem] w-[1.1rem]" /></span>
        <span className="flex-1 truncate">Coming up</span>
        {(comingUp.hidden > 0 || comingUp.hiddenWork > 0) && (
          // Opens the Calendar page with the first hidden day (on a weekend, Monday's are on next week's page).
          <button type="button" onClick={() => onOpenTarget(comingUp.firstHiddenDay ? `calendar/${comingUp.firstHiddenDay}` : "calendar")} className="-mr-2 flex h-12 shrink-0 items-center gap-1.5 rounded-2xl px-3 text-base font-semibold normal-case tracking-normal text-primary active:bg-primary/10">
            {comingUp.hidden > 0 && <span>+{comingUp.hidden}{compact ? "" : " more"}</span>}
            {comingUp.hidden > 0 && comingUp.hiddenWork > 0 && <span className="text-muted-foreground">·</span>}
            {comingUp.hiddenWork > 0 && <span className="flex items-center gap-1 text-muted-foreground"><WorkMark className="h-4 w-4" />+{comingUp.hiddenWork}{compact ? "" : " work"}</span>}
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </h2>
      {rows.length === 0 ? (
        <p className={`flex h-[52px] items-center text-muted-foreground ${KIOSK_TEXT.body}`}>
          {calendarLoading ? "Loading calendar…" : summary.calendar.configured ? "Nothing else today." : "No calendar yet. Add one in Settings → Calendar & weather."}
        </p>
      ) : (
        <ul className="min-h-0 overflow-hidden">
          {comingUp.shown.map(row => <li key={row.key} style={{ height: row.height }} className="flex items-center">{row.node}</li>)}
        </ul>
      )}
    </section>
  );
  const timerGrid = timerLayout && (
    <TimerGrid timers={timers} onRemove={onRemoveTimer} onOpen={onOpenTimer} cols={timerLayout.cols} size={timerLayout.size} shown={timerLayout.shown} glass={GLASS} />
  );
  const splitWide = wide && width >= HOME_WIDE_SPLIT_MIN_WIDTH;
  const leftWidth = !wide ? width : splitWide ? (width - HOME_GAP) * 5 / 11 : (width - HOME_GAP) / 2;
  const tiles = showTiles && <HomeTileGrid items={portraitTiles} size="slim" cols={2} height={portraitTilesHeight} width={width} />;
  const tileRow = showRow && !rowInColumn && <HomeTileGrid items={rowTiles} size="row" cols={rowTiles.length} height={rowTileHeight} width={width} />;
  // Remember what Home settled on, once its feeds have really answered (not while a slot is only kept).
  const tileKeys = tileItems.map(item => item.key).join(",");
  useEffect(() => {
    if (pending.music || pending.thermostats || pending.cameras || !answered) return;
    saveHomeLayout({ tiles: tileKeys.split(",").filter(Boolean), alert: false });
  }, [tileKeys, pending.music, pending.thermostats, pending.cameras, answered]);
  // Every thermostat, straight on the page in Home's own space (its cards are the glass), with Back.
  const thermostatsView = sheet === "thermostats" && measured && (
    <div className="shrink-0" style={{ height }}>
      <KioskThermostatsView data={thermostats} glass={GLASS} onBack={() => setSheet(null)} />
    </div>
  );
  const forecast = showForecast && <TodayWeather parts={parts} glass={GLASS} height={forecastHeight} />;
  const lunchCard = showLunch && morning && <SchoolMorningCard morning={morning} glass={GLASS} compact={compact} height={lunchHeight} menus={schoolMenusOn(summary.school, today)} />;
  // Across the whole width, like the tile row under it (in one-column landscape a half-width card left a hole beside it).
  const todayCard = showToday && <HomeToday summary={summary} compact={compact} height={todayHeight} onOpen={onOpen} choresAfter={choresWait} />;

  return (
    <div className={`flex h-full flex-col ${compact ? "pt-0" : "pt-1"}`}>
      <div ref={ref} className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        {thermostatsView}
        {!thermostatsView && measured && (bandTop > 0 || nowItems.length > 0) && (
          <div className="flex shrink-0 flex-col gap-2">
            {weatherAlertShowing && <WeatherAlertBanner alerts={weatherAlerts} now={now} compact={compact || shortHome} />}
            {tickerLines.length > 0 && <KioskTicker items={tickerLines} hidden={weatherAlertShowing} size={compact ? "compact" : "normal"} />}
            <HomeNowStrip items={nowItems} glass={GLASS} defaultTone={TONES.primary} />
          </div>
        )}
        {!measured || thermostatsView ? null : wide ? (
          <>
            <div className={`grid min-h-0 flex-1 gap-3 ${!comingUpCard ? "grid-cols-1" : splitWide ? "grid-cols-[minmax(0,5fr)_minmax(0,6fr)]" : "grid-cols-2"}`}>
              <div className="flex min-h-0 min-w-0 flex-col gap-3">
                {/* Weather beside the clock, big enough to read across the room, when the column is wide enough; a short window has no height to stack them either. */}
                <HomeHero summary={summary} now={now} height={heroHeight} modeLabel pills={pills} pillCount={pillList.length} stacked={!compact && leftWidth < HERO_SIDE_BY_SIDE_MIN_WIDTH} />
                {forecast}
                {todayCard}
                {rowInColumn && !tileOnRight && <HomeTileGrid items={rowTiles} size="row" cols={1} height={rowTileHeight} width={leftWidth} />}
              </div>
              {/* A quiet calendar's cards sit at the bottom, level with the left column's, photo above. */}
              {comingUpCard && <div className={`flex min-h-0 min-w-0 flex-col gap-3 ${quiet ? "justify-end" : ""}`}>{lunchCard}{comingUpCard}{tileOnRight && <HomeTileGrid items={rowTiles} size="row" cols={1} height={rowTileHeight} width={width - leftWidth - HOME_GAP} />}</div>}
            </div>
            {tileRow}
            {timerGrid}
          </>
        ) : (
          <>
            <HomeHero summary={summary} now={now} stacked={false} height={heroHeight} modeLabel pills={pills} pillCount={pillList.length} />
            {timerGrid}
            {forecast}
            {/* The cards sit at the bottom; with a fixed clock (portrait) the photo shows between. */}
            {(lunchCard || comingUpCard || todayCard || tiles) && (
              <div className={`flex shrink-0 flex-col gap-3 ${heroHeight !== undefined ? "mt-auto" : ""}`}>
                {lunchCard}
                {comingUpCard}
                {todayCard}
                {tiles}
              </div>
            )}
            {tileRow && <div className="mt-auto">{tileRow}</div>}
          </>
        )}
      </div>
      {/* Until Home's first paint (it waits for the window to stop resizing), the start-up splash stays up
          over everything, so the screen goes straight from splash to the finished Home, never a blank page with a tab bar. */}
      {!settled && <div className="fixed inset-0 z-[60]"><BrandedSplash wall label="Getting the house ready…" /></div>}
    </div>
  );
}

function ChoresTab({ summary, shape, onRefresh }: { summary: KioskSummary; shape: ScreenShape; onRefresh: () => void }) {
  // false = closed; otherwise which kid's stars were tapped (null = the Rewards button).
  const [rewardsOpen, setRewardsOpen] = useState<false | string | null>(false);
  const [kidSheet, setKidSheet] = useState<"reminder" | "grocery" | "grab" | null>(null);
  const postings = summary.upForGrabs ?? [];
  const points = summary.points?.kids.length ? summary.points : null;
  const kids = summary.kids ?? [];
  const anyChores = summary.chores.length > 0;
  const sheet = rewardsOpen !== false && points ? (
    <RewardsSheet points={points} kidId={rewardsOpen} compact={shape.compact} onClose={() => setRewardsOpen(false)} onRequested={onRefresh} />
  ) : kidSheet === "grab" && kids.length && postings.length ? (
    <UpForGrabsSheet postings={postings} kids={kids} compact={shape.compact} onClose={() => setKidSheet(null)} onDone={onRefresh} />
  ) : (kidSheet === "reminder" || kidSheet === "grocery") && kids.length ? (
    <KidRequestSheet mode={kidSheet} kids={kids} waiting={summary.groceryRequests ?? []} compact={shape.compact} onClose={() => setKidSheet(null)} onDone={onRefresh} />
  ) : null;
  if (!anyChores && !points && !kids.length) return <Card title="Chores" Icon={ListChecks} tone="green"><Empty>Nothing due. Nice work, everyone. 🎉</Empty></Card>;
  // The sheet sits outside the glass: its backdrop blur would otherwise hold a
  // fixed overlay inside the card instead of over the whole screen.
  return (
    <>
      {/* With nothing due, the card ends after its one line and the photo shows below. */}
      <section className={`flex flex-col rounded-[1.75rem] px-6 pb-4 pt-2 ${anyChores ? "h-full" : ""} ${GLASS}`}>
        {/* Wide screens have room across: points and the kids' buttons share one line, leaving the height to chores. */}
        {points && kids.length > 0 && shape.wide ? (
          <div className="flex shrink-0 items-center gap-4 border-b border-border/60">
            <div className="min-w-0 flex-1 [&>div]:border-b-0"><PointsBar points={points} onOpen={kidId => setRewardsOpen(kidId ?? null)} give={{ pinSet: !!summary.exitPinSet, compact: shape.compact, onGiven: onRefresh }} /></div>
            <KidRequestsBar inline more grocery={false} waiting={summary.groceryRequests?.length ?? 0} onOpen={setKidSheet} grabs={postings.length} onGrab={() => setKidSheet("grab")} />
          </div>
        ) : (
          <>
            {points && <PointsBar points={points} onOpen={kidId => setRewardsOpen(kidId ?? null)} give={{ pinSet: !!summary.exitPinSet, compact: shape.compact, onGiven: onRefresh }} />}
            {kids.length > 0 && <KidRequestsBar more grocery={false} waiting={summary.groceryRequests?.length ?? 0} onOpen={setKidSheet} grabs={postings.length} onGrab={() => setKidSheet("grab")} />}
          </>
        )}
        {!anyChores
          ? <div className={`flex h-20 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing due. Nice work, everyone. 🎉</div>
          : <KidChoreColumns chores={summary.chores} kids={kids} compact={shape.compact} />}
      </section>
      {sheet}
    </>
  );
}

/** A chore in a kid's column: its picture, its name (two lines at most) and Done. Fixed heights, so a column knows what fits. */
const COLUMN_SIZES = {
  normal: { minWidth: 220, gap: 12, head: 56, tile: 84, pad: 4 },
  compact: { minWidth: 220, gap: 12, head: 48, tile: 72, pad: 4 },
} as const;
/** Columns narrower than this get the smaller picture and Done, leaving the chore's name room to read. */
const COLUMN_NARROW = 280;

/**
 * Kids → Chores: one column per kid, oldest first (kidChoreColumns.ts), so
 * every kid sees theirs on the first screen without paging (family survey,
 * 2026-12-15). A kid with nothing left keeps their column ("All done!"). A
 * column with more than fits pages itself with arrows in its heading, so
 * every slot below holds a chore (a short laptop window may only fit one).
 */
function KidChoreColumns({ chores, kids, compact }: { chores: KioskChore[]; kids: KioskKid[]; compact: boolean }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const columns = useMemo(() => choreColumns(chores, kids), [chores, kids]);
  // The smaller sizes on a short screen, or when the usual ones would leave a kid one chore at a time.
  const normal = columnGrid(columns.length, size.width, size.height, COLUMN_SIZES.normal);
  const small = compact || normal.fits < 2;
  const sizes = COLUMN_SIZES[small ? "compact" : "normal"];
  const { cols, rows, fits } = small ? columnGrid(columns.length, size.width, size.height, sizes) : normal;
  const cellHeight = rows > 0 ? Math.floor((size.height - (rows - 1) * sizes.gap) / rows) : 0;
  const narrow = (size.width - (cols - 1) * sizes.gap) / cols < COLUMN_NARROW;
  return (
    // The gap above sits outside the measured box: clientHeight counts padding, so padding here cut the columns' bottoms off.
    <div className="flex min-h-0 flex-1 flex-col pt-3">
      <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
        {size.width > 0 && (
          <div className="grid h-full" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`, gridAutoRows: cellHeight, gap: sizes.gap }}>
            {columns.map(column => (
              <KidChoreColumn key={column.person ?? "anyone"} person={column.person} chores={column.chores} kid={kids.find(kid => kid.name === column.person) ?? null}
                fits={fits} head={sizes.head} tile={sizes.tile} small={small} narrow={narrow} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function KidChoreColumn({ person, chores, kid, fits, head, tile, small, narrow }: {
  person: string | null; chores: KioskChore[]; kid: KioskKid | null; fits: number; head: number; tile: number; small: boolean; narrow: boolean;
}) {
  const [page, setPage] = useState(0);
  const recent = useContext(ChoreActionsContext)?.recent;
  const { shown, pages, page: current } = columnPage(chores, fits, page);
  const first = chores[0];
  const color = kid?.color ?? first?.assigneeColor ?? null;
  const initials = kid?.initials ?? first?.assigneeInitials ?? null;
  const left = chores.filter(chore => !recent?.has(chore.id)).length;
  const name = person ?? "Anyone";
  return (
    <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl border border-border/60 bg-background/45 px-3" aria-label={name}>
      <h2 className="flex shrink-0 items-center gap-2 border-b border-border/60 text-lg font-semibold" style={{ height: head }}>
        <Avatar name={person} initials={initials} color={color} size={small ? "h-9 w-9 text-sm" : "h-10 w-10 text-sm"} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {pages > 1 ? (
          <span className="flex shrink-0 items-center gap-1">
            {/* Back only once there's somewhere to go back to: on the first page the kid's name gets that room. */}
            {current > 0 && <button type="button" onClick={() => setPage(current - 1)} aria-label={`${name}: earlier chores`}
              className="flex h-12 w-11 items-center justify-center rounded-2xl bg-muted/70 active:bg-muted"><ChevronLeft className="h-6 w-6" /></button>}
            <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label={`${name}: more chores (page ${current + 1} of ${pages})`}
              className="flex h-12 w-11 items-center justify-center rounded-2xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-35"><ChevronRight className="h-6 w-6" /></button>
          </span>
        ) : left > 0 && <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-base font-medium tabular-nums">{left}</span>}
      </h2>
      {chores.length === 0 ? (
        <p className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-center text-emerald-700 dark:text-emerald-400 ${KIOSK_TEXT.body}`}>
          <PartyPopper className="h-10 w-10" aria-hidden="true" /> All done!
        </p>
      ) : (
        <ul className="min-h-0 pt-1">
          {shown.map(chore => <li key={chore.id} style={{ height: tile }} className="flex items-center"><ChoreTile chore={chore} small={small} narrow={narrow} /></li>)}
        </ul>
      )}
    </section>
  );
}

function ChoreTile({ chore, small, narrow }: { chore: KioskChore; small: boolean; narrow: boolean }) {
  const justDone = !!useContext(ChoreActionsContext)?.recent.has(chore.id);
  return (
    <div className={`flex w-full min-w-0 items-center ${narrow ? "gap-2" : "gap-3"}`}>
      <KidPicture icon={chore.icon} size={small || narrow ? "md" : "lg"} done={justDone} />
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 break-words leading-snug ${small || narrow ? "text-base" : "text-lg"} ${justDone ? "text-muted-foreground line-through" : ""}`}>{chore.title}</p>
        {(chore.isOverdue || chore.awaitingApproval) && (
          <p className={`truncate text-sm font-medium ${chore.awaitingApproval ? "text-amber-700 dark:text-amber-300" : "text-destructive"}`}>{chore.awaitingApproval ? "Check pending" : "Overdue"}</p>
        )}
      </div>
      <DoneButton chore={chore} tile={narrow ? "narrow" : true} />
    </div>
  );
}

const GROCERY_ROW = 64;

/** The Kids tab: Chores, Teams and Grocery, switched by a row of big buttons (none when Chores is all there is). */
function KidsTab({ sections, section, onSection, summary, shape, onRefresh, fantasy, routines, now }: {
  sections: KidsSection[]; section: KidsSection; onSection: (section: KidsSection) => void;
  summary: KioskSummary; shape: ScreenShape; onRefresh: () => void; fantasy: KioskFantasy;
  routines: KioskRoutines; now: Date;
}) {
  const onTheWay = useGroceryOnTheWay();
  const live = fantasy.teams.some(entry => (entry.matchup?.playingNow ?? 0) > 0);
  const waiting = (summary.groceryRequests?.length ?? 0) + onTheWay.length;
  const body = section === "routines"
    ? <RoutinesSection data={routines} now={now} glass={GLASS} compact={shape.compact} wide={shape.wide} />
    : section === "coloring"
    ? <ColoringSection glass={GLASS} compact={shape.compact} wide={shape.wide} />
    : section === "teams"
    ? <FantasyTab fantasy={fantasy} kit={{ GLASS, PagedList }} />
    : section === "grocery"
      ? <GrocerySection summary={summary} shape={shape} onRefresh={onRefresh} onTheWay={onTheWay} />
      : <ChoresTab summary={summary} shape={shape} onRefresh={onRefresh} />;
  if (sections.length < 2) return body;
  // A short, wide window has width to spare and no height: the switch becomes a
  // column on the left, so Teams' starters and the lists keep the whole height.
  const rail = shape.short && shape.wide;
  return (
    <div className={`flex h-full min-h-0 gap-3 ${rail ? "flex-row" : "flex-col"}`}>
      <KidsSectionSwitch sections={sections} current={section} onSelect={onSection} glass={GLASS} live={live} waiting={waiting} routinesLeft={openRoutinesLeft(routines.routines, now)} compact={shape.compact} vertical={rail} />
      <div className="min-h-0 min-w-0 flex-1">{body}</div>
    </div>
  );
}

/** Grocery asks waiting for a parent, and the button that asks for one more (the same sheet as Home's Grocery ask tile). */
function GrocerySection({ summary, shape, onRefresh, onTheWay }: {
  summary: KioskSummary; shape: ScreenShape; onRefresh: () => void; onTheWay: KioskGroceryRequest[];
}) {
  const [asking, setAsking] = useState(false);
  const kids = summary.kids ?? [];
  const saved = summary.groceryRequests ?? [];
  const rows = useMemo<PagedRow[]>(() => [...saved, ...onTheWay].map(request => ({
    key: request.id,
    height: GROCERY_ROW,
    node: (
      <div className="flex w-full items-center gap-3">
        <ShoppingCart className="h-6 w-6 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate ${shape.compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row}`}>{request.text}</span>
        {request.personName && <span className="max-w-[40%] shrink-0 truncate text-base text-muted-foreground">{request.personName}</span>}
      </div>
    ),
  })), [saved, onTheWay]);
  // Never taller than its rows need, so a couple of asks don't sit in a screen-high
  // card (padding and border, the ask line, the heading, the rows).
  const maxHeight = rows.length ? 26 + KID_BAR_HEIGHT + 8 + 48 + rows.length * GROCERY_ROW : undefined;
  return (
    <>
      <section className={`flex flex-col rounded-[1.75rem] px-6 pb-4 pt-2 ${rows.length === 0 ? "" : "h-full"} ${GLASS}`} style={{ maxHeight }}>
        <GroceryAskLine onAsk={() => setAsking(true)} />
        {rows.length === 0
          ? <div className={`flex h-20 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.body}`}>Nothing waiting for a parent.</div>
          : <>
              <h2 className={`flex h-12 shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.label}`}>Waiting for a parent · {rows.length}</h2>
              <PagedList rows={rows} pager={pagerFor(shape)} />
            </>}
      </section>
      {asking && kids.length > 0 && (
        <KidRequestSheet mode="grocery" kids={kids} waiting={saved} compact={shape.compact} onClose={() => setAsking(false)} onDone={onRefresh} />
      )}
    </>
  );
}

const CLAMP = ["line-clamp-1", "line-clamp-1", "line-clamp-2", "line-clamp-3"];

/**
 * How the week's meals fit the height they have: how many lines each meal
 * gets (never a line cut in half), and on a very short wide window, dinner
 * only rather than three slivers.
 */
function mealsFit(height: number, wide: boolean): { types: string[]; lines: number } {
  if (height <= 0) return { types: MEAL_ORDER, lines: 2 };
  if (wide) {
    // Panel and day padding, the day's name, then per meal: its label and ~25 px lines, 8 px apart.
    const inner = height - 76;
    const perMeal = Math.floor(((inner - 24) / 3 - 16) / 25);
    if (perMeal >= 1) return { types: MEAL_ORDER, lines: Math.min(3, perMeal) };
    return { types: ["dinner"], lines: Math.max(1, Math.min(3, Math.floor((inner - 24) / 25))) };
  }
  // Header row and padding, then seven rows 6 px apart, ~28 px a line.
  const row = (height - 52 - 36) / 7;
  return { types: MEAL_ORDER, lines: row >= 56 ? 2 : 1 };
}

/** A meal with recipe steps opens guided cooking; the rest are plain text. */
function MealName({ meal, className, onCook }: { meal: KioskMeal | undefined; className: string; onCook: (meal: KioskMeal) => void }) {
  if (!meal) return <span className={`${className} text-muted-foreground/70`}>—</span>;
  if (!meal.hasRecipe) return <span className={className}>{meal.meal}</span>;
  // The clamp sits on the inner text (a `block` button would override its
  // display and let a long name wrap past its fixed row), and the button's
  // py-3/-my-3 makes the tap area 24 px taller than the text without moving it.
  return (
    <button type="button" onClick={() => onCook(meal)} aria-label={`Cook ${meal.meal}`} className="-my-3 block w-full min-w-0 rounded-lg py-3 text-left active:bg-primary/10">
      <span className={`${className} font-medium text-primary underline decoration-primary/40 decoration-2 underline-offset-4`}>
        <ChefHat className="mr-1.5 inline h-[1em] w-[1em] align-[-0.125em]" />{meal.meal}
      </span>
    </button>
  );
}

/** The week's meals, with school lunch above them on school days (components/kiosk/KioskMealsLunch.tsx). */
function MealsTab({ summary, wide, now, onCook }: { summary: KioskSummary; wide: boolean; now: Date; onCook: (meal: KioskMeal) => void }) {
  const lunch = mealsTabLunch(summary.school, summary.today, addDays(summary.today, 1), now, date => isSchoolDay(date, summary.calendar.events, summary.school));
  if (!lunch) return <MealsWeek summary={summary} wide={wide} onCook={onCook} />;
  return (
    <div className="flex h-full flex-col gap-3">
      <MealsLunchStrip lunch={lunch} glass={GLASS} />
      <div className="min-h-0 flex-1"><MealsWeek summary={summary} wide={wide} onCook={onCook} /></div>
    </div>
  );
}

function MealsWeek({ summary, wide, onCook }: { summary: KioskSummary; wide: boolean; onCook: (meal: KioskMeal) => void }) {
  const todayDow = new Date(`${summary.today}T12:00:00`).getDay();
  const [ref, height] = useHeight<HTMLElement>();
  const { types, lines } = mealsFit(height, wide);
  // A wide screen has room across, not down: one column per day.
  if (wide) {
    return (
      <section ref={ref} className={`grid h-full grid-cols-7 gap-2 rounded-[1.75rem] p-3 ${GLASS}`}>
        {WEEK_DAY_ORDER.map((dow, index) => {
          const date = addDays(summary.weekStart, index);
          const isToday = dow === todayDow;
          return (
            <div key={dow} className={`flex min-h-0 min-w-0 flex-col gap-2 rounded-2xl p-3 ${isToday ? "bg-primary/12 ring-1 ring-primary/35" : "odd:bg-muted/40"}`}>
              <p className="text-lg font-semibold leading-tight">
                {new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}
                {isToday && <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
              </p>
              {types.map(type => {
                const meal = summary.meals.find(item => item.dayOfWeek === dow && item.mealType === type);
                return (
                  <div key={type} className="min-h-0 flex-1 overflow-hidden">
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{type}</p>
                    <MealName meal={meal} onCook={onCook} className={`${CLAMP[lines]} text-lg leading-snug`} />
                  </div>
                );
              })}
            </div>
          );
        })}
      </section>
    );
  }
  return (
    <section ref={ref} className={`flex h-full flex-col rounded-[1.75rem] px-5 py-3 ${GLASS}`}>
      <div className="grid shrink-0 grid-cols-[7.5rem_repeat(3,minmax(0,1fr))] gap-3 px-3 pb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        <span />
        {MEAL_ORDER.map(type => <span key={type}>{type}</span>)}
      </div>
      <ul className="grid min-h-0 flex-1 grid-rows-7 gap-1.5">
        {WEEK_DAY_ORDER.map((dow, index) => {
          const date = addDays(summary.weekStart, index);
          const isToday = dow === todayDow;
          return (
            <li key={dow} className={`grid min-h-0 grid-cols-[7.5rem_repeat(3,minmax(0,1fr))] items-center gap-3 rounded-2xl px-3 ${isToday ? "bg-primary/12 ring-1 ring-primary/35" : "odd:bg-muted/40"}`}>
              <span className="text-lg font-semibold leading-tight">
                {new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}
                {isToday && <span className="block text-xs font-semibold uppercase tracking-wide text-primary">Today</span>}
              </span>
              {MEAL_ORDER.map(type => {
                const meal = summary.meals.find(item => item.dayOfWeek === dow && item.mealType === type);
                return (
                  <MealName key={type} meal={meal} onCook={onCook} className={`${CLAMP[lines]} text-lg leading-snug`} />
                );
              })}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The way back to the app: hold the clock for a moment. With an exit PIN set
 * it always asks for it; with none, it only works on a browser that's also
 * signed in to HomeHub, so the kids' tablet never gets a way to a sign-in
 * page. (It used to be a small icon in a strip across the top; the family
 * wanted the strip gone.)
 */
const ExitContext = createContext<(() => void) | undefined>(undefined);
const HOLD_TO_EXIT_MS = 900;

function HoldToExit({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const onExit = useContext(ExitContext);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!onExit) return <div className={className}>{children}</div>;
  const cancel = () => window.clearTimeout(timer.current);
  return (
    <div
      className={`touch-none ${className}`}
      data-testid="kiosk-exit"
      role="button"
      tabIndex={0}
      aria-label="Exit the wall screen (hold the clock)"
      onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onExit(); } }}
      onPointerDown={() => { cancel(); timer.current = window.setTimeout(onExit, HOLD_TO_EXIT_MS); }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={event => event.preventDefault()}
    >
      {children}
    </div>
  );
}

const SAVED_SUMMARY_KEY = "homehub-kiosk-last-summary";
const SAVED_SUMMARY_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * The last summary this paired screen loaded, so a restart shows the house at
 * once while the fresh one loads. Only today's, and at most 12 hours old; it's
 * the same data the screen already shows, and it's dropped when the screen is
 * un-paired.
 */
function readSavedSummary(): KioskSummary | null {
  try {
    const raw = localStorage.getItem(SAVED_SUMMARY_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { savedAt?: number; summary?: KioskSummary };
    if (!saved.summary || typeof saved.savedAt !== "number" || Date.now() - saved.savedAt > SAVED_SUMMARY_MAX_AGE_MS) return null;
    const today = new Date().toLocaleDateString("en-CA");
    return saved.summary.today === today ? saved.summary : null;
  } catch {
    return null;
  }
}

function saveSummary(summary: KioskSummary): void {
  try { localStorage.setItem(SAVED_SUMMARY_KEY, JSON.stringify({ savedAt: Date.now(), summary })); } catch { /* full or blocked: just load normally next time */ }
}

function forgetSavedSummary(): void {
  try { localStorage.removeItem(SAVED_SUMMARY_KEY); } catch { /* nothing to do */ }
}

const PIN_IDLE_MS = 30_000;

/** `compact`: a short window, so the title and dots sit beside a slimmer keypad instead of above it. */
function ExitPinPad({ onClose, compact = false }: { onClose: () => void; compact?: boolean }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(onClose, PIN_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [pin, onClose]);

  const submit = async () => {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/kiosk/exit-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      if (response.ok) {
        // The PIN only lets someone leave the wall screen: on the wall app the app must still ask for its
        // own sign-in, even if a sign-out from earlier didn't go through.
        if (isWallScreenApp()) await signOut();
        window.location.href = "/";
        return;
      }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setMessage(body?.error ?? "That didn't work. Try again.");
      setPin("");
    } catch {
      setMessage("No connection. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const press = (digit: string) => { setMessage(null); setPin(current => (current.length < 8 ? current + digit : current)); };
  const keyHeight = compact ? "h-14" : "h-16";
  const key = `flex ${keyHeight} items-center justify-center rounded-3xl bg-muted/70 text-3xl font-medium tabular-nums active:bg-muted`;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-md" role="dialog" aria-modal="true" aria-label="Enter the exit PIN">
      <div className={`rounded-[2rem] ${compact ? "flex items-center gap-6 p-5" : "w-[24rem] p-6"} ${GLASS} bg-white/90 dark:bg-neutral-900/85`}>
        <div className={compact ? "flex w-56 flex-col" : ""}>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xl font-semibold">Exit PIN</h2>
            <button type="button" onClick={onClose} aria-label="Cancel" className="flex h-12 w-12 items-center justify-center rounded-full active:bg-muted"><X className="h-6 w-6" /></button>
          </div>
          <div className="mb-2 flex h-10 items-center justify-center gap-3" aria-label={`${pin.length} digits entered`}>
            {Array.from({ length: Math.max(4, pin.length) }, (_, index) => (
              <span key={index} className={`h-4 w-4 rounded-full ${index < pin.length ? "bg-foreground" : "bg-muted-foreground/30"}`} />
            ))}
          </div>
          <p role="alert" className={`mb-3 text-center text-base font-medium text-destructive ${compact ? "min-h-6 leading-snug" : "h-6"}`}>{message}</p>
        </div>
        <div className={`grid grid-cols-3 ${compact ? "w-72 gap-2" : "gap-3"}`}>
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit => (
            <button key={digit} type="button" className={key} onClick={() => press(digit)}>{digit}</button>
          ))}
          <button type="button" className={key} onClick={() => setPin(current => current.slice(0, -1))} aria-label="Delete"><Delete className="h-7 w-7" /></button>
          <button type="button" className={key} onClick={() => press("0")}>0</button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={pin.length < 4 || busy}
            aria-label="Enter"
            className={`flex ${keyHeight} items-center justify-center rounded-3xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-40`}
          >
            {busy ? <Loader2 className="h-7 w-7 animate-spin" /> : <Check className="h-8 w-8" />}
          </button>
        </div>
      </div>
    </div>
  );
}

function NightClock({ now, onWake }: { now: Date; onWake: () => void }) {
  // While it's on screen the wall app dims the backlight (Settings → Wall screen → Dim at night). Anything that
  // takes it down (a tap, a timer, an alarm, a reminder, Talk) unmounts it, and the screen is bright at once.
  useEffect(() => {
    setWallNightClock(true);
    return () => setWallNightClock(false);
  }, []);
  return (
    <button
      type="button"
      onClick={onWake}
      className="flex min-h-screen w-full cursor-none select-none flex-col items-center justify-center bg-black text-neutral-500"
      aria-label="Wake the screen"
    >
      <Moon className="mb-6 h-10 w-10" />
      <span className="font-serif text-8xl font-medium tabular-nums">
        {now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
      </span>
      <span className="mt-4 text-2xl">Tap to wake</span>
    </button>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background px-10 text-center">
      <h1 className="font-serif text-4xl font-semibold">{title}</h1>
      <div className="max-w-xl space-y-3 text-xl text-muted-foreground">{children}</div>
    </div>
  );
}

function PairingScreen({ initialMessage, onPaired, linkKey }: {
  initialMessage?: string; onPaired: () => void;
  /** A key from a #key=… link (Kiosk takes it out of the address bar); a new object each time one arrives. */
  linkKey: { key: string } | null;
}) {
  const [key, setKey] = useState("");
  const [message, setMessage] = useState(initialMessage ?? "");
  const [busy, setBusy] = useState(false);

  const pair = useCallback(async (candidate: string) => {
    if (!candidate.trim()) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/kiosk/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: candidate.trim() }),
      });
      if (response.ok) { onPaired(); return; }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setMessage(body?.error ?? "Couldn't pair this screen. Try again.");
    } catch {
      setMessage("Couldn't reach HomeHub. Check the internet connection and try again.");
    } finally {
      setBusy(false);
    }
  }, [onPaired]);

  // A link ending in #key=… pairs without typing (useKeyFromLink). Each key is tried once.
  const triedLink = useRef<{ key: string } | null>(null);
  useEffect(() => {
    if (!linkKey || triedLink.current === linkKey) return;
    triedLink.current = linkKey;
    void pair(linkKey.key);
  }, [linkKey, pair]);

  // Back from signing in for "Use my HomeHub sign-in": finish pairing, then sign out here.
  const pairWithSignIn = useCallback(async (fromSignIn: boolean) => {
    setBusy(true);
    setMessage("");
    const problem = await openWallScreen({ signOutAfter: true, signInIfNeeded: !fromSignIn });
    // On success openWallScreen reloads /kiosk, now paired (or goes to the sign-in page).
    if (problem) { setMessage(problem); setBusy(false); }
  }, []);
  // Never leave a parent signed in at the wall: back from signing in (the flag), or signed in inside the
  // wall screen app however that happened (the app was restarted mid sign-in and lost the flag, say).
  useEffect(() => {
    const fromSignIn = takePairAfterSignIn();
    if (!fromSignIn && !isWallScreenApp()) return;
    let cancelled = false;
    void checkSignedInToApp().then(signedIn => { if (!cancelled && signedIn) void pairWithSignIn(true); });
    return () => { cancelled = true; };
  }, [pairWithSignIn]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-10 text-center">
      <h1 className="font-serif text-4xl font-bold">Pair this screen</h1>
      <p className="max-w-xl text-xl text-muted-foreground">Enter the HomeHub screen key once. This screen will remember it.</p>
      <form className="flex w-full max-w-xl flex-col gap-4" onSubmit={event => { event.preventDefault(); void pair(key); }}>
        <input
          type="password"
          value={key}
          onChange={event => setKey(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-label="Screen key"
          placeholder="Screen key"
          className="rounded-2xl border-2 border-border bg-card px-6 py-5 text-center text-2xl focus:border-primary focus:outline-none"
        />
        <button type="submit" disabled={busy || !key.trim()} className="min-h-20 rounded-2xl bg-primary text-2xl font-bold text-primary-foreground disabled:opacity-50">
          {busy ? "Pairing…" : "Pair this screen"}
        </button>
      </form>
      <div className="flex w-full max-w-xl items-center gap-4 text-lg text-muted-foreground">
        <span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" />
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void pairWithSignIn(false)}
        className="min-h-20 w-full max-w-xl rounded-2xl border-2 border-primary/40 text-2xl font-bold text-primary active:bg-primary/10 disabled:opacity-50"
      >
        Use my HomeHub sign-in
      </button>
      <p className="max-w-xl text-center text-lg text-muted-foreground">
        For a household admin. Sign in once, the screen pairs, and HomeHub signs you out here; the wall screen stays paired.
      </p>
      {message && <p role="alert" className="text-xl font-semibold text-destructive">{message}</p>}
    </div>
  );
}

/**
 * True when this browser is also signed in to HomeHub (a parent's computer or
 * phone), never on the wall tablet, which pairing signs out. Only then does
 * the screen offer a way back to the app: on the tablet, "Exit" would just
 * strand the kids on a sign-in page.
 */
function useSignedInToApp(): { signedIn: boolean; checks: number } {
  const [signedIn, setSignedIn] = useState(false);
  // Counts answers that said "signed in", so the wall app's sign-out runs again after one that failed.
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const check = () => fetch("/api/auth/session", { credentials: "include", cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<{ signedIn?: boolean }> : { signedIn: false })
      .then(body => {
        if (cancelled) return;
        setSignedIn(body.signedIn === true);
        if (body.signedIn === true) setChecks(count => count + 1);
      })
      .catch(() => undefined);
    void check();
    const timer = window.setInterval(() => void check(), 5 * 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  return { signedIn, checks };
}

/**
 * A link ending in #key=… pairs without typing. The part after # is never sent
 * to the server or logged. It's taken out of the address bar at once, when the
 * page opens and when only the # part changes in an open tab (hashchange), and
 * kept in memory only for the pairing screen.
 */
function useKeyFromLink(): { key: string } | null {
  const [linkKey, setLinkKey] = useState<{ key: string } | null>(null);
  useEffect(() => {
    const take = () => {
      const key = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("key");
      if (!key) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      setLinkKey({ key });
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  return linkKey;
}

export default function Kiosk() {
  const linkKey = useKeyFromLink();
  const [state, setState] = useState<LoadState>(() => {
    const saved = readSavedSummary();
    return saved ? { kind: "ready", summary: saved } : { kind: "loading" };
  });
  const { signedIn: sessionInThisBrowser, checks: sessionChecks } = useSignedInToApp();
  // The wall screen app is always the wall tablet: a HomeHub sign-in there (left over from pairing, or a
  // parent who signed in some other way) is signed out, and "Back to HomeHub" never shows to the kids,
  // not even for the moment before that sign-out lands. Nothing on the screen changes, so no reload
  // either (that reload made the screen draw twice on start).
  // Only once the screen is paired: the pairing screen does its own pair-then-sign-out, and signing out
  // underneath it would make that pairing fail.
  const signedInToApp = sessionInThisBrowser && !isWallScreenApp();
  const pairedScreen = state.kind === "ready";
  useEffect(() => {
    if (!pairedScreen || !sessionInThisBrowser || !isWallScreenApp()) return;
    // Again on every check that still finds the session (every 5 minutes), so a failed sign-out doesn't stick.
    void signOut();
  }, [pairedScreen, sessionInThisBrowser, sessionChecks]);
  // Not on a parent's computer: full screen there would just get in the way.
  const goFullscreen = useKioskFullscreen(!signedInToApp);
  // The wall screen app's battery temperature, for parents' heat alert (shows nothing here).
  useTabletBatteryReport(pairedScreen && isWallScreenApp());
  const shape = useScreenShape();
  // Lives here, not in the Music tab, so music on this computer keeps playing
  // when someone switches tabs. Nothing loads until "Play on this computer".
  const webPlayback = useWebPlayback(() => undefined);
  const canPlayHere = signedInToApp && canPlayInThisBrowser();
  const [tab, setTab] = useState<Tab>("home");
  /** Bumped to draw the current tab again from its top view (its own button tapped again, or the screen left alone). */
  const [tabReset, setTabReset] = useState(0);
  // Which section the Kids tab shows. Kept while the screen is in use (a kid
  // checking scores isn't sent back to Chores on every tab switch); going back
  // to Home after a while untouched resets it to Chores.
  const [kidsSection, setKidsSection] = useState<KidsSection>("chores");
  // A day Home's "+N more" asked Calendar to show (its page), or null for Calendar's own first page.
  const [calendarFocus, setCalendarFocus] = useState<string | null>(null);
  // Leaving Calendar forgets it: the tab bar opens Calendar on its usual page.
  useEffect(() => { if (tab !== "calendar") setCalendarFocus(null); }, [tab]);
  // Crashes go to the server log: which tab, and errors that escape React.
  // Set while rendering (a plain assignment), so a crash on the first draw
  // already knows its tab. Kids names its section ("kids-teams"): the log
  // takes only letters and hyphens.
  setCrashReportTab(tab === "kids" ? `kids-${kidsSection}` : tab);
  useEffect(() => listenForKioskErrors(), []);
  // Home's own feeds live here, so going back to Home shows what's known at once (polling music only on Home).
  const homeMusic = useQuickMusic(state.kind === "ready" && tab === "home");
  const { data: homeThermostats, reload: reloadThermostats } = useKioskThermostats();
  const { cameras: homeCameras, loading: camerasLoading } = useKioskCameras();
  const firstThermostats = useRef(homeThermostats);
  // Paired just now (it mounted before pairing, when it couldn't load): ask again at once.
  const wasReady = useRef(state.kind === "ready");
  useEffect(() => {
    if (state.kind === "ready" && !wasReady.current) { reloadThermostats(); void loadKioskCameras(true); }
    wasReady.current = state.kind === "ready";
  }, [state.kind, reloadThermostats]);
  // A feed that doesn't answer (offline, not set up) stops holding its slot after a while.
  const [homeFeedsWaited, setHomeFeedsWaited] = useState(false);
  useEffect(() => {
    if (state.kind !== "ready" || homeFeedsWaited) return;
    const timer = window.setTimeout(() => setHomeFeedsWaited(true), HOME_FEEDS_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [state.kind, homeFeedsWaited]);
  const homePending: HomePending = {
    music: !homeMusic.loaded && !homeFeedsWaited,
    thermostats: homeThermostats === firstThermostats.current && !homeFeedsWaited,
    cameras: camerasLoading && !homeFeedsWaited,
  };
  // For the anonymous wake numbers in the voice log (which tab the name was said on; Kids by section, as before).
  useEffect(() => noteScreenTab(tab === "kids" ? (kidsSection === "grocery" ? "chores" : kidsSection) : tab), [tab, kidsSection]);
  // Guided cooking for one of this week's meals (read-only; its timers are the screen's own).
  const [cooking, setCooking] = useState<{ id: string; meal: string } | null>(null);
  const fantasy = useKioskFantasy(tab === "kids" && kidsSection === "teams");
  const babysitter = useKioskBabysitter(tab === "sitter");
  const tabs = TABS.filter(t => t.id !== "sitter" || babysitter.on);
  // Kids' sections: Teams once a parent set up fantasy teams, Grocery when there are kids to ask.
  const routines = useKioskRoutines(state.kind === "ready");
  const kidsSections: KidsSection[] = ["chores", ...(routines.routines.length ? ["routines" as const] : []), ...(fantasy.configured ? ["teams" as const] : []), ...(state.kind === "ready" && state.summary.kids?.length ? ["grocery" as const] : []), ...(state.kind === "ready" && state.summary.coloringPages ? ["coloring" as const] : [])];
  const kidsSectionShown: KidsSection = kidsSections.includes(kidsSection) ? kidsSection : "chores";
  // Switched off (or its time ran out) while open: back to Home.
  useEffect(() => { if (tab === "sitter" && !babysitter.on) setTab("home"); }, [tab, babysitter.on]);
  const [offline, setOffline] = useState(false);
  const [peekUntil, setPeekUntil] = useState(0);
  const now = useNow(15_000);
  // School morning (components/kiosk/schoolMorningView.ts): on school mornings a view takes Home's place,
  // from the earlier of the kids' first Hatch wake-up and the parent's start time until the bus has gone. Home leaves it for the day; a tile brings it back.
  const readySummary = state.kind === "ready" ? state.summary : null;
  const morningWindow = useMemo(() => readySummary ? schoolMorningWindow({
    config: readySummary.schoolMorning,
    schoolDay: isSchoolDay(readySummary.today, readySummary.calendar.events, readySummary.school),
    departures: readySummary.departures ?? [],
  }) : null, [readySummary]);
  const morningDay = readySummary?.today ?? "";
  const [morningAwayOn, setMorningAwayOn] = useState<string | null>(() => readMorningDay(MORNING_AWAY_KEY));
  const morningOn = inMorningWindow(morningWindow, now);
  const morningShowing = schoolMorningShowing(morningWindow, now, morningDay, morningAwayOn);
  const leaveMorning = () => { setMorningAwayOn(morningDay); writeMorningDay(MORNING_AWAY_KEY, morningDay); };
  const openMorning = () => { setMorningAwayOn(null); writeMorningDay(MORNING_AWAY_KEY, null); setTab("home"); };
  // When the window opens the screen goes to Home (where the view is), once a day: tapping away isn't undone.
  useEffect(() => {
    if (!morningShowing || readMorningDay(MORNING_POPPED_KEY) === morningDay) return;
    writeMorningDay(MORNING_POPPED_KEY, morningDay);
    setTab("home");
  }, [morningShowing, morningDay]);
  // The bus countdown opening during the School morning view: on the view (its own big countdown and every
  // kid's routine), not the full-screen countdown over another tab, which would hide the last steps (family
  // survey, 2026-12-15). Once per departure, so a tap away afterwards stays away.
  const busKey = morningShowing && readySummary ? activeDeparture(readySummary.departures ?? [], now)?.key ?? null : null;
  const busShownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!busKey || busShownFor.current === busKey) return;
    busShownFor.current = busKey;
    setTab("home");
  }, [busKey]);
  const loadedDay = useRef<string | null>(null);
  const lastTouch = useRef(Date.now());
  /** The last real touch, 0 until the first (the picture frame's schedule doesn't count the page loading as one). */
  const lastTap = useRef(0);
  const timeZone = useMemo(() => getResolvedTimeZone(), []);
  const { timers, start: startTimer, remove: removeTimer, adjust: adjustTimer } = useKioskTimers();
  // The timer shown big (TimerFocus), by id; closes when that timer is gone.
  const [openTimer, setOpenTimer] = useState<string | null>(null);
  useEffect(() => {
    if (openTimer && !timers.some(timer => timer.id === openTimer)) setOpenTimer(null);
  }, [openTimer, timers]);
  const [pinPadOpen, setPinPadOpen] = useState(false);
  const closePinPad = useCallback(() => setPinPadOpen(false), []);
  // Reminders tapped Done here, hidden right away before the next refresh confirms it.
  const [doneHere, setDoneHere] = useState<Set<string>>(() => new Set());

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/kiosk/summary?timezone=${encodeURIComponent(timeZone)}`, { cache: "no-store" });
      if (response.status === 401) {
        forgetSavedSummary();
        setState({ kind: "needsPairing" });
        return;
      }
      if (response.status === 503) {
        const body = await response.json().catch(() => null) as { code?: string; error?: string } | null;
        if (body?.code === "not_configured") { forgetSavedSummary(); setState({ kind: "notConfigured" }); return; }
        throw new Error(body?.error ?? "Server said 503");
      }
      if (!response.ok) throw new Error(`Server said ${response.status}`);
      const summary = await response.json() as KioskSummary;
      // A new day is a good moment to pick up any new version of the app.
      if (loadedDay.current && loadedDay.current !== summary.today) {
        window.location.reload();
        return;
      }
      loadedDay.current = summary.today;
      saveSummary(summary);
      setOffline(false);
      setState({ kind: "ready", summary });
    } catch (error) {
      // Keep showing the last good data if the connection blips.
      setOffline(true);
      setState(current => current.kind === "ready" ? current : { kind: "error", message: error instanceof Error ? error.message : "Couldn't load" });
    }
  }, [timeZone]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("online", onVisible); };
  }, [load]);

  // Right after a server restart calendars take a while to download; until
  // they're in, check every few seconds instead of every minute.
  const calendarPending = state.kind === "ready" && (state.summary.calendar.pending?.length ?? 0) > 0;
  useEffect(() => {
    if (!calendarPending) return;
    const timer = window.setInterval(() => void load(), PENDING_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [calendarPending, load]);

  // Keep the display from sleeping while it is showing the dashboard.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const request = async () => {
      try { lock = (await navigator.wakeLock?.request("screen")) ?? null; } catch { /* not supported or denied */ }
    };
    void request();
    const onVisible = () => { if (document.visibilityState === "visible") void request(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); void lock?.release(); };
  }, []);

  // Wander off to another tab and the screen finds its own way back to Home.
  const idleResetFor = useRef<number | null>(null);
  useEffect(() => {
    // Home too: an open sheet there (the thermostats, the message board) closes, once per quiet spell.
    const timer = window.setInterval(() => {
      if (!idleBackToHome(Date.now(), lastTouch.current, idleResetFor.current, BACK_TO_HOME_MS)) return;
      idleResetFor.current = lastTouch.current;
      setTab("home"); setKidsSection("chores"); setTabReset(count => count + 1);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, []);
  /** A tab button: another tab opens; the tab you're on goes back to its top view (a sub-view is never a trap). */
  const selectTab = (id: Tab) => {
    // From another tab, Home goes back to the School morning view while it's on; on the view itself, the
    // Home button means Home: it leaves the view for the day (Home's tile brings it back).
    if (id === "home" && tab === "home" && morningShowing) leaveMorning();
    const next = tapTab({ tab, reset: tabReset }, id);
    if (next.sameTab) {
      if (id === "kids") setKidsSection("chores");
      if (id === "calendar") setCalendarFocus(null);
      setThermostatsWanted(false);
    }
    setTab(next.tab);
    setTabReset(next.reset);
  };

  const touch = () => { lastTouch.current = Date.now(); lastTap.current = lastTouch.current; };

  // Chores checked off here moments ago: they stay where they were, with Undo, for UNDO_SHOW_MS.
  const [recentDone, setRecentDone] = useState<Array<{ chore: KioskChore; index: number; until: number }>>([]);
  useEffect(() => {
    if (!recentDone.length) return;
    const next = Math.min(...recentDone.map(item => item.until));
    const timer = window.setTimeout(() => setRecentDone(list => list.filter(item => item.until > Date.now())), Math.max(0, next - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [recentDone]);

  /** Checks a chore off, then refreshes. Returns a message if it didn't work. */
  const completeChore = useCallback(async (chore: KioskChore): Promise<string | null> => {
    const index = state.kind === "ready" ? Math.max(0, state.summary.chores.findIndex(item => item.id === chore.id)) : 0;
    try {
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(chore.id)}/complete`, { method: "POST" });
      const body = await response.json().catch(() => null) as { error?: string; undoMs?: number } | null;
      if (!response.ok) {
        await load();
        return body?.error ?? "Couldn't save that. Try again.";
      }
      // A plain chore: Undo for a few seconds (a paid one waits for a parent, so the server says 0).
      if ((body?.undoMs ?? 0) > 0) {
        const until = Date.now() + Math.min(UNDO_SHOW_MS, body!.undoMs! - 3_000);
        setRecentDone(list => [...list.filter(item => item.chore.id !== chore.id), { chore, index, until }]);
      }
      await load();
      return null;
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load, state]);

  /** Takes back a chore checked off here moments ago (POST /api/kiosk/chores/:id/undo). */
  const undoChore = useCallback(async (id: string): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/chores/${encodeURIComponent(id)}/undo`, { method: "POST" });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setRecentDone(list => list.filter(item => item.chore.id !== id));
      await load();
      return response.ok ? null : body?.error ?? "Couldn't undo that.";
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load]);
  const choreActions = useMemo<ChoreActions>(() => ({
    complete: completeChore, undo: undoChore, recent: new Set(recentDone.map(item => item.chore.id)),
  }), [completeChore, undoChore, recentDone]);

  /** Marks a reminder done for today, then refreshes. Returns a message if it didn't work. */
  const completeReminder = useCallback(async (id: string): Promise<string | null> => {
    try {
      const response = await fetch(`/api/kiosk/reminders/${encodeURIComponent(id)}/done`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: timeZone }),
      });
      if (!response.ok && response.status !== 404) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        return body?.error ?? "Couldn't save that. Try again.";
      }
      setDoneHere(current => new Set(current).add(id));
      void load();
      return null;
    } catch {
      return "No connection. Try again in a moment.";
    }
  }, [load, timeZone]);

  /**
   * Opens a tab, or a section of Kids: "calendar", "kids/teams". Voice and
   * Home's "now" strip use it. `strict`: a section this screen doesn't have
   * opens nothing; otherwise Kids opens on its last section.
   */
  const openTarget = (target: string, strict = false) => {
    const [nextTab, part] = target.split("/") as [Tab, string | undefined];
    if (!tabs.some(item => item.id === nextTab)) return;
    // "calendar/2026-12-14": the Calendar page with that day.
    if (nextTab === "calendar") {
      lastTouch.current = Date.now();
      setCalendarFocus(part && /^\d{4}-\d{2}-\d{2}$/.test(part) ? part : null);
      setTab("calendar");
      return;
    }
    const section = part as KidsSection | undefined;
    const known = !!section && kidsSections.includes(section);
    if (section && !known && strict) return;
    lastTouch.current = Date.now();
    if (known) setKidsSection(section!);
    setTab(nextTab);
  };

  const voice = useKioskVoice({
    timeZone,
    timerControls: { timers, start: startTimer, remove: removeTimer, max: MAX_TIMERS },
    onChanged: () => void load(),
    // After a voice command, show what it did (music, chores…), if this screen has that tab.
    // A section this screen doesn't have (fantasy off): stay put rather than land somewhere else.
    onShowTab: next => openTarget(next, true),
  });
  // Hearing its name opens Talk, like tapping it. Not while Talk, the PIN pad or a ringing timer is up.
  const ringing = timers.some(timer => timer.endsAt <= now.getTime());
  // While an answer is up (or being said) the name still works: it interrupts and starts over.
  const voiceBusy = voice.phase.kind === "starting" || voice.phase.kind === "listening" || voice.phase.kind === "thinking";
  const [wakeNoteSpace, setWakeNoteSpace] = useState(0);
  const wake = withFakeWake(useWakeWord({ busy: voiceBusy || pinPadOpen || ringing, onWake: () => void voice.listen(), paired: state.kind === "ready" }));

  const serverReminders = state.kind === "ready" ? state.summary.reminders ?? NO_REMINDERS : NO_REMINDERS;
  const reminders = useMemo(
    () => serverReminders.map(reminder => doneHere.has(reminder.id) ? { ...reminder, doneToday: true } : reminder),
    [serverReminders, doneHere],
  );
  const dueReminders = useMemo(() => activeReminders(reminders, now), [reminders, now]);
  useReminderAnnouncements(dueReminders, now, state.kind === "ready" ? state.summary.today : "");
  const dueReminderIds = useMemo(() => new Set(dueReminders.map(reminder => reminder.id)), [dueReminders]);
  // Pop-ups (components/kiosk/KioskPopups.tsx): a thermostat alert, a routine starting, "leave by", rain on the way.
  const popupItems = useMemo<PopupItem[]>(() => readySummary ? [
    ...thermostatPopups(homeThermostats),
    ...leavePopups(readySummary.calendar.events, now),
    ...routinePopups(readySummary.routines, now, readySummary.today),
    ...rainPopups(readySummary.weather, now),
  ] : [], [readySummary, homeThermostats, now]);
  // A tapped thermostat pop-up opens the thermostats on Home.
  /** A thermostat pop-up was tapped: Home opens its thermostats view, then says so (so drawing Home again never reopens it). */
  const [thermostatsWanted, setThermostatsWanted] = useState(false);
  const openPopup = (item: PopupItem) => {
    if (item.kind === "thermostat") { setTab("home"); setThermostatsWanted(true); }
    else if (item.kind === "routine") openTarget("kids/routines");
  };
  // The household's colour theme (Settings → Look & feel), same as the app.
  const themeId = state.kind === "ready" ? state.summary.theme : undefined;
  useEffect(() => { applyTheme(themeId); }, [themeId]);
  // Settings → Wall screen → Dim at night, handed to the wall app (lib/wallAppNight.ts); the night clock says when.
  const nightDim = nightDimFrom(state.kind === "ready" ? state.summary.nightDim : undefined);
  useEffect(() => { setWallNightSetting({ enabled: nightDim.enabled, level: nightDim.level }); }, [nightDim.enabled, nightDim.level]);

  // The picture frame: one photo in a mat, after a while untouched and/or on a schedule (lib/kioskFrame.ts).
  // Anything that has to stay on screen keeps it away and wakes it.
  const frame = state.kind === "ready" ? state.summary.frame ?? null : null;
  // A frame photo that won't load: the dashboard (and at night the night clock) instead of an empty mat.
  const [brokenFrame, setBrokenFrame] = useState<string | null>(null);
  const frameUsable = frame && brokenFrame !== frame.photoVersion ? frame : null;
  const nightHours = inNightClockHours(now.getHours());
  const frameBlocked = dueReminders.length > 0 || timers.length > 0 || voice.phase.kind !== "idle" || !!cooking || pinPadOpen || !!openTimer;
  const { asleep: frameAsleep, wake: wakeFrame } = useFrameSleep({ frame: frameUsable, blocked: frameBlocked, lastTouch: lastTap, night: nightHours });
  // Waking shows Home, not whatever tab was left open.
  useEffect(() => {
    if (!frameAsleep) return;
    setTab("home");
    setKidsSection("chores");
  }, [frameAsleep]);

  if (state.kind === "loading") return <BrandedSplash wall label="Getting the house ready…" />;
  if (state.kind === "needsPairing") return <PairingScreen initialMessage={state.message} onPaired={() => void load()} linkKey={linkKey} />;
  if (state.kind === "notConfigured") {
    return (
      <Notice title="This screen isn't set up yet">
        <p>Add a screen key to HomeHub, then reload this page.</p>
        <p>In Railway, add a variable named <strong>KIOSK_PAIRING_KEY</strong> with a long secret (16 or more characters).</p>
      </Notice>
    );
  }
  if (state.kind === "error") return <Notice title="Can't reach HomeHub"><p>{state.message}. Trying again in a minute.</p></Notice>;

  // The School morning view can start before 6 (an early Hatch wake): it wins over the night clock.
  const isNight = inNightClockHours(now.getHours()) && !morningShowing;
  // A reminder or timer wakes the screen up, even at night.
  // So does talking to it: the clock never takes over mid-sentence.
  // A camera view (opened by voice or the Cameras tile) keeps it away too, so the video isn't dimmed.
  // During the picture frame's scheduled hours the frame replaces the night clock.
  const frameHours = !!frameUsable && frameScheduledNow(frameUsable.schedule, now);
  if (isNight && !frameHours && now.getTime() > peekUntil && dueReminders.length === 0 && timers.length === 0 && voice.phase.kind === "idle" && !cooking && !kioskCameraOpen()) {
    return <NightClock now={now} onWake={() => { unlockKioskAudio(); setPeekUntil(Date.now() + NIGHT_PEEK_MS); }} />;
  }

  const summary = { ...state.summary, reminders, chores: withRecentlyDone(state.summary.chores, recentDone) };
  const soundOff = kioskAudioLocked() && (reminders.length > 0 || timers.length > 0);
  // Settings → Wall screen → Light & dark; automatic is dark from sunset to sunrise.
  const isDark = kioskIsDark(summary.display, now, summary.weather ? summary.weather.isDay : null);
  // Settings → Wall screen → Timer alarm; today's loud beeps until a parent picks something else.
  const timerAlarm = timerAlarmFrom(summary.timerAlarm);
  // Anything but the tall portrait tablet: height is what runs out, so pinned alerts take less of it.
  const pinnedTight = !shape.tall || shape.wide;
  const onExit = summary.exitPinSet || signedInToApp
    ? () => { if (summary.exitPinSet) setPinPadOpen(true); else window.location.href = "/"; }
    : undefined;
  // Everyone the screen knows, so two people never share a dot's letters.
  const dotPeople = dotLabels([
    ...(summary.notes?.people ?? []),
    ...(summary.kids ?? []),
    ...(summary.points?.kids ?? []),
    ...summary.chores.flatMap(chore => (chore.assigneeName ? [{ name: chore.assigneeName, initials: chore.assigneeInitials }] : [])),
  ]);
  // Who has a photo is known by member id; chores and reminders name people, so map names to ids.
  const avatarNames = idsByName([
    ...(summary.notes?.people ?? []),
    ...(summary.kids ?? []),
    ...(summary.points?.kids ?? []).map(kid => ({ id: kid.memberId, name: kid.name })),
    ...summary.calendar.events.flatMap(event => event.people ?? []).filter(person => person.id !== "0"),
  ]);
  return (
    <AvatarNamesContext.Provider value={avatarNames}>
    <DotLabels.Provider value={dotPeople}>
    <ChoreActionsContext.Provider value={choreActions}>
    <ExitContext.Provider value={onExit}>
    <div data-kiosk-root className={`relative isolate flex h-[100dvh] select-none flex-col overflow-hidden pt-[env(safe-area-inset-top)] text-foreground ${isDark ? "dark" : ""}`} onPointerDown={() => { touch(); unlockKioskAudio(); goFullscreen(); }} onKeyDown={touch}>
      <Backdrop summary={summary} isDay={!isDark} calm={tab !== "home"} now={now} />
      {/* Snow or rain falling behind Home's cards while it's snowing or raining now (Settings → Wall screen → Snow and rain). */}
      {tab === "home" && !morningShowing && <WeatherEffect code={summary.weather?.code} enabled={summary.weatherEffects !== false} dark={isDark} />}
      {/* Floats over the top and fades away a few seconds after a tap: the screen is full-bleed. Home draws
          its own in the clock's corner (every shape), so it never sits over the ticker at the top. */}
      {tab !== "home" && <KioskModeBar exitHint={!!onExit} />}
      {/* Home draws its own, bigger clock and weather. One slim line on a
          landscape or short screen while reminders or timers are pinned, so
          the tab keeps its room. */}
      {tab !== "home" && <TopBar now={now} size={shape.compact || (pinnedTight && (dueReminders.length > 0 || timers.length > 0)) ? "compact" : "normal"} />}
      <div className={`shrink-0 empty:hidden ${tab === "home" ? "pt-3" : ""}`}>
      {offline && (
        <p className="mx-4 mb-2 flex items-center gap-2 rounded-2xl bg-amber-100/95 px-5 py-2 text-lg font-semibold text-amber-900 dark:bg-amber-500/25 dark:text-amber-100">
          <WifiOff className="h-5 w-5" /> Offline. Showing the last update.
        </p>
      )}
      {soundOff && (
        <p className="mx-4 mb-2 flex items-center gap-2 rounded-2xl bg-sky-100/95 px-5 py-2 text-lg font-semibold text-sky-900 dark:bg-sky-500/25 dark:text-sky-100">
          <Volume2 className="h-5 w-5" /> Sound is off until someone taps the screen.
        </p>
      )}
      <ReminderAlerts reminders={dueReminders} onDone={completeReminder} short={pinnedTight} wide={shape.wide} />
      <KioskPopups items={popupItems} now={now} short={pinnedTight} glass={GLASS} onOpen={openPopup} />
      {tab !== "home" && <TimerStrip timers={timers} onRemove={removeTimer} onOpen={setOpenTimer} glass={GLASS} />}
      {/* A dismissed bus countdown's pill (Home has the now strip's line instead); the full screen is at the root. */}
      {tab !== "home" && <DeparturePill departures={summary.departures ?? []} today={summary.today} now={now} glass={GLASS} />}
      </div>
      {/* Nothing scrolls: every tab fits what it shows to the space it has. */}
      {/* While the wake note shows above Talk, the tab ends above it (its bottom sits at the bar's top edge). */}
      <main className="min-h-0 flex-1 overflow-hidden px-4 pb-3" style={wakeNoteSpace ? { paddingBottom: wakeNoteSpace + HOME_GAP } : undefined}>
        {/* One tab's crash stays in that tab, never a white screen. */}
        <KioskTabBoundary key={`${tab}:${tabReset}`} glass={GLASS}>
        {tab === "home" && morningShowing && morningWindow && (
          <SchoolMorningView morning={morningWindow} config={summary.schoolMorning!} now={now} today={summary.today} weather={summary.weather}
            lunches={summary.school?.lunches ?? []} kids={summary.kids ?? []} kidRecesses={summary.school?.kidRecesses} routines={routines}
            reminders={reminders} onReminderDone={completeReminder} schoolDays={summary.school?.days}
            popupsBlocked={ringing || pinPadOpen || kioskCameraOpen()}
            verse={verseShowing(now, verseHours((summary as unknown as { ticker?: { verseHours?: unknown } | null }).ticker)) ? tickerItems(summary as unknown as { ticker?: { items?: unknown } | null }) : []}
            glass={GLASS} wide={shape.wide} compact={shape.compact} onHome={() => selectTab("home")} wrapClock={clock => <HoldToExit>{clock}</HoldToExit>} />
        )}
        {tab === "home" && !morningShowing && <HomeTab schoolMorningTile={morningOn && morningWindow ? { open: openMorning, line: morningTileLine(morningWindow, now) } : null} summary={summary} now={now} onOpen={setTab} onOpenTarget={target => openTarget(target)} shape={shape} timers={timers} onRemoveTimer={removeTimer} onOpenTimer={setOpenTimer} onRefresh={() => void load()} music={homeMusic} thermostats={homeThermostats} cameras={homeCameras} pending={homePending} answered={homeMusic.loaded && homeThermostats !== firstThermostats.current && !camerasLoading} dueReminderIds={dueReminderIds} thermostatsWanted={thermostatsWanted} onThermostatsShown={() => setThermostatsWanted(false)} />}
        {tab === "calendar" && <div className="flex h-full min-h-0 flex-col gap-3">
          <CountdownStrip countdowns={summary.countdowns ?? []} glass={GLASS} />
          <div className="min-h-0 flex-1"><CalendarTab calendar={summary.calendar} today={summary.today} now={now} shape={shape} kit={{ GLASS, PagedList }} focusDay={calendarFocus} /></div>
        </div>}
        {tab === "kids" && (
          <KidsTab
            sections={kidsSections}
            section={kidsSectionShown}
            onSection={setKidsSection}
            summary={summary}
            shape={shape}
            onRefresh={() => void load()}
            fantasy={fantasy}
            routines={routines}
            now={now}
          />
        )}
        {tab === "meals" && <MealsTab key={shape.wide ? "wide" : "tall"} summary={summary} wide={shape.wide} now={now} onCook={meal => setCooking({ id: meal.id, meal: meal.meal })} />}
        {tab === "sitter" && babysitter.on && <BabysitterTab babysitter={babysitter} kit={{ GLASS, PagedList }} />}
        {tab === "music" && <MusicTab webPlayback={canPlayHere ? webPlayback : null} />}
        </KioskTabBoundary>
      </main>
      <nav className={`mx-4 ${shape.compact ? "mb-[max(0.75rem,env(safe-area-inset-bottom))]" : "mb-[max(1rem,env(safe-area-inset-bottom))]"} grid shrink-0 gap-1.5 rounded-[2rem] p-2 ${GLASS}`} style={{ gridTemplateColumns: `repeat(${tabs.length},minmax(0,1fr)) minmax(0,1.35fr)` }} aria-label="Screens">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => selectTab(id)}
            aria-label={label}
            aria-current={tab === id ? "page" : undefined}
            className={`flex items-center justify-center rounded-[1.5rem] transition-colors ${NAV_BUTTON[shape.compact ? "compact" : "normal"]} ${tab === id ? "bg-primary text-primary-foreground shadow-md shadow-primary/30" : "text-muted-foreground active:bg-muted"}`}
          >
            <Icon className={NAV_ICON[shape.compact ? "compact" : "normal"]} />
            <span className={`max-w-full truncate px-0.5 ${KIOSK_NAV.label}`}>{label}</span>
          </button>
        ))}
        <VoiceButton compact={shape.compact} phase={voice.phase} onListen={() => void voice.listen()} onStop={voice.stop} wake={<WakeIndicator status={wake} compact={shape.compact} onNoteSpace={setWakeNoteSpace} />} wakeLabel={wakeLabel(wake)} />
      </nav>
      {cooking && (
        <KioskCooking
          mealId={cooking.id}
          mealName={cooking.meal}
          timeZone={timeZone}
          glass={GLASS}
          timers={timers}
          onStartTimer={startTimer}
          onRemoveTimer={removeTimer}
          onOpenTimer={setOpenTimer}
          onTalk={() => void voice.listen()}
          onClose={() => setCooking(null)}
        />
      )}
      {/* A tapped timer, big, over the tab (and cooking); Talk's sheet still shows over it. */}
      {openTimer && (
        <TimerFocus
          timers={timers}
          id={openTimer}
          onSelect={setOpenTimer}
          onAdjust={adjustTimer}
          onRemove={removeTimer}
          onClose={() => setOpenTimer(null)}
          compact={shape.compact}
        />
      )}
      {/* Timers are started by voice (or a cooking step); when one runs out it takes over whatever tab is showing. */}
      {/* The bus countdown (z-[45]) sits under a ringing timer and the PIN pad (z-50) and the camera view. */}
      <DepartureTakeover departures={summary.departures ?? []} today={summary.today} now={now} compact={shape.compact} covered={tab === "home" && morningShowing} />
      <TimerAlarm timers={timers} onRemove={removeTimer} onSnooze={adjustTimer} compact={shape.compact} alarm={timerAlarm} />
      {pinPadOpen && <ExitPinPad compact={shape.compact} onClose={closePinPad} />}
      <VoiceSheet compact={shape.compact} phase={voice.phase} onStop={voice.stop} onClose={voice.close} onRetry={() => void voice.listen()} />
      {frameUsable && <KioskFrame frame={frameUsable} asleep={frameAsleep} dim={isDark} onWake={() => { wakeFrame(); unlockKioskAudio(); }} onBroken={setBrokenFrame} />}
    </div>
    </ExitContext.Provider>
    </ChoreActionsContext.Provider>
    </DotLabels.Provider>
    </AvatarNamesContext.Provider>
  );
}

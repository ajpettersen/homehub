import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Backpack, Bell, Bus, Check, ChevronRight, Clock, Coffee, House, PartyPopper, Snowflake, Sun } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import { PersonAvatar } from "@/components/PersonAvatar";
import { StarBadge } from "./StarBadge";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { SportsNewsButton } from "./KioskSportsNews";
import { RoutineSteps, type KioskRoutine, type KioskRoutines } from "./KioskRoutines";
import { kidsForSchool, type HomeToday } from "./homeToday";
import { useBoxSize } from "./useTextFit";
import { routineIcon } from "./routineIcons";
import { WeatherPicture, weatherWord, type KioskWeather } from "./KioskWeather";
import type { KioskSchoolDay } from "./kioskSchool";
import type { KioskReminder } from "./KioskReminders";
import { KioskTicker, type TickerItem } from "./KioskTicker";
import { kidsOnMenu, recessText, rotationDayText, weatherAt, type KidRecessTimes, type RecessWeather } from "./schoolMorning";
import {
  allMorningRoutinesDone, columnDropLimit, columnRowsShown, kidColumnState, schoolDayLine, kidDeparture, morningCountdownText, morningKids,
  nextMorningDeparture, openReminders, routineDone, type KidColumnState, type MorningWindow, type SchoolMorningConfig,
} from "./schoolMorningView";

// The School morning view (schoolMorningView.ts decides when): it takes
// Home's place on school mornings. One screen, nothing scrolls. Since
// 2026-12-15 (the owner's ask) it is split into one column per kid:
//
//   [Wednesday, December 16 · Day 3 ········ 7:42 (Sports news) (Home)]
//   [verse of the day, one line (the ticker; mornings only)    ]
//   [countdown to the bus                  ] [weather now      ]
//   [Holden          ] [Brody           ] [Daphne          ]
//   [ every routine  ] [ every routine  ] [ All done!      ]
//   [ step           ] [ step           ] [                ]
//   [ reminders      ] [ ...            ] [                ]
//   [ recess · bkfst ] [ recess · bkfst ] [ recess · bkfst ]
//
// Since 2026-12-16 (owner): breakfast is the only school meal here, the date and
// clock are big, the school rotation day ("Day 3") sits beside the date, and every routine step shows: "+N more"
// only when even the smallest type and fewer info rows can't fit them.
//
// A column finishes on its own: "All done!" once its routine (and any
// reminder due before the bus) is done, "On the bus" once its kid's
// departure leaves. Sports news appears in the header only once every
// morning routine is done (a reward for finishing). Routine steps tick off
// right here (the same route as Kids → Routines); a routine with more steps
// than fit at the smallest type shows "+N more", which opens its
// one-step-at-a-time view. Home leaves the view for the rest of the day.

interface DepartureLike { id: string; name: string; time: string; people?: Array<{ name: string; color: string | null }> }

export interface SchoolMorningViewProps {
  morning: MorningWindow<DepartureLike>;
  config: SchoolMorningConfig;
  now: Date;
  today: string;
  weather: KioskWeather | null;
  /** Today's school rotation day (1–6), or null/missing. */
  rotationDay?: number | null;
  kids: Array<{ name: string; color: string | null }>;
  /** Kids a parent marked as staying home from school today: no column (homeToday.ts). Every kid still names menus. */
  home?: HomeToday;
  kidRecesses: KidRecessTimes[] | undefined;
  routines: KioskRoutines;
  /** Today's reminders (the summary's): each kid's own show in their column. */
  reminders: KioskReminder[];
  /** Reminders up in the banner above (due now, with their own Done): not listed again in a column. */
  inBanner?: ReadonlySet<string>;
  /** Done on one of them (the wall screen's reminder Done; returns a message if it didn't work). */
  onReminderDone: (id: string) => Promise<string | null>;
  /** The school calendar's days (late start, early release), from the summary. */
  schoolDays: KioskSchoolDay[] | undefined;
  /** The verse of the day, while it shows (empty otherwise). */
  verse: TickerItem[];
  glass: string;
  wide: boolean;
  compact: boolean;
  onHome: () => void;
  /** A ringing timer, the PIN pad or a camera is up: Sports news doesn't open by itself over them. */
  popupsBlocked: boolean;
  /** Wraps the clock (the wall screen's hold-the-clock exit). */
  wrapClock?: (clock: ReactNode) => ReactNode;
}

const SIZE = {
  normal: { head: 84, hero: 128, gap: 12, colHead: 52 },
  compact: { head: 64, hero: 108, gap: 10, colHead: 44 },
} as const;
/** The header's date and rotation pill, biggest first; the date steps down until it fits (never "…" but at the last). */
const DATE_TYPE = [
  { date: "text-5xl", pill: "text-4xl" },
  { date: "text-4xl", pill: "text-3xl" },
  { date: "text-3xl", pill: "text-2xl" },
  { date: "text-2xl", pill: "text-xl" },
] as const;
/** Narrower columns than this (three or four kids on a small portrait screen) go two to a row instead. */
const TWO_PER_ROW_BELOW = 200;
/** A screen narrower than this gives the countdown its width: the weather card keeps just its picture and temperature. */
const NARROW_BELOW = 720;

// Text shows in full (owner's ask, 2026-12-15: "none of the text really gets cut off"), and so does every routine
// step (2026-12-16). Every row wraps to two lines when it needs to. A line that would need a third takes the type
// down a step (TYPE). A column taller than the screen steps down, measuring after each step: smaller type, then
// the info rows give way (breakfast, recess, the school line, then the reminders, leaving "+N more reminders",
// then that line: `columnRowsShown` in schoolMorningView.ts), and only then do routine rows go behind "+N more",
// down to MIN_STEPS (owner, 2026-12-17: the whole routine comes first). Every column wears the smallest type any
// of them needed, so they match.
// At the smallest type, a column with room to spare lets its lines take more lines, one at a time up to
// five (portrait columns are narrow and tall). Cutting
// off with "…" is the last resort, for absurd lengths.
const TYPE = [
  { step: "text-xl leading-7", info: "text-lg leading-6", stepRow: 52, infoRow: 40 },
  { step: "text-lg leading-6", info: "text-base leading-6", stepRow: 48, infoRow: 36 },
  { step: "text-base leading-5", info: "text-sm leading-5", stepRow: 48, infoRow: 32 },
  // Long routines (9+ steps on the landscape tablet): rows under the usual 48 px tap height, still the column's
  // whole width, so every step shows before any goes behind "+N more" (2026-12-16).
  { step: "text-base leading-5", info: "text-sm leading-5", stepRow: 40, infoRow: 30 },
] as const;
/** The tier with the smallest type; tiers after it only shorten the rows. */
const SMALLEST_TYPE = 2;
/** At most two lines a row, then (smallest type, room to spare) up to five. Whole class names, for Tailwind. */
const LINE_CLAMP = ["line-clamp-2", "line-clamp-3", "line-clamp-4", "line-clamp-5"] as const;
/** Steps always shown while a routine is going, once every info row has given way (plus "+N more"). */
const MIN_STEPS = 2;

const tapRow = (row: InfoRow, gone: boolean) => !!row.reminderId && !row.done && !gone;

const clockText = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
};
/** A reminder's time with AM or PM: a kid's afternoon reminder ("3:00 PM Pack swim bag") shows on a morning screen too. */
const reminderTime = (time: string) => `${clockText(time)} ${Number(time.slice(0, 2)) < 12 ? "AM" : "PM"}`;
const firstName = (name: string) => name.trim().split(/\s+/)[0].toLowerCase();

interface InfoRow { key: string; icon: "reminder" | "school" | "recess" | "breakfast"; text: string; done?: boolean; reminderId?: string }

export function SchoolMorningView(props: SchoolMorningViewProps) {
  const { now, today, weather, glass, wide, compact, onHome } = props;
  const size = SIZE[compact ? "compact" : "normal"];
  const routineList = props.routines.routines;

  const columns = useMemo(() => {
    const recesses = props.kidRecesses ?? [];
    const kids = morningKids(props.home ? kidsForSchool(props.kids, props.home) : props.kids, routineList, recesses.filter(kid => kid.times.length).map(kid => kid.name));
    const breakfasts = props.config.breakfasts ?? [];
    // A menu labelled with this kid's name, else one labelled with nobody's (shared).
    const menuFor = <M extends { label: string }>(menus: M[], name: string) => {
      const named = menus.filter(menu => kidsOnMenu(menu.label, props.kids).some(kid => firstName(kid.name) === firstName(name)));
      return named[0] ?? menus.find(menu => kidsOnMenu(menu.label, props.kids).length === 0) ?? null;
    };
    const schoolLine = schoolDayLine(props.schoolDays, today);
    return kids.map(kid => {
      const departure = kidDeparture(kid.name, props.morning.departures);
      const reminders = props.reminders
        .filter(reminder => reminder.personName && firstName(reminder.personName) === firstName(kid.name))
        .sort((a, b) => a.time.localeCompare(b.time));
      // Done ones fall off (owner, 2026-12-17), leaving the room to the routine.
      // One that's due is in the banner above with its Done, so it isn't a row here too.
      const open = openReminders(reminders).filter(reminder => !props.inBanner?.has(reminder.id));
      const recess: RecessWeather[] = (recesses.find(entry => firstName(entry.name) === firstName(kid.name))?.times ?? []).flatMap(time => {
        const at = weatherAt(weather?.hourly, today, time);
        return at ? [{ time, tempF: at.tempF, feelsLikeF: Math.abs(at.feelsLikeF - at.tempF) >= 3 ? at.feelsLikeF : null }] : [];
      });
      const breakfast = menuFor(breakfasts, kid.name);
      const info: InfoRow[] = [
        ...(schoolLine ? [{ key: "school", icon: "school" as const, text: schoolLine }] : []),
        ...open.map(reminder => ({ key: `r${reminder.id}`, icon: "reminder" as const, text: `${reminderTime(reminder.time)} ${reminder.title}`, reminderId: reminder.id })),
        ...(recess.length ? [{ key: "recess", icon: "recess" as const, text: recessText(recess) }] : []),
        ...(breakfast ? [{ key: "breakfast", icon: "breakfast" as const, text: breakfast.items.join(", ") }] : []),
      ];
      // Everything on the column: the routine, and any reminder due before the bus.
      const dueBefore = reminders.filter(reminder => !departure || reminder.time < departure.time);
      const done = !!kid.routine && routineDone(kid.routine) && dueBefore.every(reminder => reminder.doneToday);
      return { ...kid, departure, info, done };
    });
  }, [props.kids, props.home, routineList, props.kidRecesses, props.config.breakfasts, props.reminders, props.inBanner, props.schoolDays, props.morning.departures, today, weather?.hourly]);
  // Show each kid's departure time only when the kids don't all leave together.
  const departureTimes = new Set(columns.map(column => column.departure?.time ?? ""));
  const showDepartures = departureTimes.size > 1;
  const allDone = allMorningRoutinesDone(routineList);

  // The columns' area, measured: narrow columns (small portrait screens) go two to a row.
  const area = useRef<HTMLDivElement>(null);
  const [areaSize, setAreaSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    const measure = () => setAreaSize(old => old.width === element.clientWidth && old.height === element.clientHeight ? old : { width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The countdown card's own width, so a lone kid's column lines up under it (below).
  const [countdownBox, countdownSize] = useBoxSize<HTMLDivElement>();
  const states = columns.map(column => kidColumnState({ departure: column.departure, done: column.done, now }));
  // The type every column wears: the smallest any column needed (see TYPE).
  const [tiers, setTiers] = useState<Record<string, number>>({});
  const reportTier = useCallback((name: string, tier: number) => setTiers(old => old[name] === tier ? old : { ...old, [name]: tier }), []);
  const sharedTier = Math.max(compact ? 1 : 0, ...columns.map(column => tiers[column.name] ?? 0));
  const widthFor = (perRow: number) => perRow ? (areaSize.width - size.gap * (perRow - 1)) / perRow : 0;
  const perRow = columns.length > 2 && widthFor(columns.length) < TWO_PER_ROW_BELOW ? 2 : columns.length;
  const rows = perRow ? Math.ceil(columns.length / perRow) : 1;
  const narrow = areaSize.width > 0 && areaSize.width < NARROW_BELOW;
  // One kid going (the others home today, homeToday.ts) on a landscape screen: their column sits under the
  // countdown, as wide as it, with the photo beside it, rather than one card across the whole screen whose
  // short steps leave most of every row empty glass.
  const lone = columns.length === 1 && wide && !narrow;
  const loneTracks = `${countdownSize.width ? `${countdownSize.width}px` : "minmax(0, 1.6fr)"} minmax(0, 1fr)`;

  // The date and clock are the header (owner, 2026-12-16: "make the time and date bigger"); a narrow screen
  // shortens the weekday and month ("Wed, Dec 16").
  const rotation = rotationDayText(props.rotationDay);
  const dateText = now.toLocaleDateString(undefined, narrow || !wide ? { weekday: "short", month: "short", day: "numeric" } : { weekday: "long", month: "long", day: "numeric" });
  // The date never cuts off: where it doesn't fit (portrait, the clock and buttons beside it) its type steps down.
  const dateRef = useRef<HTMLParagraphElement>(null);
  const dateKey = `${dateText}|${Math.round(areaSize.width)}|${rotation ?? ""}`;
  const [dateFit, setDateFit] = useState({ key: "", tier: 0 });
  const dateTier = Math.max(compact ? 2 : 0, dateFit.key === dateKey ? dateFit.tier : 0);
  useLayoutEffect(() => {
    const element = dateRef.current;
    if (!element) return;
    const tier = dateFit.key === dateKey ? dateFit.tier : 0;
    // The text's own width, not scrollWidth: that rounds, and a date a fraction of a pixel too wide already shows "…".
    const range = document.createRange();
    range.selectNodeContents(element);
    const tooWide = range.getBoundingClientRect().width > element.getBoundingClientRect().width + 0.5;
    if (tooWide && dateTier < DATE_TYPE.length - 1) setDateFit({ key: dateKey, tier: dateTier + 1 });
    else if (dateFit.key !== dateKey) setDateFit({ key: dateKey, tier });
  });
  const header = (
    <header className="flex shrink-0 items-center gap-3" style={{ height: size.head }}>
      <span className={`flex shrink-0 items-center justify-center rounded-2xl text-orange-700 dark:text-orange-300 ${compact ? "h-11 w-11" : "h-14 w-14"} ${glass}`} aria-label="School morning" role="img"><Backpack className={compact ? "h-6 w-6" : "h-8 w-8"} /></span>
      <div className="flex min-w-0 flex-1 items-center gap-3 px-1 text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]">
        <p ref={dateRef} className={`min-w-0 truncate font-semibold leading-tight ${DATE_TYPE[dateTier].date}`}>{dateText}</p>
        {rotation && (
          <span className={`shrink-0 rounded-2xl px-3 py-1 font-semibold leading-tight text-foreground [text-shadow:none] ${DATE_TYPE[dateTier].pill} ${glass}`} aria-label={`School rotation ${rotation}`}>{rotation}</span>
        )}
      </div>
      {(props.wrapClock ?? (clock => clock))(
        <span className={`kiosk-clock block shrink-0 leading-none text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)] ${compact ? "text-5xl" : "text-7xl"}`}>
          {now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, "")}
        </span>,
      )}
      {/* Always there while Settings' Sports switch is on; opens on a tap (owner, 2026-12-15: no longer a reward, no pop-up). */}
      <SportsNewsButton glass={glass} label={wide ? "Sports news" : "News"} />
      <button type="button" onClick={onHome} style={{ minHeight: KIOSK_TAP }} aria-label="Home: leave School morning for today"
        className={`flex shrink-0 items-center gap-2 rounded-2xl px-5 active:scale-[0.98] ${glass} ${KIOSK_TEXT.button}`}>
        <House className="h-5 w-5" /> Home
      </button>
    </header>
  );

  const weatherCard = (
    <section className={`flex min-w-0 items-center gap-4 overflow-hidden rounded-[1.75rem] px-5 ${narrow && weather ? "shrink-0" : "flex-1"} ${glass}`} style={{ minHeight: size.hero }} aria-label="Weather">
      {weather ? (
        <>
          <WeatherPicture code={weather.code} isDay={weather.isDay} className={compact ? "h-12 w-12" : "h-16 w-16"} />
          <span className={`shrink-0 font-semibold tabular-nums ${compact ? "text-4xl" : "text-5xl"}`}>{Math.round(weather.temperatureF)}°</span>
          {!narrow && <span className="min-w-0 flex-1">
            <FitText className={compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row} min={0.8}>{weatherWord(weather.code, weather.isDay)}</FitText>
            {Math.abs(weather.feelsLikeF - weather.temperatureF) >= 3 && <span className={`block whitespace-nowrap text-muted-foreground ${KIOSK_TEXT.meta}`}>Feels like {Math.round(weather.feelsLikeF)}°</span>}
          </span>}
        </>
      ) : (
        <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>No weather right now.</p>
      )}
    </section>
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden pt-3" style={{ gap: size.gap }} aria-label="School morning view">
      {header}
      {props.verse.length > 0 && <KioskTicker items={props.verse} size={compact ? "compact" : "normal"} />}
      <div className="flex shrink-0" style={{ gap: size.gap }}>
        <div ref={countdownBox} className="min-w-0 flex-[1.6]"><MorningCountdown morning={props.morning} glass={glass} compact={compact} narrow={narrow} height={size.hero} /></div>
        {weatherCard}
      </div>
      <div ref={area} className="min-h-0 flex-1">
        {columns.length === 0 ? (
          <section className={`flex h-full items-center justify-center rounded-[1.75rem] px-6 ${glass}`}>
            <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>No kids yet. A parent can add them in the HomeHub app.</p>
          </section>
        ) : (
          // Each column is as tall as its own content, at most its row: a short one lets the photo show below.
          <div className="grid h-full items-start" style={{ gap: size.gap, gridTemplateColumns: lone ? loneTracks : `repeat(${perRow}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
            {columns.map((column, i) => (
              <KidColumn key={column.name} name={column.name} color={column.color} routine={column.routine} info={column.info}
                state={states[i]} sharedTier={sharedTier} onTier={reportTier} room={(areaSize.height - size.gap * (rows - 1)) / rows}
                departure={showDepartures ? column.departure : null}
                routines={props.routines} onReminderDone={props.onReminderDone} glass={glass} compact={compact} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── The countdown: its own one-second clock, so the rest of the view redraws only every 15 s ──

function MorningCountdown({ morning, glass, compact, narrow, height }: { morning: MorningWindow<DepartureLike>; glass: string; compact: boolean; narrow: boolean; height: number }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const { departure, msLeft, later } = nextMorningDeparture(morning, now);
  const soon = msLeft > 0 && msLeft <= 5 * 60_000;
  const gone = msLeft <= 0;
  const people = departure.people ?? [];
  return (
    // At least the hero row's height, and taller when the names wrap to a second line (four kids, a long name, a
    // narrow portrait screen): a fixed height cut the departure's name off at the top and a name at the bottom.
    <section className={`flex h-full items-center overflow-hidden rounded-[1.75rem] py-1.5 ${narrow ? "gap-3 px-4" : "gap-5 px-6"} ${glass} ${soon ? "ring-4 ring-amber-400/70" : ""}`} style={{ minHeight: height }}
      aria-label={`${departure.name} at ${clockText(departure.time)}`} role="timer">
      {!narrow && <span className={`flex shrink-0 items-center justify-center rounded-3xl ${soon || gone ? "bg-amber-500/20 text-amber-700 dark:text-amber-300" : "bg-primary/12 text-primary"} ${compact ? "h-14 w-14" : "h-20 w-20"}`}>
        <Bus className={compact ? "h-8 w-8" : "h-11 w-11"} />
      </span>}
      <div className="min-w-0 flex-1">
        <p className={`flex min-w-0 items-center gap-2 ${KIOSK_TEXT.body}`}>
          <FitText className="font-medium" min={0.75}>{departure.name}</FitText>
          <span className="shrink-0 text-muted-foreground">· {gone ? "left at" : "leaves"} {clockText(departure.time)}</span>
        </p>
        <p className={`kiosk-clock whitespace-nowrap leading-none ${soon || gone ? "text-amber-700 dark:text-amber-300" : ""} ${compact ? "text-5xl" : "text-7xl"}`}>
          {msLeft < -60_000 ? "Gone" : morningCountdownText(msLeft)}
        </p>
        <p className={`mt-1 flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground ${KIOSK_TEXT.meta}`}>
          {people.slice(0, 4).map(person => (
            // A long name gets smaller (then wraps) rather than ending in "…".
            <span key={person.name} className="flex min-w-0 items-center gap-1.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: personStyle(person.color).backgroundColor }} aria-hidden /><FitText min={0.8}>{person.name}</FitText>
            </span>
          ))}
          {later && <span className="min-w-0 break-words">{people.length ? "· " : ""}Then {later.name} {clockText(later.time)}</span>}
        </p>
      </div>
    </section>
  );
}

// ── One kid's column: routine steps, then fixed rows for reminders, recess and food ──

const INFO_ICON = { reminder: Bell, school: Clock, recess: Sun, breakfast: Coffee } as const;
const INFO_TONE = {
  reminder: "text-primary", school: "text-sky-700 dark:text-sky-300", recess: "text-amber-700 dark:text-amber-300",
  breakfast: "text-orange-700 dark:text-orange-300",
} as const;

function KidColumn({ name, color, routine, info, state, sharedTier, onTier, room, departure, routines, onReminderDone, glass, compact }: {
  name: string; color: string | null; routine: KioskRoutine | null; info: InfoRow[]; state: KidColumnState;
  /** The type all columns wear (the smallest any needed); this column's own need is reported through onTier. */
  sharedTier: number; onTier: (name: string, tier: number) => void;
  /** The height of the column's row: how tall it may grow. */
  room: number;
  /** Shown in the column's head when the kids leave at different times. */
  departure: DepartureLike | null;
  routines: KioskRoutines; onReminderDone: (id: string) => Promise<string | null>; glass: string; compact: boolean;
}) {
  const size = SIZE[compact ? "compact" : "normal"];
  const head = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  const [open, setOpen] = useState(false);
  const opened = open && routine ? routines.routines.find(entry => entry.id === routine.id) ?? null : null;

  const steps = routine?.steps ?? [];
  const doneCount = routine?.finished ? steps.length : steps.filter(step => step.done).length;
  const gone = state === "gone";
  const listing = state === "going" && !!routine && !routineDone(routine);

  // The step-down (see TYPE): measured after every render, started again whenever what's shown or the size changes.
  const body = useRef<HTMLDivElement>(null);
  // Only the width is watched: the column's height follows its content, so watching it would restart the fit forever.
  const [boxWidth, setBoxWidth] = useState(0);
  useLayoutEffect(() => {
    const element = body.current?.parentElement;
    if (!element) return;
    const measure = () => setBoxWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const startTier = compact ? 1 : 0;
  const key = JSON.stringify([boxWidth, Math.round(room), state, listing && steps.map(step => [step.text, step.done]), info.map(row => [row.text, row.done])]);
  const [squeeze, setSqueeze] = useState({ key: "", tier: startTier, steps: Infinity, drop: 0, lines: 2 });
  const fit = squeeze.key === key ? squeeze : { key, tier: startTier, steps: Infinity, drop: 0, lines: 2 };
  const tier = Math.max(fit.tier, sharedTier);
  const type = TYPE[tier];
  const clamp = LINE_CLAMP[fit.lines - 2];
  useEffect(() => { onTier(name, fit.tier); }, [name, fit.tier, onTier]);

  // What's left first when not every step fits: from the step before the next one (so a slip can be undone).
  const showing = Math.min(steps.length, fit.steps);
  const next = steps.findIndex(step => !step.done);
  const from = showing < steps.length ? Math.max(0, Math.min(next - 1, steps.length - showing)) : 0;
  const shown = steps.slice(from, from + showing);
  const more = steps.length - shown.length;
  // Info rows give way before any step hides (schoolMorningView.ts).
  const { rows: infoShown, moreReminders } = columnRowsShown(info, fit.drop);
  const dropLimit = columnDropLimit(info);
  const icons = boxWidth >= 220;

  useLayoutEffect(() => {
    const element = body.current?.parentElement;
    if (!element || !boxWidth || !room) return;
    const smaller = tier < TYPE.length - 1;
    // A line that wanted a third line: smaller type, if there's a smaller one. The last tier only shortens the rows
    // (same type), so it can't help a long line and is left to a column that's too tall.
    const clamped = [...element.querySelectorAll<HTMLElement>("[data-fit-line]")].some(line => line.scrollHeight > line.clientHeight + 1);
    if (clamped && tier < SMALLEST_TYPE) { setSqueeze({ ...fit, tier: tier + 1 }); return; }
    const overflowing = element.scrollHeight > element.clientHeight + 1;
    // Smallest type and still cut off, with room below the column in its row for one more line on every cut-off
    // row: one more line. Never at the cost of another row.
    const cut = [...element.querySelectorAll<HTMLElement>("[data-fit-line]")].filter(line => line.scrollHeight > line.clientHeight + 1).length;
    const spare = room - (element.parentElement?.offsetHeight ?? room);
    if (clamped && !overflowing && fit.lines < LINE_CLAMP.length + 1 && spare >= cut * 24) { setSqueeze({ ...fit, lines: fit.lines + 1 }); return; }
    if (!overflowing) {
      if (squeeze.key !== key) setSqueeze(fit);
      return;
    }
    if (smaller) setSqueeze({ ...fit, tier: tier + 1 });
    else if (fit.drop < dropLimit) setSqueeze({ ...fit, drop: fit.drop + 1 });
    else if (listing && showing > MIN_STEPS) setSqueeze({ ...fit, steps: showing - 1 });
  });

  const status = (icon: ReactNode, words: string, tone: string) => (
    <p className={`flex items-center gap-2 font-semibold ${tone} ${type.step}`} style={{ minHeight: type.stepRow }}>{icon} {words}</p>
  );

  return (
    <section className={`flex max-h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-[1.75rem] ${compact ? "px-4 py-2" : "px-5 py-3"} ${glass} ${gone ? "opacity-70" : ""}`} aria-label={`${name}'s morning`}>
      <div className="flex min-w-0 shrink-0 items-center gap-3" style={{ height: size.colHead }}>
        <PersonAvatar name={name} color={color} label={name.charAt(0).toUpperCase()} className="h-9 w-9 shrink-0 text-base font-semibold" decorative />
        <span className="min-w-0 flex-1">
          <FitText className={`font-semibold ${head}`} min={0.75}>{name}</FitText>
          {routine && (
            <span className="block h-2 w-full overflow-hidden rounded-full bg-muted">
              <span className={`block h-full rounded-full ${state === "done" ? "bg-emerald-500" : "bg-primary"}`} style={{ width: `${steps.length ? Math.round((doneCount / steps.length) * 100) : 0}%` }} />
            </span>
          )}
        </span>
        {departure && <span className={`flex shrink-0 items-center gap-1 text-muted-foreground ${KIOSK_TEXT.meta}`}><Bus className="h-4 w-4" aria-hidden />{clockText(departure.time)}</span>}
        {/* A narrow column (four kids in portrait) leaves the count to the bar, so the name isn't cut to a letter. */}
        {routine && !departure && icons && <span className={`shrink-0 text-muted-foreground ${KIOSK_TEXT.meta}`}>{doneCount}/{steps.length}</span>}
        {routine && state === "going" && <StarBadge stars={routine.points} size="sm" />}
      </div>
      {/* The body takes its natural height; when the column is capped by its row, the overflow is what the step-down measures. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div ref={body} className="shrink-0">
          {gone ? status(<Bus className="h-6 w-6 shrink-0" aria-hidden />, "On the bus", "text-muted-foreground")
            : state === "done" ? status(<PartyPopper className="h-6 w-6 shrink-0" aria-hidden />, "All done!", "text-emerald-700 dark:text-emerald-400")
            // The routine's done, a reminder below isn't: say so rather than list ticked steps.
            : routine && routineDone(routine) ? status(<Check className="h-6 w-6 shrink-0" aria-hidden />, "Routine done", "text-emerald-700 dark:text-emerald-400")
            : !routine ? <p className={`flex items-center text-muted-foreground ${type.step}`} style={{ minHeight: type.stepRow }}>No morning routine</p>
            : (
              <ul>
                {shown.map(step => {
                  const Icon = routineIcon(step.icon);
                  return (
                    <li key={step.id} className="flex" style={{ minHeight: type.stepRow }}>
                      <button type="button" onClick={() => void routines.mark(routine.id, step.id, !step.done)} aria-pressed={step.done}
                        aria-label={`${name}: ${step.text}${step.done ? ", done" : ""}`}
                        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-1 text-left active:bg-muted/60">
                        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 ${step.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-muted-foreground/50"}`}>
                          {step.done && <Check className="h-5 w-5" />}
                        </span>
                        {icons && <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />}
                        <span data-fit-line className={`${clamp} min-w-0 flex-1 break-words ${type.step} ${step.done ? "text-muted-foreground line-through" : ""}`}>{step.text}</span>
                        {/* A snowy-or-cold-days step: on today because of the weather (Kids → Routines). */}
                        {step.onlyWhen === "snow_or_cold" && <Snowflake className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-300" aria-label="Today, for the weather" />}
                      </button>
                    </li>
                  );
                })}
                {more > 0 && (
                  <li className="flex" style={{ minHeight: KIOSK_TAP }}>
                    <button type="button" onClick={() => setOpen(true)} className={`flex items-center gap-1 rounded-xl px-1 text-primary active:bg-primary/10 ${KIOSK_TEXT.button}`}>
                      +{more} more <ChevronRight className="h-5 w-5" />
                    </button>
                  </li>
                )}
              </ul>
            )}
          {(infoShown.length > 0 || moreReminders > 0) && (
            <ul className="mt-1 border-t border-border/60 pt-1">
              {infoShown.map(row => {
                const Icon = INFO_ICON[row.icon];
                const words = <span data-fit-line className={`${clamp} min-w-0 flex-1 break-words text-left ${type.info} ${row.done ? "text-muted-foreground line-through" : ""}`}>{row.text}</span>;
                const tap = tapRow(row, gone);
                return (
                  // A reminder to tick is a full-size tap; the rest grow to two lines when their words need it.
                  <li key={row.key} className="flex min-w-0 items-center gap-2.5 py-0.5" style={{ minHeight: tap ? KIOSK_TAP : type.infoRow }}>
                    {tap ? (
                      // A reminder ticks off here like on Home's banner (Done for today; it can't be undone at the screen).
                      <button type="button" onClick={() => void onReminderDone(row.reminderId!)} aria-label={`Done: ${row.text}`}
                        className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch rounded-lg active:bg-muted/60">
                        <span className="flex h-[1.1rem] w-[1.1rem] shrink-0 items-center justify-center rounded-full border-2 border-primary" aria-hidden />
                        {words}
                      </button>
                    ) : (
                      <>
                        {row.done ? <Check className="h-[1.1rem] w-[1.1rem] shrink-0 text-emerald-600" aria-hidden /> : <Icon className={`h-[1.1rem] w-[1.1rem] shrink-0 ${INFO_TONE[row.icon]}`} aria-hidden />}
                        {words}
                      </>
                    )}
                  </li>
                );
              })}
              {/* Reminders that didn't fit: still on Home's banner when due, and on Calendar. */}
              {moreReminders > 0 && (
                <li className={`flex min-w-0 items-center gap-2.5 py-0.5 text-muted-foreground ${type.info}`} style={{ minHeight: type.infoRow }}>
                  <Bell className={`h-[1.1rem] w-[1.1rem] shrink-0 ${INFO_TONE.reminder}`} aria-hidden />
                  <span>+{moreReminders} more {moreReminders === 1 ? "reminder" : "reminders"}</span>
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
      {opened && <RoutineSteps routine={opened} mark={routines.mark} compact={compact} onClose={() => setOpen(false)} />}
    </section>
  );
}

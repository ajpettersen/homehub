import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Backpack, Bus, Check, ChevronRight, Coffee, House, PartyPopper, Sandwich, Shirt } from "lucide-react";
import { personStyle } from "@/lib/personColors";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import { SportsNewsButton } from "./KioskSportsNews";
import { RoutineSteps, type KioskRoutine, type KioskRoutines } from "./KioskRoutines";
import { routineIcon } from "./routineIcons";
import { WeatherPicture, weatherWord, type KioskWeather } from "./KioskWeather";
import type { KioskLunch } from "./KioskLunch";
import { recessText, schoolMorning, type KidRecessTimes } from "./schoolMorning";
import { morningCountdownText, morningRoutines, nextMorningDeparture, type MorningWindow, type SchoolMorningConfig } from "./schoolMorningView";

// The School morning view (schoolMorningView.ts decides when): it takes
// Home's place on school mornings. One screen, nothing scrolls:
//
//   landscape  [School morning · date ···· clock (Sports news) (Home)]
//              [countdown          ] [weather now + recess  ]
//              [routines, a column ] [breakfast and lunch   ]
//              [ per kid           ]
//   portrait   header, countdown, weather, menu, routines below (full width, so recess lines don't truncate).
//
// Routine steps tick off right here (the same route as Kids → Routines);
// a routine with more steps than fit shows "+N more", which opens its
// one-step-at-a-time view. Home leaves the view for the rest of the day.

interface DepartureLike { id: string; name: string; time: string; people?: Array<{ name: string; color: string | null }> }

export interface SchoolMorningViewProps {
  morning: MorningWindow<DepartureLike>;
  config: SchoolMorningConfig;
  now: Date;
  today: string;
  weather: KioskWeather | null;
  lunches: KioskLunch[];
  kids: Array<{ name: string; color: string | null }>;
  kidRecesses: KidRecessTimes[] | undefined;
  routines: KioskRoutines;
  glass: string;
  wide: boolean;
  compact: boolean;
  onHome: () => void;
  /** Wraps the clock (the wall screen's hold-the-clock exit). */
  wrapClock?: (clock: ReactNode) => ReactNode;
}

const SIZE = {
  normal: { head: 56, card: 40, row: 52, hero: 176, gap: 12 },
  compact: { head: 48, card: 36, row: 44, hero: 132, gap: 10 },
} as const;
/** Rows the weather and menu cards ever show (kids' recess lines, menus). */
const MAX_RECESS_ROWS = 4;
const MAX_MENU_ROWS = 4;

const or = (names: string[]) => names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
const clockText = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
};

export function SchoolMorningView(props: SchoolMorningViewProps) {
  const { now, today, weather, glass, wide, compact, onHome } = props;
  const size = SIZE[compact ? "compact" : "normal"];
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;

  // Recess weather per kid, worked out as on Home's School today card (every kid: the view has its own window).
  const recessRows = useMemo(() => {
    const found = schoolMorning({
      schoolDay: true, today, now, kids: props.kids, kidRecesses: props.kidRecesses, lunches: [],
      departures: props.morning.departures, hourly: weather?.hourly, wear: null, always: true,
    });
    return (found?.rows ?? []).flatMap(row => row.kind === "kid" && row.recess.length ? [row] : []).slice(0, MAX_RECESS_ROWS);
  }, [today, now, props.kids, props.kidRecesses, props.morning.departures, weather?.hourly]);
  const wear = weather?.wear && weather.wear.day === "today" ? weather.wear.line.split(" — ")[0] : null;

  // Breakfast, then lunch: one row per menu ("Breakfast" / "Lunch" when there's one of each, else whose it is).
  const menuRows = useMemo(() => {
    const breakfasts = props.config.breakfasts ?? [];
    const lunches = props.lunches.filter(lunch => lunch.today?.date === today && lunch.today.entrees.length);
    return [
      ...breakfasts.map((menu, index) => ({ key: `b${index}`, kind: "breakfast" as const, label: breakfasts.length > 1 ? menu.label : "Breakfast", text: menu.items.join(", ") })),
      ...lunches.map((menu, index) => ({ key: `l${index}`, kind: "lunch" as const, label: lunches.length > 1 ? menu.label : "Lunch", text: or(menu.today!.entrees) })),
    ].slice(0, MAX_MENU_ROWS);
  }, [props.config.breakfasts, props.lunches, today]);

  const header = (
    <header className="flex shrink-0 items-center gap-3" style={{ height: size.head }}>
      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-orange-700 dark:text-orange-300 ${glass}`}><Backpack className="h-6 w-6" /></span>
      <div className="min-w-0 flex-1 px-1 text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]">
        <p className={`truncate font-semibold ${compact ? "text-xl" : "text-2xl"}`}>School morning</p>
        <p className={`truncate ${KIOSK_TEXT.meta} opacity-90`}>{now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</p>
      </div>
      {(props.wrapClock ?? (clock => clock))(
        <span className={`block shrink-0 tabular-nums font-semibold text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)] ${compact ? "text-3xl" : "text-4xl"}`}>
          {now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, "")}
        </span>,
      )}
      <SportsNewsButton glass={glass} label={wide ? "Sports news" : "News"} />
      <button type="button" onClick={onHome} style={{ minHeight: KIOSK_TAP }} aria-label="Home: leave School morning for today"
        className={`flex shrink-0 items-center gap-2 rounded-2xl px-5 active:scale-[0.98] ${glass} ${KIOSK_TEXT.button}`}>
        <House className="h-5 w-5" /> Home
      </button>
    </header>
  );

  const countdown = <MorningCountdown morning={props.morning} glass={glass} compact={compact} height={size.hero} />;

  const weatherCard = (
    <section className={`flex shrink-0 flex-col overflow-hidden rounded-[1.75rem] px-5 py-3 ${glass}`} aria-label="Weather"
      style={{ height: size.card + 72 + (wear ? size.row : 0) + recessRows.length * size.row + 24 }}>
      <CardTitle height={size.card} label="Weather" />
      {weather ? (
        <div className="flex shrink-0 items-center gap-4" style={{ height: 72 }}>
          <WeatherPicture code={weather.code} isDay={weather.isDay} className="h-16 w-16" />
          <span className="text-5xl font-semibold tabular-nums">{Math.round(weather.temperatureF)}°</span>
          <span className="min-w-0 flex-1">
            <span className={`block truncate ${text}`}>{weatherWord(weather.code, weather.isDay)}</span>
            {Math.abs(weather.feelsLikeF - weather.temperatureF) >= 3 && <span className={`block truncate text-muted-foreground ${KIOSK_TEXT.meta}`}>Feels like {Math.round(weather.feelsLikeF)}°</span>}
          </span>
        </div>
      ) : (
        <p className={`flex shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.body}`} style={{ height: 72 }}>No weather right now.</p>
      )}
      {wear && (
        <p className={`flex min-w-0 shrink-0 items-center gap-2 font-medium text-sky-700 dark:text-sky-300 ${text}`} style={{ height: size.row }}>
          <Shirt className="h-5 w-5 shrink-0" aria-hidden /> <span className="min-w-0 truncate">{wear}</span>
        </p>
      )}
      {recessRows.map(row => (
        <p key={row.key} className="flex min-w-0 shrink-0 items-center gap-3" style={{ height: size.row }}>
          <span className="flex w-28 shrink-0 items-center gap-2">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: personStyle(row.color).backgroundColor }} aria-hidden />
            <span className="min-w-0 truncate text-base font-medium">{row.name}</span>
          </span>
          <span className={`min-w-0 flex-1 truncate tabular-nums ${text}`}>{recessText(row.recess)}</span>
        </p>
      ))}
    </section>
  );

  const menuCard = menuRows.length > 0 && (
    <section className={`flex shrink-0 flex-col overflow-hidden rounded-[1.75rem] px-5 py-3 ${glass}`} aria-label="School menu"
      style={{ height: size.card + menuRows.length * size.row + 24 }}>
      <CardTitle height={size.card} label="At school today" />
      {menuRows.map(row => (
        <p key={row.key} className="flex min-w-0 shrink-0 items-center gap-3" style={{ height: size.row }}>
          <span className="flex w-32 shrink-0 items-center gap-2 text-base font-medium text-orange-700 dark:text-orange-300">
            {row.kind === "breakfast" ? <Coffee className="h-4 w-4 shrink-0" aria-hidden /> : <Sandwich className="h-4 w-4 shrink-0" aria-hidden />}
            <span className="min-w-0 truncate">{row.label}</span>
          </span>
          <span className={`min-w-0 flex-1 truncate ${text}`}>{row.text}</span>
        </p>
      ))}
    </section>
  );

  const routinesCard = <MorningRoutinesCard routines={props.routines} glass={glass} compact={compact} />;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden pt-3" style={{ gap: size.gap }} aria-label="School morning view">
      {header}
      {wide ? (
        <div className="flex min-h-0 flex-1" style={{ gap: size.gap }}>
          <div className="flex min-h-0 min-w-0 flex-[1.25] flex-col" style={{ gap: size.gap }}>
            {countdown}
            {routinesCard}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col" style={{ gap: size.gap }}>
            {weatherCard}
            {menuCard}
          </div>
        </div>
      ) : (
        <>
          {countdown}
          {weatherCard}
          {menuCard}
          {routinesCard}
        </>
      )}
    </div>
  );
}

function CardTitle({ height, label }: { height: number; label: string }) {
  return <h2 className={`flex shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.label}`} style={{ height }}>{label}</h2>;
}

// ── The countdown: its own one-second clock, so the rest of the view redraws only every 15 s ──

function MorningCountdown({ morning, glass, compact, height }: { morning: MorningWindow<DepartureLike>; glass: string; compact: boolean; height: number }) {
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
    <section className={`flex shrink-0 items-center gap-5 overflow-hidden rounded-[1.75rem] px-6 ${glass} ${soon ? "ring-4 ring-amber-400/70" : ""}`} style={{ height }}
      aria-label={`${departure.name} at ${clockText(departure.time)}`} role="timer">
      <span className={`flex shrink-0 items-center justify-center rounded-3xl ${soon || gone ? "bg-amber-500/20 text-amber-700 dark:text-amber-300" : "bg-primary/12 text-primary"} ${compact ? "h-16 w-16" : "h-20 w-20"}`}>
        <Bus className={compact ? "h-9 w-9" : "h-11 w-11"} />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`flex min-w-0 items-center gap-2 ${KIOSK_TEXT.body}`}>
          <span className="min-w-0 truncate font-medium">{departure.name}</span>
          <span className="shrink-0 text-muted-foreground">· {gone ? "left at" : "leaves"} {clockText(departure.time)}</span>
        </p>
        <p className={`truncate font-bold leading-none tabular-nums ${soon || gone ? "text-amber-700 dark:text-amber-300" : ""} ${compact ? "text-6xl" : "text-8xl"}`}>
          {msLeft < -60_000 ? "Gone" : morningCountdownText(msLeft)}
        </p>
        <p className={`mt-1 flex min-w-0 items-center gap-2 truncate text-muted-foreground ${KIOSK_TEXT.meta}`}>
          {people.slice(0, 4).map(person => (
            <span key={person.name} className="flex shrink-0 items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: personStyle(person.color).backgroundColor }} aria-hidden />{person.name}
            </span>
          ))}
          {later && <span className="min-w-0 truncate">{people.length ? "· " : ""}Then {later.name} {clockText(later.time)}</span>}
        </p>
      </div>
    </section>
  );
}

// ── Each kid's morning routine, steps ticked off right here ──

const ROUTINE_HEAD = { normal: 52, compact: 44 };
const STEP_ROW = { normal: 52, compact: 44 };

function MorningRoutinesCard({ routines, glass, compact }: { routines: KioskRoutines; glass: string; compact: boolean }) {
  const list = morningRoutines(routines.routines);
  const box = useRef<HTMLDivElement>(null);
  const [box_, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = openId ? routines.routines.find(routine => routine.id === openId) ?? null : null;
  const size = compact ? "compact" : "normal";
  // Up to three kids side by side (at least 150 px each), else two rows: whichever shows each kid more steps.
  const layoutFor = (cols: number) => {
    const rows = Math.max(1, Math.ceil(Math.min(list.length, 6) / cols));
    const cellHeight = (box_.height - 12 * (rows - 1)) / rows;
    return { cols, rows, colWidth: (box_.width - 12 * (cols - 1)) / cols, fit: Math.max(1, Math.floor((cellHeight - ROUTINE_HEAD[size]) / STEP_ROW[size])) };
  };
  const options = [1, 2, 3].filter(cols => cols <= Math.max(1, list.length)).map(layoutFor);
  const { cols, rows, colWidth, fit: stepsFit } = options.filter(option => option.colWidth >= 150 || option.cols === 1)
    .reduce((best, option) => option.fit > best.fit || (option.fit === best.fit && option.cols > best.cols) ? option : best, options[0]);
  const shown = list.slice(0, cols * rows);

  return (
    <section className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.75rem] px-5 py-3 ${glass}`} aria-label="Morning routines">
      <h2 className={`flex shrink-0 items-center text-muted-foreground ${KIOSK_TEXT.label}`} style={{ height: compact ? 32 : 36 }}>Morning routines</h2>
      <div ref={box} className="min-h-0 flex-1 overflow-hidden">
        {list.length === 0 ? (
          <p className={`text-muted-foreground ${KIOSK_TEXT.body}`}>No morning routines. A parent can set them up in the HomeHub app.</p>
        ) : box_.height > 0 && (
          <div className="grid h-full gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
            {shown.map(routine => (
              <RoutineColumn key={routine.id} routine={routine} fit={stepsFit} compact={compact} icons={colWidth >= 200}
                onStep={(stepId, done) => void routines.mark(routine.id, stepId, done)} onMore={() => setOpenId(routine.id)} />
            ))}
          </div>
        )}
      </div>
      {opened && <RoutineSteps routine={opened} mark={routines.mark} compact={compact} onClose={() => setOpenId(null)} />}
    </section>
  );
}

function RoutineColumn({ routine, fit, compact, icons, onStep, onMore }: {
  routine: KioskRoutine; fit: number; compact: boolean; icons: boolean; onStep: (stepId: string, done: boolean) => void; onMore: () => void;
}) {
  const size = compact ? "compact" : "normal";
  const done = routine.finished ? routine.steps.length : routine.steps.filter(step => step.done).length;
  const finished = routine.finished || (routine.steps.length > 0 && done === routine.steps.length);
  // What's left first when it doesn't all fit: from the step before the next one (so a slip can be undone).
  const next = routine.steps.findIndex(step => !step.done);
  const tooMany = routine.steps.length > fit;
  const from = tooMany ? Math.max(0, Math.min(next - 1, routine.steps.length - (fit - 1))) : 0;
  const steps = tooMany ? routine.steps.slice(from, from + fit - 1) : routine.steps;
  const more = routine.steps.length - from - steps.length;
  const text = compact ? KIOSK_TEXT.rowCompact : KIOSK_TEXT.row;
  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex min-w-0 shrink-0 items-center gap-3" style={{ height: ROUTINE_HEAD[size] }}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-base font-semibold" style={personStyle(routine.kidColor)} aria-hidden>
          {routine.kidName.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate font-semibold ${text}`}>{routine.kidName}</span>
          <span className="block h-2 w-full overflow-hidden rounded-full bg-muted">
            <span className={`block h-full rounded-full ${finished ? "bg-emerald-500" : "bg-primary"}`} style={{ width: `${routine.steps.length ? Math.round((done / routine.steps.length) * 100) : 0}%` }} />
          </span>
        </span>
        <span className={`shrink-0 ${KIOSK_TEXT.meta} text-muted-foreground`}>{done}/{routine.steps.length}</span>
      </div>
      {finished ? (
        <p className={`flex shrink-0 items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-400 ${text}`} style={{ height: STEP_ROW[size] }}>
          <PartyPopper className="h-6 w-6 shrink-0" aria-hidden /> All done!
        </p>
      ) : (
        <ul className="min-h-0">
          {steps.map(step => {
            const Icon = routineIcon(step.icon);
            return (
              <li key={step.id} style={{ height: STEP_ROW[size] }} className="flex">
                <button type="button" onClick={() => onStep(step.id, !step.done)} aria-pressed={step.done}
                  aria-label={`${routine.kidName}: ${step.text}${step.done ? ", done" : ""}`}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left active:bg-muted/60">
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 ${step.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-muted-foreground/50"}`}>
                    {step.done && <Check className="h-5 w-5" />}
                  </span>
                  {icons && <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />}
                  <span className={`min-w-0 flex-1 truncate ${text} ${step.done ? "text-muted-foreground line-through" : ""}`}>{step.text}</span>
                </button>
              </li>
            );
          })}
          {more > 0 && (
            <li style={{ height: STEP_ROW[size] }} className="flex">
              <button type="button" onClick={onMore} className={`flex items-center gap-1 rounded-xl px-1 text-primary active:bg-primary/10 ${KIOSK_TEXT.button}`}>
                +{more} more <ChevronRight className="h-5 w-5" />
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

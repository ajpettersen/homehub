// Home's top bar, across the whole screen (AJ, 2026-12-15): a greeting to the family, the time (big), the date
// and the nearest countdown, then the weather now and the rest of today's forecast. Sized in container units
// against the height Home gives it, so it never grows past its slot; nothing in it scrolls or wraps into view.
// When the bar is too narrow for all of it (a narrow screen with rain coming, a wide font), the clock's column
// keeps the room its words need and the weather gives way instead: the Radar button first (the rain pop-up has
// its own), then the weather's words, then the weather now (homeHeaderFit.ts).

import { FitText } from "./KioskFitText";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { CalendarClock } from "lucide-react";
import { KioskRadarButton } from "@/components/kiosk/KioskRadar";
import { KioskModeBar } from "@/components/kiosk/KioskModeBar";
import { WeatherPicture, weatherWord } from "@/components/kiosk/KioskWeather";
import type { DayPart } from "@/components/kiosk/forecastPlan";
import { homeGreeting } from "@/lib/kioskGreeting";
import type { KioskSummary } from "./kioskTypes";
import { ExitContext, HoldToExit } from "./KioskHoldToExit";
import { clockColumnNeed, clockColumnSqueezed, nextGive, type HeaderGive } from "./homeHeaderFit";
import { textWidth, useBoxSize, useFontsReady } from "./useTextFit";

/** FitText's smallest size for the greeting and the date (its default), and for the countdown's name. */
const FIT_MIN = 0.75;
const COUNTDOWN_FIT_MIN = 0.8;

/** The widest word of `text` at `px`, in the wall screen's font: a FitText's line is never narrower than that. */
function widestWord(text: string, px: number, weight: number): number {
  return Math.max(0, ...text.split(/\s+/).filter(Boolean).map(word => textWidth(word, px, weight)));
}

function fontPx(element: Element): number {
  return parseFloat(getComputedStyle(element).fontSize) || 16;
}

/** "in 5 days": the nearest countdown, for the line under the date. */
function countdownWhen(daysLeft: number): string {
  return daysLeft <= 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
}

export function HomeHeader({ summary, now, height, parts, glass, pills, compact, stacked = false }: {
  summary: KioskSummary; now: Date;
  /** Its fixed height: Home works it out (kioskHomeFit.ts), and everything in here scales to it. */
  height: number;
  /** The coming parts of the day (today's, then tomorrow's and the day after's), up to five: the bar's width decides how many show. */
  parts: DayPart[];
  glass: string;
  /** At most two small pills for things still going on (the bus, a routine, a thermostat). */
  pills?: React.ReactNode;
  /** A short window: one line of greeting, a smaller clock. */
  compact: boolean;
  /** Portrait: the date and countdown go under the clock, so the weather now and the pills keep their room beside it. */
  stacked?: boolean;
}) {
  const { weather } = summary;
  const canExit = useContext(ExitContext) !== undefined;
  const countdown = (summary.countdowns ?? []).filter(item => item.daysLeft >= 0).sort((a, b) => a.daysLeft - b.daysLeft)[0];
  const [time, meridiem] = now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).split(" ");
  const date = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const greeting = homeGreeting(now.getHours(), summary.familyName);
  // Any part labelled with a day: every label then keeps two lines' room, so the pictures and temperatures line up.
  const twoLines = parts.some(part => part.label.includes(" "));
  // The clock is the biggest thing on Home: most of the bar's height, capped by its width on a narrow screen.
  // Its width term follows the font's clock face: a wide face shrinks to fit, a narrow one may grow (lib/kioskClockFonts.ts).
  const clock = compact ? "min(64cqh, calc(12cqw / var(--kiosk-clock-width, 1)))" : stacked ? "min(48cqh, calc(15cqw / var(--kiosk-clock-width, 1)), 12rem)" : "min(64cqh, calc(15cqw / var(--kiosk-clock-width, 1)), 12rem)";

  // What the weather has given up so the clock's column keeps its room: everything back whenever the bar, the
  // words or the font change, then one thing at a time, measured before the screen is drawn.
  const fonts = useFontsReady();
  const [sectionRef, bar] = useBoxSize<HTMLElement>();
  const fitKey = [bar.width, bar.height, time, meridiem, date, greeting, countdown?.name, countdown?.daysLeft, weather ? 1 : 0, weather?.radar ? 1 : 0, stacked ? 1 : 0, compact ? 1 : 0, fonts].join("|");
  const [fit, setFit] = useState<{ key: string; given: HeaderGive }>({ key: "", given: 0 });
  const given: HeaderGive = fit.key === fitKey ? fit.given : 0;
  // A look again whenever the column's words change size (a FitText settling, a wrap).
  const [looks, setLooks] = useState(0);
  const column = useRef<HTMLDivElement>(null);
  const greetingRef = useRef<HTMLParagraphElement>(null);
  const clockRef = useRef<HTMLParagraphElement>(null);
  const dateRef = useRef<HTMLDivElement>(null);
  const countdownRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const box = column.current;
    if (!box) return;
    const observer = new ResizeObserver(() => setLooks(n => n + 1));
    for (const child of Array.from(box.children)) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const box = column.current, greet = greetingRef.current, clockLine = clockRef.current, dateBox = dateRef.current;
    const row = clockLine?.parentElement;
    if (!box || !greet || !clockLine || !dateBox || !row || bar.width <= 0) return;
    const range = document.createRange();
    range.selectNodeContents(clockLine);
    const datePx = fontPx(dateBox);
    let countdownLeast = 0;
    const line = countdownRef.current;
    if (countdown && line && line.getClientRects().length > 0) {
      const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
      const icon = line.firstElementChild?.getBoundingClientRect().width ?? 0;
      const when = line.lastElementChild?.getBoundingClientRect().width ?? 0;
      countdownLeast = icon + gap + widestWord(countdown.name, fontPx(line), 500) * COUNTDOWN_FIT_MIN + gap + when;
    }
    const need = clockColumnNeed({
      clock: range.getBoundingClientRect().width,
      date: Math.max(widestWord(date, datePx, 500) * FIT_MIN, countdownLeast),
      greeting: widestWord(greeting, fontPx(greet), 500) * FIT_MIN,
      gap: stacked ? 0 : (parseFloat(getComputedStyle(row).columnGap) || 0) + (parseFloat(getComputedStyle(dateBox).marginLeft) || 0),
      stacked,
    });
    if (!clockColumnSqueezed(need, box.clientWidth, greet.offsetHeight + row.offsetHeight, box.clientHeight)) return;
    const next = nextGive(given, { radar: !!weather?.radar, weather: !!weather });
    if (next !== given) setFit({ key: fitKey, given: next });
  }, [fitKey, given, looks, bar.width, countdown, date, greeting, stacked, weather]);

  return (
    <section
      ref={sectionRef}
      className={`relative flex min-w-0 shrink-0 items-stretch overflow-hidden rounded-[1.75rem] ${compact ? "gap-4 px-4 py-2" : stacked ? "gap-4 px-5 py-3" : "gap-6 px-6 py-3"} ${glass}`}
      style={{ height, containerType: "size" }}
      aria-label="Greeting, clock and weather"
      data-header-gives={given || undefined}
    >
      {/* The greeting over the clock; the date and countdown beside it. Holding the clock leaves the wall screen.
          A long greeting, date or countdown gets smaller, then wraps between words (never "…"); the column never
          gets narrower than its words need, since the weather gives way first (above). */}
      <div ref={column} className="flex min-w-0 shrink flex-col justify-center">
        <p ref={greetingRef} className="min-w-0 font-medium leading-tight text-foreground" style={{ fontSize: compact ? "max(1.125rem, 15cqh)" : stacked ? "max(1.25rem, min(11cqh, 1.625rem))" : "max(1.25rem, min(13cqh, 2.25rem))" }} data-testid="kiosk-home-greeting">
          <FitText>{greeting}</FitText>
        </p>
        <HoldToExit className={`flex min-w-0 gap-[0.18em] ${stacked ? "flex-col items-start" : "items-end"}`}>
          <p ref={clockRef} className="kiosk-clock leading-[0.9] text-foreground" style={{ fontSize: clock }}>
            {time}<span className="ml-[0.1em] font-normal tracking-normal text-muted-foreground" style={{ fontSize: `calc(${clock} * 0.3)` }}>{meridiem}</span>
          </p>
          <div ref={dateRef} className={`flex min-w-0 flex-col ${stacked ? "mt-[0.2em] max-w-full" : "mb-[0.35em] ml-[0.6em] max-w-[15em]"}`} style={{ fontSize: `max(1.125rem, calc(${clock} * 0.17))` }}>
            <p className="min-w-0 font-medium leading-tight text-foreground"><FitText>{date}</FitText></p>
            {countdown && (
              // Gone when the bar is too short to spare the line.
              <p ref={countdownRef} className="mt-[0.2em] flex min-w-0 items-start gap-[0.35em] text-[0.8em] font-medium leading-tight text-muted-foreground [@container(max-height:150px)]:hidden" aria-label="Countdown">
                {countdown.emoji ? <span aria-hidden="true">{countdown.emoji}</span> : <CalendarClock className="h-[1em] w-[1em] shrink-0" aria-hidden="true" />}
                <span className="min-w-0 flex-1"><FitText min={0.8}>{countdown.name}</FitText></span>
                <span className="shrink-0 tabular-nums">· {countdownWhen(countdown.daysLeft)}</span>
              </p>
            )}
          </div>
        </HoldToExit>
      </div>

      {weather && (
        <>
          <div className="my-3 w-px shrink-0 bg-border" aria-hidden="true" />
          {/* The weather now: picture, temperature, one word, high and low, and Radar when rain is near. What gives
              way when the clock's column needs the room: Radar, then the words, then all of it. */}
          {given < 3 && (
            <div className="flex shrink-0 items-center gap-[0.5em] [@container(max-width:700px)]:hidden" style={{ fontSize: "max(1rem, min(9cqh, 1.375rem))" }} aria-label="Weather now">
              <WeatherPicture code={weather.code} isDay={weather.isDay} className="h-[3.6em] w-[3.6em] drop-shadow-sm" />
              <div className="flex flex-col">
                <span className="font-serif text-[3.2em] font-medium leading-none tabular-nums text-foreground">{weather.temperatureF}°</span>
                {given < 2 && <span className="mt-[0.2em] font-medium leading-tight text-foreground">{weatherWord(weather.code, weather.isDay)}</span>}
                {given < 2 && <span className="leading-tight text-muted-foreground">High {weather.highF}° · Low {weather.lowF}°</span>}
              </div>
              {given < 1 && <KioskRadarButton show={weather.radar} className="ml-[0.4em] self-center" />}
            </div>
          )}
          {/* The coming parts of the day, as many as the bar has width for (AJ, 2026-12-15: the evening left the right
              side empty): each is as wide as its label, and the ones that don't fit wrap onto a hidden line, so the
              row only ever ends with whole parts. A label with a day ("Tomorrow morning") takes two lines when the
              bar is tall enough, so a part is about as narrow as "Tomorrow" and one more fits beside a pill. The empty
              first item holds the visible line, so even the first part wraps away when the bar is narrower than it
              (portrait, beside a pill) instead of showing cut in half. */}
          <ul className="flex min-w-0 flex-1 flex-wrap overflow-hidden" style={{ height: "100%" }} aria-label="Today's forecast">
            <li aria-hidden="true" className="h-full w-0" />
            {parts.map(part => {
              const split = part.label.lastIndexOf(" ");
              const day = split > 0 ? part.label.slice(0, split) : "";
              const name = split > 0 ? part.label.slice(split + 1) : part.label;
              return (
              <li key={part.key} className="flex h-full mx-auto min-w-[4.5rem] flex-none flex-col items-center justify-center px-1.5 text-center">
                <p className={`flex flex-col justify-end whitespace-nowrap font-medium leading-tight text-muted-foreground [@container(max-height:150px)]:min-h-0 [@container(max-height:150px)]:flex-row [@container(max-height:150px)]:gap-[0.25em] ${twoLines ? "min-h-[2.5em]" : ""}`} style={{ fontSize: "max(0.95rem, min(8cqh, 1.125rem))" }}>
                  {day && <span>{day}</span>}
                  <span>{name}</span>
                </p>
                <WeatherPicture code={part.code} isDay={part.isDay} className="my-[4cqh] h-[min(30cqh,3.5rem)] w-[min(30cqh,3.5rem)]" />
                <p className="font-serif font-medium leading-none tabular-nums text-foreground" style={{ fontSize: "max(1.5rem, min(18cqh, 2.25rem))" }}>{part.tempF}°</p>
              </li>
              );
            })}
          </ul>
        </>
      )}
      {!weather && <div className="min-w-0 flex-1" />}

      {/* The pills and the fading "Kiosk mode" label, in a column at the right end. With no pills the label floats in
          the corner instead, so an empty column doesn't take the forecast's room; not in a short bar, where the
          corner is where the forecast's labels are. A narrow landscape bar (about 1000-1200 px) gives a long pill
          ("Leave 3:45 · Hockey practice", a long team's game) less width, so it takes two lines sooner: at the full
          16rem it left the date and countdown a sliver, and the countdown went down one letter a line.
          A short bar has room for one row of pills: two go side by side and share the width (their words wrap and
          shrink to fit), and the label under them takes one line; stacked, a pill or the label's second line was cut
          off at the bar's edge. Each starts from what its words need (usePillWidths) and shares what's left, never
          wider than its words: sized by their words, a long game pill squeezed the bus pill until "School" broke
          in two; started at the same width, a long bus name got a sliver beside its countdown. When the two can't
          both have what they need (two long ones in a window under about 1150 px wide), the second wraps onto a
          hidden line, like the forecast's parts, and the first takes the row: both lost their last line before. The
          clip leaves room for the pills' shadow, and the hidden line starts far enough below that its own shadow
          doesn't show. */}
      {pills || compact ? (
        <div className={`z-20 flex shrink-0 flex-col items-end justify-center gap-2 ${stacked ? "max-w-[13rem]" : compact ? "max-w-[min(32rem,34cqw)]" : "max-w-[min(16rem,21cqw)]"}`}>
          {compact && pills ? (
            <div className="flex max-h-14 max-w-full flex-wrap content-start items-center justify-end gap-x-2 gap-y-[4.5rem] [overflow-clip-margin:2rem] [overflow:clip] [&>button]:min-w-0 [&>button]:max-w-max [&>button]:shrink [&>button]:grow [&>button]:basis-[min(16rem,21cqw)]">{pills}</div>
          ) : pills}
          <KioskModeBar exitHint={canExit} inHero="inline" oneLine={compact && !!pills} />
        </div>
      ) : <KioskModeBar exitHint={canExit} inHero="top" />}
    </section>
  );
}

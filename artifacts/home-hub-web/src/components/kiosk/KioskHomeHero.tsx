// Home's clock, date and weather (sized in container units), the countdown line and the pills.

import { useContext } from "react";
import { CalendarClock } from "lucide-react";
import { KioskRadarButton } from "@/components/kiosk/KioskRadar";
import { KioskModeBar } from "@/components/kiosk/KioskModeBar";
import { WeatherPicture, weatherWord } from "@/components/kiosk/KioskWeather";
import type { KioskSummary } from "./kioskTypes";
import { ON_PHOTO } from "./kioskLayout";
import { ExitContext, HoldToExit } from "./KioskHoldToExit";
import { HERO_CORNER_THREE_ROWS, heroCornerHeight } from "./kioskHomeFit";

/**
 * The clock, date and weather, straight on the photo. They take whatever
 * height Home has left and scale to it (container units), so a quiet day
 * gets a big clock instead of empty glass.
 */
/** "Holden's birthday · in 5 days": the nearest countdown, for the line under the clock's date. */
function countdownWhen(daysLeft: number): string {
  return daysLeft <= 0 ? "today" : daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
}

export function HomeHero({ summary, now, stacked, height, modeLabel = false, pills, pillCount = 0 }: {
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

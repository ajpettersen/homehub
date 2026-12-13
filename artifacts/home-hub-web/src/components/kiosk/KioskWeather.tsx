/**
 * The wall screen's weather, made for kids to read: plain pictures (a sun, a
 * cloud, rain drops, snowflakes), one word, and the temperature. Home shows
 * it now, for the morning, midday and evening, and at recess with what to
 * wear. No percentages.
 */

export interface KioskWeatherHour { time: string; tempF: number; feelsLikeF: number; code: number; isDay: boolean; snowDepthIn: number }
export interface KioskWeather {
  temperatureF: number;
  feelsLikeF: number;
  windMph: number;
  humidityPct: number;
  code: number;
  isDay: boolean;
  highF: number;
  lowF: number;
  rainChancePct: number;
  sunrise: string | null;
  sunset: string | null;
  forecast: Array<{ date: string; highF: number; lowF: number; code: number; rainChancePct: number }>;
  /** Today's and tomorrow's hours, the forecast place's clock. Missing from older servers. */
  hourly?: KioskWeatherHour[];
  /** What to wear for 7 am–4 pm (the server's rules, lib/weatherWear.ts); show with <KioskWearLine> from KioskRadar.tsx. */
  wear?: { line: string; day: "today" | "tomorrow" } | null;
  /** Rain, snow or storms near: show <KioskRadarButton> (KioskRadar.tsx). */
  radar?: boolean;
}

type Sky = "sun" | "moon" | "partly" | "partlyNight" | "cloud" | "fog" | "rain" | "snow" | "storm";

function skyOf(code: number, isDay: boolean): Sky {
  if (code <= 1) return isDay ? "sun" : "moon";
  if (code === 2) return isDay ? "partly" : "partlyNight";
  if (code === 3) return "cloud";
  if (code === 45 || code === 48) return "fog";
  if (code >= 95) return "storm";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  return "rain";
}

/** One word a young kid knows. */
export function weatherWord(code: number, isDay = true): string {
  const sky = skyOf(code, isDay);
  if (sky === "sun") return "Sunny";
  if (sky === "moon") return "Clear";
  if (sky === "fog") return "Foggy";
  if (sky === "rain") return "Rain";
  if (sky === "snow") return "Snow";
  if (sky === "storm") return "Storm";
  // Matches the picture: a sun (or moon) peeking out from a cloud.
  if (sky === "partly") return "Partly sunny";
  if (sky === "partlyNight") return "Partly cloudy";
  return "Cloudy";
}

/** How bad the weather is, for picking a part of the day's picture: the worst hour wins. */
function severity(code: number): number {
  const sky = skyOf(code, true);
  return { sun: 0, moon: 0, partly: 1, partlyNight: 1, cloud: 2, fog: 3, rain: 4, snow: 5, storm: 6 }[sky];
}

const SUN = "#F5B301";
const CLOUD_FILL = "#EEF2F7";
const CLOUD_LINE = "#8A9AB0";
const DROP = "#2F80ED";
const FLAKE = "#3B9BEA";

function Cloud({ dark = false, y = 0 }: { dark?: boolean; y?: number }) {
  return (
    <path
      transform={`translate(0 ${y})`}
      d="M18 46h29a10 10 0 0 0 1-20 15 15 0 0 0-28-3 11.5 11.5 0 0 0-2 23z"
      fill={dark ? "#9AA8BA" : CLOUD_FILL}
      stroke={dark ? "#66768C" : CLOUD_LINE}
      strokeWidth="2.5"
      strokeLinejoin="round"
    />
  );
}

function Sun({ cx = 32, cy = 32, r = 12, rays = true }: { cx?: number; cy?: number; r?: number; rays?: boolean }) {
  return (
    <g>
      {rays && Array.from({ length: 8 }, (_, index) => {
        const angle = (index * Math.PI) / 4;
        const inner = r + 5;
        const outer = r + 11;
        return (
          <line key={index} x1={cx + Math.cos(angle) * inner} y1={cy + Math.sin(angle) * inner} x2={cx + Math.cos(angle) * outer} y2={cy + Math.sin(angle) * outer}
            stroke={SUN} strokeWidth="4" strokeLinecap="round" />
        );
      })}
      <circle cx={cx} cy={cy} r={r} fill={SUN} />
    </g>
  );
}

function Moon({ cx = 32, cy = 30 }: { cx?: number; cy?: number }) {
  return <path d={`M${cx + 6} ${cy - 16}a16 16 0 1 0 10 26 13 13 0 0 1-10-26z`} fill="#F7D77A" stroke="#D9B243" strokeWidth="1.5" />;
}

function Drop({ x, y }: { x: number; y: number }) {
  return <path d={`M${x} ${y}c-3 5-5 7.5-5 10a5 5 0 0 0 10 0c0-2.5-2-5-5-10z`} fill={DROP} />;
}

function Flake({ x, y }: { x: number; y: number }) {
  return (
    <g stroke={FLAKE} strokeWidth="2.5" strokeLinecap="round">
      <line x1={x} y1={y - 6} x2={x} y2={y + 6} />
      <line x1={x - 5.2} y1={y - 3} x2={x + 5.2} y2={y + 3} />
      <line x1={x - 5.2} y1={y + 3} x2={x + 5.2} y2={y - 3} />
    </g>
  );
}

/** A plain, friendly picture of the weather. */
export function WeatherPicture({ code, isDay = true, className = "h-12 w-12" }: { code: number; isDay?: boolean; className?: string }) {
  const sky = skyOf(code, isDay);
  return (
    <svg viewBox="0 0 64 64" className={`shrink-0 ${className}`} role="img" aria-label={weatherWord(code, isDay)}>
      {sky === "sun" && <Sun r={13} />}
      {sky === "moon" && <Moon />}
      {sky === "partly" && <><Sun cx={24} cy={22} r={10} /><Cloud y={6} /></>}
      {sky === "partlyNight" && <><Moon cx={22} cy={22} /><Cloud y={6} /></>}
      {sky === "cloud" && <Cloud y={2} />}
      {sky === "fog" && <><Cloud y={-6} /><g stroke={CLOUD_LINE} strokeWidth="3.5" strokeLinecap="round"><line x1="14" y1="50" x2="50" y2="50" /><line x1="20" y1="57" x2="44" y2="57" /></g></>}
      {sky === "rain" && <><Cloud y={-8} /><Drop x={22} y={44} /><Drop x={33} y={48} /><Drop x={44} y={44} /></>}
      {sky === "snow" && <><Cloud y={-8} /><Flake x={21} y={50} /><Flake x={33} y={55} /><Flake x={45} y={50} /></>}
      {sky === "storm" && <><Cloud dark y={-8} /><path d="M34 38l-9 13h7l-4 11 12-15h-7l5-9z" fill={SUN} stroke="#C98F00" strokeWidth="1" strokeLinejoin="round" /></>}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Parts of the day and recess
// ---------------------------------------------------------------------------

const PARTS = [
  { name: "Morning", hour: 8, from: 6, to: 11 },
  { name: "Midday", hour: 12, from: 11, to: 15 },
  { name: "Evening", hour: 18, from: 15, to: 21 },
] as const;

export interface DayPart { key: string; label: string; tempF: number; code: number; isDay: boolean; tomorrow: boolean }

function hoursOf(weather: KioskWeather): Map<string, KioskWeatherHour> {
  return new Map((weather.hourly ?? []).map(hour => [hour.time, hour]));
}

function hourKey(date: string, hour: number): string {
  return `${date}T${String(hour).padStart(2, "0")}:00`;
}

/** The next three parts of the day that aren't over yet: today's, then tomorrow's. */
export function dayParts(weather: KioskWeather, today: string, tomorrow: string, now: Date): DayPart[] {
  const hours = hoursOf(weather);
  const nowHour = now.getHours();
  const parts: DayPart[] = [];
  for (const [date, isTomorrow] of [[today, false], [tomorrow, true]] as const) {
    for (const part of PARTS) {
      if (!isTomorrow && nowHour >= part.to) continue;
      const main = hours.get(hourKey(date, part.hour));
      if (!main) continue;
      let worst = main.code;
      for (let hour = part.from; hour < part.to; hour++) {
        const found = hours.get(hourKey(date, hour));
        if (found && severity(found.code) > severity(worst)) worst = found.code;
      }
      parts.push({ key: `${date}-${part.name}`, label: isTomorrow ? `Tomorrow ${part.name.toLowerCase()}` : part.name, tempF: main.tempF, code: worst, isDay: main.isDay, tomorrow: isTomorrow });
    }
  }
  return parts.slice(0, 3);
}

/** What to wear outside, from the temperature, the sky and snow on the ground (Minnesota rules of thumb). */
export function whatToWear(hour: KioskWeatherHour): string {
  const sky = skyOf(hour.code, true);
  const feels = Math.min(hour.tempF, hour.feelsLikeF);
  if (feels <= -10 || hour.tempF <= 0) return "maybe indoor recess; bundle up";
  if (sky === "snow" || hour.snowDepthIn >= 1) return feels < 20 ? "wear snow pants, boots, hat and mittens" : "wear snow pants and boots";
  if (feels < 20) return "wear a warm coat, hat and mittens";
  if (feels < 35) return "wear a winter coat and mittens";
  if (sky === "rain" || sky === "storm") return "bring a rain jacket";
  if (feels < 50) return "wear a jacket";
  if (feels < 62) return "bring a sweatshirt";
  return "no jacket needed";
}

export interface RecessWeather { label: string; time: string; hour: KioskWeatherHour; advice: string; tomorrow: boolean }

function timeLabel(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""} ${hours < 12 ? "AM" : "PM"}`;
}

/**
 * Recess weather for today's recess while it's still ahead (or under way),
 * else tomorrow's, but only on school days.
 */
export function recessWeather(
  weather: KioskWeather, recess: { label: string; time: string } | null | undefined,
  today: string, tomorrow: string, now: Date, isSchoolDay: (date: string) => boolean,
): RecessWeather | null {
  if (!recess) return null;
  const [hours, minutes] = recess.time.split(":").map(Number);
  const hourFor = (date: string) => hoursOf(weather).get(hourKey(date, minutes >= 30 ? Math.min(23, hours + 1) : hours));
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const todayStillAhead = nowMinutes <= hours * 60 + minutes + 30;
  for (const [date, isTomorrow] of [[today, false], [tomorrow, true]] as const) {
    if (!isTomorrow && !todayStillAhead) continue;
    if (!isSchoolDay(date)) continue;
    const hour = hourFor(date);
    if (!hour) continue;
    return { label: recess.label, time: timeLabel(recess.time), hour, advice: whatToWear(hour), tomorrow: isTomorrow };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Home's weather card
// ---------------------------------------------------------------------------

const PARTS_HEIGHT = 128;
/** Today's parts, a size up, in a stretched card. */
const PARTS_HEIGHT_BIG = 164;
const RECESS_HEIGHT = 60;
const CHROME = 20;

export function todayWeatherHeight(withRecess: boolean): number {
  return CHROME + PARTS_HEIGHT + (withRecess ? RECESS_HEIGHT : 0);
}

/** The next days' row (weekday, picture, high and low) that a stretched forecast adds, at its smallest. */
export const NEXT_DAYS_HEIGHT = 120;
/** What the bigger parts add to a stretched card, at their smallest. */
export const FILL_PARTS_EXTRA = PARTS_HEIGHT_BIG - PARTS_HEIGHT;

/** Morning, midday and evening (today's, then tomorrow's once they're over), and recess with what to wear. */
export function TodayWeather({ parts, recess, glass, height, fill = false, days = [] }: {
  parts: DayPart[]; recess: RecessWeather | null; glass: string;
  /** Its own height, or the least it takes when it fills. */
  height: number;
  /** Stretch over the rest of the left column (landscape Home). */
  fill?: boolean;
  /** With fill: the next few days, under today's, so the room isn't empty glass. */
  days?: KioskWeather["forecast"];
}) {
  // A size up only when the room for the next days was there too (the caller checks that).
  // Then both rows share the card's height and their pictures and numbers scale
  // with it (container units), so a tall card is a bigger forecast, not spread-out glass.
  const big = fill && days.length > 0;
  return (
    <section className={`flex flex-col overflow-hidden rounded-[1.75rem] px-3 ${fill ? "min-h-0 flex-1 justify-evenly" : "shrink-0 justify-center"} ${big ? "py-2" : ""} ${glass}`} style={fill ? { minHeight: height, containerType: big ? "size" : undefined } : { height }} aria-label="Weather today">
      <ul className={`grid w-full gap-2 text-center ${big ? "" : "shrink-0"}`} style={{ ...(big ? { flex: "3 1 0", minHeight: PARTS_HEIGHT_BIG } : { height: PARTS_HEIGHT }), gridTemplateColumns: `repeat(${Math.max(1, parts.length)}, minmax(0, 1fr))` }}>
        {parts.map(part => (
          <li key={part.key} className="flex min-w-0 flex-col items-center justify-center rounded-2xl">
            {/* Plain case, not spaced capitals: "Tomorrow morning" has to fit a third of a landscape column. */}
            <p className={`w-full truncate font-medium leading-tight text-muted-foreground ${big ? "text-[clamp(1rem,3.2cqh,1.375rem)]" : "text-base"}`}>{part.label}</p>
            <WeatherPicture code={part.code} isDay={part.isDay} className={big ? "my-1 h-[clamp(4rem,20cqh,7rem)] w-[clamp(4rem,20cqh,7rem)]" : "my-0.5 h-11 w-11"} />
            <p className={`font-serif font-medium leading-none tabular-nums ${big ? "text-[clamp(2.25rem,10cqh,4rem)]" : "text-2xl"}`}>{part.tempF}°</p>
            <p className={`mt-1 w-full truncate ${big ? "text-[clamp(1.125rem,3.4cqh,1.5rem)]" : "text-base"}`}>{weatherWord(part.code, part.isDay)}</p>
          </li>
        ))}
      </ul>
      {recess && (
        <div className="flex shrink-0 items-center gap-3 border-t border-border/60 px-2" style={{ height: RECESS_HEIGHT }}>
          <WeatherPicture code={recess.hour.code} isDay={recess.hour.isDay} className="h-10 w-10" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base">
              <span className="font-medium">{recess.label}{recess.tomorrow ? " tomorrow" : ""} ({recess.time}):</span>{" "}
              <span className="tabular-nums">{recess.hour.tempF}°, {weatherWord(recess.hour.code, recess.hour.isDay)}</span>
            </p>
            {/* What to wear gets its own line: it's the point. */}
            <p className="truncate text-lg font-medium text-sky-800 dark:text-sky-300">{recess.advice.charAt(0).toUpperCase() + recess.advice.slice(1)}</p>
          </div>
        </div>
      )}
      {big && (
        <ul className="grid w-full gap-2 border-t border-border/60 pt-2 text-center" style={{ flex: "2 1 0", minHeight: NEXT_DAYS_HEIGHT, gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }} aria-label="Next days">
          {days.map(day => (
            <li key={day.date} className="flex min-w-0 flex-col items-center justify-center">
              <p className="w-full truncate text-[clamp(1rem,3cqh,1.375rem)] font-medium leading-tight text-muted-foreground">{new Date(`${day.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}</p>
              <WeatherPicture code={day.code} className="my-0.5 h-[clamp(3rem,14cqh,5.5rem)] w-[clamp(3rem,14cqh,5.5rem)]" />
              <p className="whitespace-nowrap leading-none tabular-nums"><span className="font-serif text-[clamp(1.5rem,7cqh,3rem)] font-medium">{day.highF}°</span> <span className="text-[clamp(1rem,4cqh,1.75rem)] text-muted-foreground">{day.lowF}°</span></p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

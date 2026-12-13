import { useEffect } from "react";
import { Bus, CalendarClock, Car } from "lucide-react";
import { announce } from "@/lib/kioskAudio";
import { KIOSK_TEXT } from "./kioskSizes";
import { TileShell, type TileSize } from "./KioskHomeTiles";
import {
  DEPARTURE_SOON_MIN, activeDeparture, departureText, nextLeaveBy,
  type KioskCountdown, type KioskDeparture, type LeaveByEvent,
} from "./departureTimes";

export type { KioskCountdown, KioskDeparture, LeaveByEvent } from "./departureTimes";

// "Leave in 12 minutes" and countdowns on the wall screen. Read-only: the
// times come from Settings → Wall screen → Leaving & countdowns, through
// /api/kiosk/summary; the screen counts down from its own clock. Fixed
// heights, text truncates (nothing on the wall screen scrolls).

/** The last five minutes: amber, readable in light and dark. */
const AMBER = "border-amber-400/70 bg-amber-100/80 text-amber-950 dark:bg-amber-500/25 dark:text-amber-50";

const CHIMED_KEY = "homehub.kiosk.departureChimes";

/**
 * One chime and a spoken line at 5 minutes, only for departures a parent
 * turned the chime on for (off by default). Remembered per day, so a reload
 * doesn't say it twice.
 */
export function useDepartureChime(departures: KioskDeparture[], now: Date, today: string): void {
  const active = activeDeparture(departures.filter(item => item.chime), now);
  const due = active && active.state === "soon" && active.minutesLeft === DEPARTURE_SOON_MIN ? active : null;
  const key = due ? `${today}|${due.departure.id}|${due.departure.time}` : null;
  useEffect(() => {
    if (!key || !due) return;
    let saved: { day?: string; keys?: string[] } = {};
    try { saved = JSON.parse(localStorage.getItem(CHIMED_KEY) ?? "{}"); } catch { /* start fresh */ }
    const keys = new Set(saved.day === today ? saved.keys ?? [] : []);
    if (keys.has(key)) return;
    keys.add(key);
    try { localStorage.setItem(CHIMED_KEY, JSON.stringify({ day: today, keys: [...keys] })); } catch { /* still say it */ }
    void announce(`${due.departure.name} in ${DEPARTURE_SOON_MIN} minutes.`);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Plays the 5-minute chime for departures that have it on. Renders nothing; mount it once while the screen is ready. */
export function DepartureChime({ departures, now, today }: { departures: KioskDeparture[]; now: Date; today: string }) {
  useDepartureChime(departures, now, today);
  return null;
}

/**
 * Home's big countdown, only while something is near: a departure ("Bus in
 * 12 min", first), else the next event a parent set a travel time for
 * ("Leave by 3:40 for Hockey", from an hour before). One fixed-height row;
 * amber in the last 5 minutes. Renders nothing otherwise.
 */
export function KioskLeavingBanner({ departures, events, now, glass, compact = false }: {
  departures: KioskDeparture[]; events: LeaveByEvent[]; now: Date; glass: string; compact?: boolean;
}) {
  const active = activeDeparture(departures, now);
  if (!active) {
    const next = nextLeaveBy(events, now);
    if (!next) return null;
    const soon = next.minutesLeft <= DEPARTURE_SOON_MIN;
    const at = next.leaveAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, "");
    return (
      <div role="status" aria-live="polite"
        className={`${glass} flex shrink-0 items-center gap-4 overflow-hidden px-5 ${compact ? "h-16" : "h-[88px]"} ${soon ? AMBER : ""}`}>
        <Car className={`shrink-0 ${compact ? "h-7 w-7" : "h-9 w-9"} ${soon ? "" : "text-primary"}`} aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate ${compact ? "text-2xl" : "text-4xl"} font-medium leading-tight`}>
          {next.minutesLeft === 0 ? `Time to leave for ${next.title}` : `Leave by ${at} for ${next.title}`}
        </span>
        {next.minutesLeft > 0 && <span className={`shrink-0 tabular-nums ${KIOSK_TEXT.meta} ${soon ? "" : "text-muted-foreground"}`}>in {next.minutesLeft} min</span>}
      </div>
    );
  }
  const urgent = active.state !== "later";
  return (
    <div
      role="status"
      aria-live="polite"
      className={`${glass} flex shrink-0 items-center gap-4 overflow-hidden px-5 ${compact ? "h-16" : "h-[88px]"} ${urgent ? AMBER : ""}`}
    >
      <Bus className={`shrink-0 ${compact ? "h-7 w-7" : "h-9 w-9"} ${urgent ? "" : "text-primary"}`} aria-hidden="true" />
      <span className={`min-w-0 flex-1 truncate tabular-nums ${compact ? "text-3xl" : "text-5xl"} font-medium leading-none`}>{departureText(active)}</span>
      <span className={`shrink-0 text-muted-foreground ${KIOSK_TEXT.meta} ${urgent ? "text-amber-900 dark:text-amber-100" : ""}`}>{clock(active.departure.time)}</span>
    </div>
  );
}

function clock(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

function daysText(days: number, short = false): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return short ? `${days}d` : `${days} days`;
}

/** Home's countdown tile: the nearest few ("Disney 23 days · Holden's birthday 5 days"). */
export function CountdownTile({ countdowns, size, glass }: { countdowns: KioskCountdown[]; size: TileSize; glass: string }) {
  const nearest = countdowns.slice(0, size === "row" ? 3 : 2);
  return (
    <TileShell size={size} glass={glass} label="Countdowns" icon={<CalendarClock />} tone="bg-primary/15 text-primary">
      {size === "row" ? (
        <span className="flex min-w-0 flex-col gap-1">
          {nearest.map(item => (
            <span key={item.id} className={`flex min-w-0 items-baseline gap-2 ${KIOSK_TEXT.value}`}>
              {item.emoji && <span aria-hidden="true">{item.emoji}</span>}
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              <span className={`shrink-0 tabular-nums text-muted-foreground ${KIOSK_TEXT.meta}`}>{daysText(item.daysLeft)}</span>
            </span>
          ))}
        </span>
      ) : (
        <span className={`block truncate ${KIOSK_TEXT.value}`}>
          {nearest.map(item => `${item.emoji ? `${item.emoji} ` : ""}${item.name} ${daysText(item.daysLeft, true)}`).join(" · ")}
        </span>
      )}
    </TileShell>
  );
}

/** The Calendar tab's strip: every countdown that fits on one line, nearest first. */
export function CountdownStrip({ countdowns, glass }: { countdowns: KioskCountdown[]; glass: string }) {
  if (countdowns.length === 0) return null;
  return (
    <div className={`${glass} flex h-12 shrink-0 items-center gap-2 overflow-hidden px-4`} aria-label="Countdowns">
      <CalendarClock className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      {/* Chips that don't fit are cut off whole (flex-wrap + a fixed height), never half-shown. */}
      <ul className="flex h-9 min-w-0 flex-1 flex-wrap items-center gap-2 overflow-hidden">
        {countdowns.map(item => (
          <li key={item.id} className={`flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-background/60 px-3 ${KIOSK_TEXT.meta}`}>
            {item.emoji && <span aria-hidden="true">{item.emoji}</span>}
            <span className="max-w-[16rem] truncate font-normal">{item.name}</span>
            <span className="tabular-nums text-muted-foreground">{daysText(item.daysLeft, true)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

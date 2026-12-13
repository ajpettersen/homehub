import { Bus, CalendarClock, Car } from "lucide-react";
import type { HomeNowItem, HomeNowSource } from "./kioskHomeNow.ts";
import {
  DEPARTURE_SOON_MIN, activeDeparture, clockText, daysText, departureText, nextLeaveBy,
  type KioskCountdown, type KioskDeparture, type LeaveByEvent,
} from "../components/kiosk/departureTimes.ts";

// Home's "now" strip lines for Leaving & countdowns (Settings → Wall screen):
// - a departure in its window ("School bus in 8 min"), priority 100, amber in
//   the last 5 minutes; tapping it brings the full-screen countdown back;
// - "Leave by 3:40 for Hockey" when a parent set a travel time for the
//   series, from an hour before: 50, then 100 within 15 minutes;
// - the nearest countdown ("🏰 Disney in 23 days"), 10, when nothing else wants the slot.
// Pure: no fetch, no sound (the chime is DepartureTakeover's).

/** The amber icon tone of Kiosk.tsx TONES.amber. */
const AMBER = "bg-amber-500/15 text-amber-700 dark:text-amber-400";
/** Tapping a departure line asks the wall screen to show its countdown again (DepartureTakeover listens). */
export const DEPARTURE_REOPEN_EVENT = "homehub:departure-reopen";

export const departuresNowSource: HomeNowSource = ({ summary, now }) => {
  const items: HomeNowItem[] = [];
  const departures = Array.isArray(summary.departures) ? summary.departures as KioskDeparture[] : [];
  const active = activeDeparture(departures, now);
  if (active) {
    items.push({
      key: `leave:${active.key}`,
      priority: 100,
      Icon: Bus,
      tone: active.state === "later" ? undefined : AMBER,
      text: departureText(active),
      detail: clockText(active.departure.time),
      onTap: () => window.dispatchEvent(new CustomEvent(DEPARTURE_REOPEN_EVENT, { detail: active.key })),
    });
  }
  const calendar = summary.calendar as { events?: LeaveByEvent[] } | undefined;
  const leave = nextLeaveBy(calendar?.events ?? [], now);
  if (leave) {
    const at = clockText(`${String(leave.leaveAt.getHours()).padStart(2, "0")}:${String(leave.leaveAt.getMinutes()).padStart(2, "0")}`);
    items.push({
      key: `leave-by:${leave.title}:${leave.leaveAt.getTime()}`,
      priority: leave.minutesLeft <= 15 ? 100 : 50,
      Icon: Car,
      tone: leave.minutesLeft <= DEPARTURE_SOON_MIN ? AMBER : undefined,
      text: leave.minutesLeft === 0 ? `Time to leave for ${leave.title}` : `Leave by ${at} for ${leave.title}`,
      detail: leave.minutesLeft > 0 ? `in ${leave.minutesLeft} min` : undefined,
    });
  }
  const countdowns = Array.isArray(summary.countdowns) ? summary.countdowns as KioskCountdown[] : [];
  const [first, ...rest] = countdowns;
  if (first) {
    const label = (item: KioskCountdown) => `${item.emoji ? `${item.emoji} ` : ""}${item.name}`;
    items.push({
      key: "countdowns",
      priority: 10,
      Icon: CalendarClock,
      text: first.daysLeft <= 1 ? `${label(first)} ${daysText(first.daysLeft)}` : `${label(first)} in ${daysText(first.daysLeft)}`,
      detail: rest.slice(0, 2).map(item => `${label(item)} ${daysText(item.daysLeft)}`).join(" · ") || undefined,
    });
  }
  return items;
};

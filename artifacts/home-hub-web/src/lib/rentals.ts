import { format, parseISO } from "date-fns";
import { getResolvedTimeZone } from "@/lib/dateOnly";

// Rental turnovers (api-server routes/rentals.ts): a listing's calendar
// export tells HomeHub when guests come and go; each guest stay gets a
// turnover cleaning on its checkout day. Signed-in app only.

export type CleaningStatus = "done" | "overdue" | "today" | "upcoming";

export interface RentalCleaning {
  stayId: number;
  date: string;
  guestsCheckIn: string;
  nextCheckIn: string | null;
  sameDay: boolean;
  status: CleaningStatus;
  cancelled: boolean;
  cleanedAt: string | null;
  cleanedBy: string | null;
  checklistDone: string[];
}

export interface RentalCalendarStatus {
  id: string;
  label: string;
  source: string;
  lastSyncedAt: string | null;
  problem: string | null;
  failingSince: string | null;
}

export interface PropertyTurnovers {
  propertyId: string;
  connected: boolean;
  calendars: RentalCalendarStatus[];
  settings: { checkInTime: string; checkOutTime: string; checklist: string[] };
  today: string;
  cleanings: RentalCleaning[];
  stays: Array<{ checkIn: string; checkOut: string; kind: "reserved" | "blocked" }>;
  canManage: boolean;
  /** Mark cleanings done and tick the checklist: parents, and a cleaner for their own property. */
  canClean?: boolean;
}

export interface UpcomingCleaning extends RentalCleaning {
  propertyId: string;
  propertyName: string;
  checkInTime: string;
}

export class RentalApiError extends Error {
  constructor(message: string, readonly status: number, readonly problem?: string, readonly notReady = false) {
    super(message);
  }
}

export async function rentalApi<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(`/api/rentals${path}`, {
    method: init?.method ?? "GET",
    cache: "no-store",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await response.json().catch(() => ({})) as { error?: string; problem?: string; notReady?: boolean };
  if (!response.ok) throw new RentalApiError(data.error ?? "Something went wrong. Try again.", response.status, data.problem, !!data.notReady);
  return data as T;
}

export const timezoneQuery = () => `timezone=${encodeURIComponent(getResolvedTimeZone())}`;

/** "16:00" → "4 pm", "10:30" → "10:30 am". */
export function clockLabel(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return time;
  const suffix = hours >= 12 ? "pm" : "am";
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return minutes === 0 ? `${hour} ${suffix}` : `${hour}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

/** "Sat, Dec 21", or "Today" / "Tomorrow" against the household's today. */
export function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  const tomorrow = format(new Date(parseISO(today).getTime() + 36 * 60 * 60_000), "yyyy-MM-dd");
  if (date === tomorrow) return "Tomorrow";
  return format(parseISO(date), "EEE, MMM d");
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.round((parseISO(checkOut).getTime() - parseISO(checkIn).getTime()) / (24 * 60 * 60_000));
}

/** Why a calendar couldn't be read, for a parent. */
export function problemText(problem: string | null | undefined): string {
  switch (problem) {
    case "not_found": return "The link wasn't found. Copy the export link again from the listing.";
    case "denied": return "The calendar turned HomeHub away. Copy the export link again.";
    case "too_large": return "That calendar is too big to read.";
    case "timeout": return "The calendar took too long to answer. HomeHub will try again.";
    case "not_ical": return "That link isn't a calendar export. Use the export (iCal) link, not the listing's page.";
    case "blocked": return "HomeHub won't fetch that link. It should be the https export link.";
    case "unreachable": return "Couldn't reach the calendar's website. HomeHub will try again.";
    case "empty": return "The calendar came back empty, so HomeHub kept the stays it had.";
    case "unreadable": return "The saved link can't be read any more. Remove it and add it again.";
    default: return "The calendar couldn't be read. HomeHub will try again.";
  }
}

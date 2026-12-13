import { createHash } from "node:crypto";
import ical, { type VEvent } from "node-ical";
import { addMaintenanceDays, dateInMaintenanceTimeZone } from "./maintenanceDates";

// Rental calendars (Airbnb, VRBO, Booking.com, any listing's iCal export):
// the pure parts, kept free of the database so they can be tested alone.
//
// What a feed says is kept to the minimum: check-in and check-out dates,
// reserved or blocked, and a hash of the event's UID to match it next time.
// Airbnb's events also carry a reservation code, a reservation link and the
// guest's phone digits (in DESCRIPTION), and VRBO puts the guest's name in
// SUMMARY. None of that is returned from here, stored or logged.

export type StayKind = "reserved" | "blocked";

export interface ParsedStay {
  uidHash: string;
  kind: StayKind;
  /** YYYY-MM-DD, the arrival day. */
  checkIn: string;
  /** YYYY-MM-DD, the departure day (iCal's DTEND for an all-day booking). */
  checkOut: string;
}

/** A rental calendar is a few kilobytes; this leaves plenty of room. */
export const MAX_RENTAL_CALENDAR_BYTES = 2 * 1024 * 1024;
export const MAX_RENTAL_EVENTS = 500;
/** Stays that ended longer ago than this aren't read (Airbnb keeps some history in the export). */
export const PAST_DAYS = 30;
/** Nor ones starting further ahead than this. */
export const FUTURE_DAYS = 550;
/** A stay that ended this long ago is history: if it leaves the feed, that's not a cancellation. */
export const CANCEL_GRACE_DAYS = 1;

/**
 * Blocked, not a guest: Airbnb's "Airbnb (Not available)", VRBO's "Blocked",
 * Booking.com's "CLOSED - Not available", owner holds. Anything else
 * ("Reserved", "Reserved - Jane", "Booked", no title) is a guest stay: a
 * cleaning too many is better than a missed one.
 */
const BLOCKED_TITLE = /not available|unavailable|\bblock(ed)?\b|\bclosed\b|\bowner\b|\bhold\b|\bmaintenance\b/i;

export function stayKind(summary: string): StayKind {
  return BLOCKED_TITLE.test(summary) ? "blocked" : "reserved";
}

/** A stable id for matching an event between reads, without keeping the UID itself. */
export function uidHash(uid: string): string {
  return createHash("sha256").update(`rental-stay:${uid}`).digest("hex").slice(0, 32);
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  const val = (value as { val?: unknown } | null)?.val;
  return typeof val === "string" ? val : "";
}

/** node-ical gives an all-day date as local midnight on this machine, so its local parts are the date. */
function localDateOnly(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayOf(value: unknown, allDay: boolean, timeZone: string): string | null {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  return allDay ? localDateOnly(value) : dateInMaintenanceTimeZone(timeZone, value);
}

export class RentalCalendarFormatError extends Error {}

/**
 * The stays in an iCal export. `today` is the property's own date; stays far
 * in the past or future are skipped, and at most MAX_RENTAL_EVENTS are read.
 * Timed events (some property managers export times) are dated in the
 * property's time zone.
 */
export function parseRentalCalendar(text: string, today: string, timeZone = "UTC"): ParsedStay[] {
  if (!text.slice(0, 2048).includes("BEGIN:VCALENDAR")) throw new RentalCalendarFormatError("Not an iCal calendar");
  const parsed = ical.parseICS(text);
  const earliest = addMaintenanceDays(today, -PAST_DAYS);
  const latest = addMaintenanceDays(today, FUTURE_DAYS);
  const stays = new Map<string, ParsedStay>();
  let seen = 0;
  for (const item of Object.values(parsed)) {
    if (!item || item.type !== "VEVENT") continue;
    if (++seen > MAX_RENTAL_EVENTS) break;
    const event = item as VEvent;
    if (textOf((event as { status?: unknown }).status).toUpperCase() === "CANCELLED") continue;
    const allDay = event.datetype === "date";
    const checkIn = dayOf(event.start, allDay, timeZone);
    if (!checkIn) continue;
    // No end: a one-night block. An end before the start is nonsense; skip it.
    const checkOut = dayOf(event.end, allDay, timeZone) ?? addMaintenanceDays(checkIn, 1);
    if (checkOut < checkIn) continue;
    if (checkOut < earliest || checkIn > latest) continue;
    const kind = stayKind(textOf(event.summary));
    const uid = typeof event.uid === "string" && event.uid.trim() ? event.uid.trim() : `no-uid:${checkIn}:${checkOut}:${kind}`;
    const hash = uidHash(uid);
    // Two events with one UID (a feed's duplicate): the later one wins.
    stays.set(hash, { uidHash: hash, kind, checkIn, checkOut });
  }
  return [...stays.values()].sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.checkOut.localeCompare(b.checkOut));
}

export interface StoredStay {
  id: number;
  uidHash: string;
  kind: StayKind;
  checkIn: string;
  checkOut: string;
  cancelledAt: Date | null;
}

export interface SyncPlan {
  insert: ParsedStay[];
  /** Moved, re-labelled, or back after a cancellation (cancelledAt cleared). */
  update: Array<{ id: number; kind: StayKind; checkIn: string; checkOut: string }>;
  cancel: number[];
  /** A feed with no events at all, while stays still to come would be cancelled: kept as they were. */
  suspiciousEmpty: boolean;
}

/**
 * What a fresh read changes. A stay that left the feed is cancelled only if
 * it hadn't ended yet (Airbnb drops old stays from its export; that isn't a
 * cancellation). Its cleaning's done mark is never touched here.
 */
export function planRentalSync(existing: StoredStay[], incoming: ParsedStay[], today: string): SyncPlan {
  const byHash = new Map(existing.map(stay => [stay.uidHash, stay]));
  const incomingHashes = new Set(incoming.map(stay => stay.uidHash));
  const insert: ParsedStay[] = [];
  const update: SyncPlan["update"] = [];
  for (const stay of incoming) {
    const known = byHash.get(stay.uidHash);
    if (!known) {
      insert.push(stay);
    } else if (known.cancelledAt || known.kind !== stay.kind || known.checkIn !== stay.checkIn || known.checkOut !== stay.checkOut) {
      update.push({ id: known.id, kind: stay.kind, checkIn: stay.checkIn, checkOut: stay.checkOut });
    }
  }
  const stillToEnd = addMaintenanceDays(today, -CANCEL_GRACE_DAYS);
  let cancel = existing
    .filter(stay => !stay.cancelledAt && !incomingHashes.has(stay.uidHash) && stay.checkOut >= stillToEnd)
    .map(stay => stay.id);
  const suspiciousEmpty = incoming.length === 0 && cancel.length > 0;
  if (suspiciousEmpty) cancel = [];
  return { insert, update, cancel, suspiciousEmpty };
}

export interface TurnoverStay {
  id: number;
  kind: StayKind;
  checkIn: string;
  checkOut: string;
  cancelledAt: Date | null;
  cleanedAt: Date | null;
  cleanedBy: string | null;
  checklistDone: string[];
}

export type CleaningStatus = "done" | "overdue" | "today" | "upcoming";

export interface Turnover {
  /** The stay whose checkout this cleaning follows. */
  stayId: number;
  /** The cleaning's day: the guests' checkout. */
  date: string;
  guestsCheckIn: string;
  /** The deadline: the next guests' arrival day, if any is booked. */
  nextCheckIn: string | null;
  sameDay: boolean;
  status: CleaningStatus;
  /** The stay was cancelled after its cleaning was already done. */
  cancelled: boolean;
  cleanedAt: string | null;
  cleanedBy: string | null;
  checklistDone: string[];
}

/** Undone cleanings this many days past their day still show, as overdue. Done ones show this long too. */
export const OVERDUE_DAYS = 14;

/**
 * Turnover cleanings from a property's stays (every calendar of it): one per
 * guest stay, on its checkout day, due before the next guests' arrival. A
 * cancelled stay's cleaning goes away unless it was done. The same dates
 * reserved on two calendars (a channel manager and Airbnb) are one cleaning.
 */
export function turnoversFrom(stays: TurnoverStay[], today: string): Turnover[] {
  const active = stays.filter(stay => stay.kind === "reserved" && !stay.cancelledAt);
  const arrivals = [...new Set(active.map(stay => stay.checkIn))].sort();
  const earliest = addMaintenanceDays(today, -OVERDUE_DAYS);
  const byDates = new Map<string, TurnoverStay>();
  for (const stay of stays) {
    if (stay.kind !== "reserved") continue;
    if (stay.cancelledAt && !stay.cleanedAt) continue;
    if (stay.checkOut < earliest) continue;
    const key = `${stay.checkIn}|${stay.checkOut}`;
    const other = byDates.get(key);
    // Prefer the one marked done, then the one still booked.
    if (!other || (!other.cleanedAt && stay.cleanedAt) || (!!other.cleanedAt === !!stay.cleanedAt && other.cancelledAt && !stay.cancelledAt)) {
      byDates.set(key, stay);
    }
  }
  return [...byDates.values()].map(stay => {
    const nextCheckIn = arrivals.find(date => date >= stay.checkOut && date !== stay.checkIn) ?? null;
    const status: CleaningStatus = stay.cleanedAt ? "done"
      : stay.checkOut < today ? "overdue"
      : stay.checkOut === today ? "today"
      : "upcoming";
    return {
      stayId: stay.id,
      date: stay.checkOut,
      guestsCheckIn: stay.checkIn,
      nextCheckIn,
      sameDay: nextCheckIn === stay.checkOut,
      status,
      cancelled: !!stay.cancelledAt,
      cleanedAt: stay.cleanedAt?.toISOString() ?? null,
      cleanedBy: stay.cleanedBy,
      checklistDone: stay.checklistDone,
    };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.stayId - b.stayId);
}

// ── What a parent types ─────────────────────────────────────────────────────

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export function validTime(value: unknown): value is string {
  return typeof value === "string" && TIME.test(value);
}

/** Plain words only: no control characters, links or markup; trimmed and cut. */
export function cleanShortText(value: unknown, max = 60): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (!text || /https?:|www\./i.test(text)) return null;
  return text.slice(0, max);
}

export const MAX_CHECKLIST_ITEMS = 15;

/** The per-stay checklist: up to 15 distinct short items, or null if it isn't a list. */
export function cleanChecklist(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const entry of value) {
    const item = cleanShortText(entry);
    if (item && !items.some(existing => existing.toLowerCase() === item.toLowerCase())) items.push(item);
    if (items.length >= MAX_CHECKLIST_ITEMS) break;
  }
  return items;
}

// Wires lib/calendarSorting.ts to the database and OpenAI, and gives the wall
// screen (summary and voice) its calendar with work events left out when the
// household turned on "Wall screen shows family events only".
import { db, calendarEventSortsTable, kioskCalendarFilterTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { createCalendarSorter, type EventKind, type SortStore, type SortedBy, type SortingClient, type StoredSort } from "./calendarSorting";
import { CALENDAR_WAIT_MS, getKioskCalendar, type KioskCalendarEvent } from "./kioskFeeds";
import type { CalendarSource } from "./kioskFeedSettings";

/** How long the wall screen waits for the AI; later answers are used on its next refresh. */
const SCREEN_SORT_WAIT_MS = 1_500;
/** Settings can wait longer, so a parent sees real answers. */
const SETTINGS_WAIT_MS = 8_000;
const SETTINGS_LIST_MAX = 60;

const missingTable = (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === "42P01"
  || (err as { cause?: { code?: string } })?.cause?.code === "42P01";

/** AI sorts not touched for this long are deleted (titles of past one-off events). Corrections stay. */
const PRUNE_AFTER_DAYS = 90;
const prunedAt = new Map<number, number>();

const dbStore: SortStore = {
  async load(householdId) {
    if (Date.now() - (prunedAt.get(householdId) ?? 0) > 24 * 60 * 60_000) {
      prunedAt.set(householdId, Date.now());
      await db.delete(calendarEventSortsTable).where(and(
        eq(calendarEventSortsTable.householdId, householdId),
        eq(calendarEventSortsTable.sortedBy, "ai"),
        sql`${calendarEventSortsTable.updatedAt} < now() - make_interval(days => ${PRUNE_AFTER_DAYS})`,
      )).catch(() => undefined);
    }
    const rows = await db.select({ key: calendarEventSortsTable.eventKey, kind: calendarEventSortsTable.kind, by: calendarEventSortsTable.sortedBy })
      .from(calendarEventSortsTable).where(eq(calendarEventSortsTable.householdId, householdId))
      // Before migration 0053 the table doesn't exist: nothing stored yet.
      .catch(err => { if (missingTable(err)) return []; throw err; });
    const sorts = new Map<string, StoredSort>();
    for (const row of rows) {
      if ((row.kind === "family" || row.kind === "work") && (row.by === "ai" || row.by === "parent")) sorts.set(row.key, { kind: row.kind, by: row.by });
    }
    return sorts;
  },
  async save(householdId, key, sort) {
    await db.insert(calendarEventSortsTable)
      .values({ householdId, eventKey: key, kind: sort.kind, sortedBy: sort.by })
      .onConflictDoUpdate({
        target: [calendarEventSortsTable.householdId, calendarEventSortsTable.eventKey],
        set: { kind: sort.kind, sortedBy: sort.by, updatedAt: sql`now()` },
        // The AI never replaces a parent's correction.
        ...(sort.by === "ai" ? { setWhere: sql`${calendarEventSortsTable.sortedBy} = 'ai'` } : {}),
      });
  },
  async remove(householdId, key) {
    await db.delete(calendarEventSortsTable)
      .where(and(eq(calendarEventSortsTable.householdId, householdId), eq(calendarEventSortsTable.eventKey, key)));
  },
};

// The SDK's overloads, adapted to the small shape calendarSorting.ts uses.
const sortingClient: SortingClient = {
  chat: {
    completions: {
      create: (body, options) => openai.chat.completions.create(
        body as unknown as Parameters<typeof openai.chat.completions.create>[0] & { stream?: false },
        options,
      ) as unknown as ReturnType<SortingClient["chat"]["completions"]["create"]>,
    },
  },
};

export const calendarSorter = createCalendarSorter({
  client: () => sortingClient,
  store: dbStore,
  // Only the kind of failure, never event titles.
  warn: (message, code) => console.warn(message, code),
});

/** Whether the wall screen shows family events only. Off unless a household admin turned it on. */
export async function getFamilyOnly(householdId: number): Promise<boolean> {
  const row = await db.select({ familyOnly: kioskCalendarFilterTable.familyOnly })
    .from(kioskCalendarFilterTable).where(eq(kioskCalendarFilterTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0053 the table doesn't exist yet: the switch is off.
      if (!missingTable(err)) console.error("Failed to read the family events setting", (err as { code?: string })?.code ?? (err as Error)?.name);
      return null;
    });
  return row?.familyOnly ?? false;
}

export async function saveFamilyOnly(householdId: number, familyOnly: boolean): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskCalendarFilterTable)
    .values({ householdId, familyOnly, updatedAt })
    .onConflictDoUpdate({ target: kioskCalendarFilterTable.householdId, set: { familyOnly, updatedAt } });
}

export type ScreenCalendarEvent = Omit<KioskCalendarEvent, "sortKey">;

function forScreen(event: KioskCalendarEvent): ScreenCalendarEvent {
  const { sortKey: _sortKey, ...rest } = event;
  return rest;
}

/**
 * The calendar the wall screen shows and the voice talks about: every event,
 * or with the switch on, only family ones. Anything not sorted yet counts as
 * family.
 */
export async function getWallScreenCalendar(
  householdId: number,
  sources: CalendarSource[],
  days?: number,
  waitMs = CALENDAR_WAIT_MS,
): Promise<{ events: ScreenCalendarEvent[]; errors: string[]; pending: string[] }> {
  const started = Date.now();
  const [calendar, familyOnly] = await Promise.all([getKioskCalendar(sources, days, waitMs), getFamilyOnly(householdId)]);
  if (!familyOnly || calendar.events.length === 0) return { ...calendar, events: calendar.events.map(forScreen) };
  // Stay inside the screen's overall wait where possible (PR #19: never sit on Loading).
  const sortWait = Math.max(250, Math.min(SCREEN_SORT_WAIT_MS, waitMs - (Date.now() - started)));
  const sorted = await calendarSorter.sort(householdId, sources, calendar.events, sortWait)
    .catch(() => calendar.events.map(event => ({ event, kind: "family" as EventKind, by: "unsorted" as SortedBy })));
  return { ...calendar, events: sorted.filter(result => result.kind === "family").map(result => forScreen(result.event)) };
}

export interface SortedEventSummary {
  key: string;
  title: string;
  start: string;
  allDay: boolean;
  calendar: string;
  kind: EventKind;
  by: SortedBy;
}

/** For Settings: how the next two weeks' events were sorted, one row per title and calendar. */
export async function listSortedEvents(householdId: number, sources: CalendarSource[]): Promise<{ events: SortedEventSummary[]; pending: string[]; errors: string[] }> {
  if (sources.length === 0) return { events: [], pending: [], errors: [] };
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const upcoming = calendar.events.filter(event => event.allDay
    ? (event.end ?? event.start) > today || event.start === today
    : new Date(event.end ?? event.start).getTime() >= now);
  const seen = new Set<string>();
  const unique = upcoming.filter(event => !seen.has(event.sortKey) && seen.add(event.sortKey));
  const sorted = await calendarSorter.sort(householdId, sources, unique, SETTINGS_WAIT_MS);
  // Everything hidden comes first, so a parent can always see and correct it.
  const hiddenFirst = [...sorted.filter(result => result.kind === "work"), ...sorted.filter(result => result.kind !== "work")];
  return {
    events: hiddenFirst.slice(0, SETTINGS_LIST_MAX).map(({ event, kind, by }) => ({
      key: event.sortKey, title: event.title, start: event.start, allDay: event.allDay, calendar: event.calendar, kind, by,
    })),
    pending: calendar.pending,
    errors: calendar.errors,
  };
}

/** Whether `key` belongs to one of the household's current events (so corrections can't fill the table with junk). */
export async function isCurrentEventKey(sources: CalendarSource[], key: string): Promise<boolean> {
  if (sources.length === 0) return false;
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  return calendar.events.some(event => event.sortKey === key);
}

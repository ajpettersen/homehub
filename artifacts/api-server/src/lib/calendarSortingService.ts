// Wires lib/calendarSorting.ts to the database and OpenAI, and gives the wall
// screen (summary and voice) its calendar with each event marked family or
// work, and work events left out when the household turned on "Wall screen
// shows family events only".
import { db, calendarEventSortsTable, kioskCalendarFilterTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { createCalendarSorter, type EventKind, type SortStore, type SortedBy, type SortingClient, type StoredSort } from "./calendarSorting";
import { collapseDuplicateParents, collapseIds, isWholeFamily, mergeDuplicates, type AssignedBy } from "./calendarPeople";
import { getFamilyColor } from "./familyColor";
import { DEFAULT_THEME_ID, THEME_FAMILY_COLORS } from "./householdTheme";
import { householdPeople, peopleAssigner, type HouseholdPerson } from "./calendarPeopleService";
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

/**
 * Whether the wall screen (and the app's calendar) shows family events only.
 * On unless a household admin turned it off: work stuff isn't for the kitchen.
 */
export async function getFamilyOnly(householdId: number): Promise<boolean> {
  const row = await db.select({ familyOnly: kioskCalendarFilterTable.familyOnly })
    .from(kioskCalendarFilterTable).where(eq(kioskCalendarFilterTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0053 the table doesn't exist yet: the default.
      if (!missingTable(err)) console.error("Failed to read the family events setting", (err as { code?: string })?.code ?? (err as Error)?.name);
      return null;
    });
  return row?.familyOnly ?? true;
}

export async function saveFamilyOnly(householdId: number, familyOnly: boolean): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskCalendarFilterTable)
    .values({ householdId, familyOnly, updatedAt })
    .onConflictDoUpdate({ target: kioskCalendarFilterTable.householdId, set: { familyOnly, updatedAt } });
}

/** A person an event is for, as the screen and app draw them. */
export interface EventPerson { id: string; name: string; color: string; initials: string }

/**
 * An event as the wall screen, the app and voice get it: only these fields
 * (never the description, attendees or hashes the server read).
 */
export interface ScreenCalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  /** The first calendar it came from. */
  calendar: string;
  /** Every calendar it came from, when the same event was on more than one. */
  calendars: string[];
  kind: EventKind;
  /** Who it's for, in their colours; empty for everyone or unknown. */
  people: EventPerson[];
}

/**
 * The calendar the wall screen shows and the voice talks about, each event
 * marked family or work (the screen shows work ones quieter) and with the
 * people it's for. With the switch on, only family ones. The same event on
 * several calendars shows once, with everyone's people. Anything not sorted
 * yet counts as family; anything not read yet falls back to names in its
 * title. Both AI steps are bounded by their caches and daily caps.
 */
export async function getWallScreenCalendar(
  householdId: number,
  sources: CalendarSource[],
  days?: number,
  waitMs = CALENDAR_WAIT_MS,
): Promise<{ events: ScreenCalendarEvent[]; errors: string[]; pending: string[] }> {
  const started = Date.now();
  const [calendar, familyOnly, people, familyColor] = await Promise.all([
    getKioskCalendar(sources, days, waitMs),
    getFamilyOnly(householdId),
    householdPeople(householdId).catch(() => [] as HouseholdPerson[]),
    getFamilyColor(householdId).catch(() => THEME_FAMILY_COLORS[DEFAULT_THEME_ID]),
  ]);
  const remaining = () => waitMs - (Date.now() - started);
  // Stay inside the screen's overall wait where possible (PR #19: never sit on Loading).
  const sortWait = Math.max(250, Math.min(SCREEN_SORT_WAIT_MS, remaining()));
  const sorted = await calendarSorter.sort(householdId, sources, calendar.events, sortWait)
    .catch(() => calendar.events.map(event => ({ event, kind: "family" as EventKind, by: "unsorted" as SortedBy })));
  const shown = sorted.filter(result => !familyOnly || result.kind === "family");

  // Who each is for. Work events aren't sent to the AI (they fall back to names).
  const peopleWait = Math.max(250, Math.min(SCREEN_SORT_WAIT_MS, remaining()));
  const kindOf = new Map(shown.map(result => [result.event, result.kind]));
  const assigned = await peopleAssigner.assign(householdId, people, shown.map(result => result.event), peopleWait, event => kindOf.get(event) === "family")
    .catch(() => shown.map(() => ({ memberIds: [] as number[], by: "none" as AssignedBy })));

  // "AJ" and "AJ Pettersen" show as one person until a parent merges them.
  const shownPeople = collapseDuplicateParents(people);
  const byId = new Map(shownPeople.people.map(person => [person.id, person]));
  const merged = mergeDuplicates(shown.map((result, index) => ({
    id: result.event.id,
    title: result.event.title,
    start: result.event.start,
    end: result.event.end,
    allDay: result.event.allDay,
    calendar: result.event.calendar,
    kind: result.kind,
    people: collapseIds(assigned[index]?.memberIds ?? [], shownPeople.idOf),
    peopleBy: assigned[index]?.by,
  })));
  const events: ScreenCalendarEvent[] = merged.map(event => ({
    id: event.id,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    calendar: event.calendar,
    calendars: event.calendars,
    kind: event.kind,
    // The whole family shows once, in the Family colour; otherwise the main person comes first.
    people: isWholeFamily(event.people, shownPeople.people)
      ? [{ id: "family", name: "Family", color: familyColor, initials: "F" }]
      : event.people.flatMap(id => {
        const person = byId.get(id);
        return person ? [{ id: String(person.id), name: person.name, color: person.color, initials: person.initials }] : [];
      }),
  }));
  return { events, errors: calendar.errors, pending: calendar.pending };
}

export interface SortedEventSummary {
  key: string;
  title: string;
  start: string;
  allDay: boolean;
  calendar: string;
  kind: EventKind;
  by: SortedBy;
  /** For choosing who it's for: the event series' key, its people and how they were picked. */
  seriesKey: string;
  people: number[];
  peopleBy: AssignedBy;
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
  const hiddenFirst = [...sorted.filter(result => result.kind === "work"), ...sorted.filter(result => result.kind !== "work")]
    .slice(0, SETTINGS_LIST_MAX);
  const people = await householdPeople(householdId).catch(() => [] as HouseholdPerson[]);
  const kindOf = new Map(hiddenFirst.map(result => [result.event, result.kind]));
  const assigned = await peopleAssigner.assign(householdId, people, hiddenFirst.map(result => result.event), SETTINGS_WAIT_MS, event => kindOf.get(event) === "family")
    .catch(() => hiddenFirst.map(() => ({ memberIds: [] as number[], by: "none" as AssignedBy })));
  return {
    events: hiddenFirst.map(({ event, kind, by }, index) => ({
      key: event.sortKey, title: event.title, start: event.start, allDay: event.allDay, calendar: event.calendar, kind, by,
      seriesKey: event.seriesKey, people: assigned[index]?.memberIds ?? [], peopleBy: assigned[index]?.by ?? "none",
    })),
    pending: calendar.pending,
    errors: calendar.errors,
  };
}

/** Whether `key` is the series key of one of the household's current events (so choices can't fill the table with junk). */
export async function isCurrentSeriesKey(sources: CalendarSource[], key: string): Promise<boolean> {
  if (sources.length === 0) return false;
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  return calendar.events.some(event => event.seriesKey === key);
}

/** Whether `key` belongs to one of the household's current events (so corrections can't fill the table with junk). */
export async function isCurrentEventKey(sources: CalendarSource[], key: string): Promise<boolean> {
  if (sources.length === 0) return false;
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  return calendar.events.some(event => event.sortKey === key);
}

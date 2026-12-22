// "Home today": storage (migration 0142, `kid_home_today`). The rules are in
// lib/kidHomeTodayRules.ts. Reads skip the table until 0142 is applied (no
// kid is home); writes then throw HomeTodayNotReady, which the route answers
// with 503.
//
// Only the signed-in app writes it (routes/homeToday.ts, parents and Harper's
// key). The wall screen's summary and Homie only read it: neither imports
// setHomeToday (test:kid-home-today checks).

import { and, eq, inArray, lt } from "drizzle-orm";
import { db, familyMembersTable, kidHomeTodayTable, kioskDeparturesTable } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { KIDS_BY_AGE } from "./chorePoints";
import { homeOn, homeTodayCounts, pruneBefore } from "./kidHomeTodayRules";
import { loadSchoolCalendar } from "./schoolCalendars";
import { schoolDayOn } from "./schoolCalendar";

export class HomeTodayNotReady extends Error {
  constructor() {
    super("kid_home_today isn't there yet (migration 0142)");
    this.name = "HomeTodayNotReady";
  }
}

/**
 * The household's kids home on `today` (the caller's local date), by member
 * id. An empty list before 0142 (`ready: false`).
 */
export async function homeTodayIds(householdId: number, today: string): Promise<{ ids: number[]; ready: boolean }> {
  try {
    const rows = await db.select({ memberId: kidHomeTodayTable.familyMemberId, onDate: kidHomeTodayTable.onDate })
      .from(kidHomeTodayTable)
      .where(and(eq(kidHomeTodayTable.householdId, householdId), eq(kidHomeTodayTable.onDate, today)));
    return { ids: homeOn(rows, today), ready: true };
  } catch (err) {
    if (isMissingTable(err)) return { ids: [], ready: false };
    throw err;
  }
}

/**
 * Whether today is a school day for Home today (`homeTodayCounts`): a weekday,
 * not a day off on the school calendar, and not Calendar's one-tap "No school
 * today". The app's GET and Homie read it this way; the wall screen's summary
 * applies the same rule to what it has already loaded (routes/kiosk.ts).
 */
export async function homeTodaySchoolDay(householdId: number, timeZone: string, today: string): Promise<boolean> {
  const [calendar, departures] = await Promise.all([
    loadSchoolCalendar(householdId, timeZone, today, today).catch(() => ({ days: null, departureRules: {} })),
    db.select().from(kioskDeparturesTable).where(eq(kioskDeparturesTable.householdId, householdId))
      .catch(err => { if (isMissingTable(err)) return []; throw err; }),
  ]);
  return homeTodayCounts({ calendarSchoolDay: schoolDayOn(calendar.days, today).school, departures, departureRules: calendar.departureRules, today });
}

/** The household's kids, oldest first, with whether each is home today (the app's switch). */
export async function homeTodayKids(householdId: number, today: string): Promise<{
  kids: Array<{ id: number; name: string; color: string | null; home: boolean }>;
  ready: boolean;
}> {
  const [kids, home] = await Promise.all([
    db.select({ id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color })
      .from(familyMembersTable)
      .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")))
      .orderBy(...KIDS_BY_AGE),
    homeTodayIds(householdId, today),
  ]);
  const ids = new Set(home.ids);
  return { kids: kids.map(kid => ({ ...kid, home: ids.has(kid.id) })), ready: home.ready };
}

/** First names of the kids home today, oldest first (Homie's line). */
export async function homeTodayNames(householdId: number, today: string): Promise<string[]> {
  const { ids } = await homeTodayIds(householdId, today);
  if (ids.length === 0) return [];
  const rows = await db.select({ name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child"), inArray(familyMembersTable.id, ids)))
    .orderBy(...KIDS_BY_AGE);
  return rows.map(row => row.name.trim().split(/\s+/)[0] ?? "").filter(Boolean);
}

/** A child of this household, or null (a parent, a pet, someone else's kid). */
export async function childOfHousehold(householdId: number, memberId: number): Promise<{ id: number; name: string } | null> {
  const [row] = await db.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")))
    .limit(1);
  return row ?? null;
}

/**
 * Sets or clears one kid's Home today for `today`. Returns whether anything
 * changed. Rows more than two days old are deleted on the way (only today's
 * ever counts). Throws HomeTodayNotReady before 0142.
 */
export async function setHomeToday(householdId: number, memberId: number, today: string, home: boolean): Promise<boolean> {
  try {
    return await db.transaction(async tx => {
      await tx.delete(kidHomeTodayTable)
        .where(and(eq(kidHomeTodayTable.householdId, householdId), lt(kidHomeTodayTable.onDate, pruneBefore(today))));
      if (home) {
        const added = await tx.insert(kidHomeTodayTable)
          .values({ householdId, familyMemberId: memberId, onDate: today })
          .onConflictDoNothing()
          .returning({ memberId: kidHomeTodayTable.familyMemberId });
        return added.length > 0;
      }
      const removed = await tx.delete(kidHomeTodayTable)
        .where(and(
          eq(kidHomeTodayTable.householdId, householdId),
          eq(kidHomeTodayTable.familyMemberId, memberId),
          eq(kidHomeTodayTable.onDate, today),
        ))
        .returning({ memberId: kidHomeTodayTable.familyMemberId });
      return removed.length > 0;
    });
  } catch (err) {
    if (isMissingTable(err)) throw new HomeTodayNotReady();
    throw err;
  }
}

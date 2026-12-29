import { Router } from "express";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  workoutExercisesTable,
  workoutParticipantsTable,
  workoutsTable,
} from "@workspace/db";
import {
  KIOSK_COOKIE_NAME,
  KIOSK_COOKIE_OPTIONS,
  createKioskCookieValue,
  getKioskScope,
  getPairingKey,
  legacyScreenId,
  readCookie,
  readKioskCookie,
  requireAnyKioskScreen,
  requireWorkoutScreen,
} from "../lib/kioskAccess";
import { createKioskScreen } from "../lib/kioskScreens";
import { requireGymUnlocked } from "../lib/gymScreen";
import { allowWeight, saveWeight, takesWeight, validWeight, weightsFor, weightsOnExercise } from "../lib/workoutWeights";
import { workoutClock, workoutScreenOrder } from "../lib/gymWorkouts";
import { dateInMaintenanceTimeZone } from "../lib/maintenanceDates";
import { workoutTimezone } from "../lib/workoutReminders";
import { isGymSection } from "../lib/gymSections";
import { markSection, sectionedExercises, sectionStates, tappedAt } from "../lib/workoutSections";
import { getDisplaySettings } from "../lib/kioskDisplaySettings";
import { getHouseholdTheme } from "../lib/householdThemeSettings";
import { getClockFont } from "../lib/kioskClockFont";

// The gym screen (a paired screen whose role is "workout", picked in Settings
// → Wall screen → Screens). It sees today's workouts for the adults picked for
// that screen (what Harper or the app dated today, refreshed every minute)
// and can check one off or undo that, nothing else; behind the screen's PIN
// when it has one (lib/gymScreen.ts). The home screen never reaches these
// routes, and this screen never reaches the home screen's
// (lib/kioskAccess.ts). Logs never include workout contents.

const router = Router();

/**
 * Which screen this is, so /kiosk can open the right page, and the household's
 * font (Settings → Wall screen → Font: an id only), which both pages wear. Any
 * paired screen.
 */
router.get("/kiosk/screen", requireAnyKioskScreen, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  let screen = scope.screen;
  // A screen paired before 0106 (an old cookie without an id): give it its
  // row (it starts "home") and a cookie with the id, so it shows in Settings →
  // Wall screen → Screens. Before 0106 it stays as it is.
  const key = getPairingKey();
  const raw = readCookie(req.headers.cookie, KIOSK_COOKIE_NAME) ?? "";
  if (key && readKioskCookie(key, raw)?.screenId === null) {
    try {
      // The id comes from the old cookie itself, so asking again (or a cookie
      // the browser didn't keep) finds the same screen instead of a new one.
      screen = screen ?? await createKioskScreen(scope.householdId, legacyScreenId(key, raw));
      if (screen) res.cookie(KIOSK_COOKIE_NAME, createKioskCookieValue(key, screen.id), KIOSK_COOKIE_OPTIONS);
    } catch (err) {
      // At the cap or a database hiccup: it keeps working as the home screen.
      req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Couldn't give a wall screen an id");
      screen = scope.screen;
    }
  }
  res.json({ role: screen?.role ?? scope.role, name: screen?.name ?? "Wall screen", clockFont: await getClockFont(scope.householdId) });
});

function screenToday(timezone: string): string {
  return dateInMaintenanceTimeZone(timezone);
}

/** The screen's people that are still parents of this household. */
async function screenPeople(householdId: number, memberIds: number[]) {
  if (!memberIds.length) return [];
  const rows = await db.select({ id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color })
    .from(familyMembersTable)
    .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "parent"), inArray(familyMembersTable.id, memberIds)));
  return memberIds.map(id => rows.find(row => row.id === id)).filter(row => row !== undefined);
}

const sessionDate = sql<string>`COALESCE(${workoutsTable.scheduledDate}, ${workoutsTable.workoutDate})`;

/** Today's workouts that include at least one of the screen's people, in the screen's order. */
async function todaysWorkoutIds(householdId: number, peopleIds: number[], today: string): Promise<number[]> {
  if (!peopleIds.length) return [];
  const rows = await db.selectDistinct({ id: workoutsTable.id, createdAt: workoutsTable.createdAt, scheduledTime: workoutsTable.scheduledTime }).from(workoutsTable)
    .innerJoin(workoutParticipantsTable, eq(workoutsTable.id, workoutParticipantsTable.workoutId))
    .innerJoin(familyMembersTable, eq(workoutParticipantsTable.memberId, familyMembersTable.id))
    .where(and(
      eq(familyMembersTable.householdId, householdId),
      inArray(workoutParticipantsTable.memberId, peopleIds),
      sql`${sessionDate} = ${today}`,
      ne(workoutsTable.sessionStatus, "cancelled"),
    ))
    .orderBy(asc(workoutsTable.createdAt), asc(workoutsTable.id))
    .limit(50);
  return workoutScreenOrder(rows).slice(0, 12).map(row => row.id);
}

router.get("/kiosk/workout/today", requireWorkoutScreen, requireGymUnlocked, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const screen = scope.screen!;
  try {
    const display = getDisplaySettings(scope.householdId).catch(() => null);
    const theme = getHouseholdTheme(scope.householdId).catch(() => null);
    const timezone = await workoutTimezone(scope.householdId, req.query.timezone);
    const today = screenToday(timezone);
    const people = await screenPeople(scope.householdId, screen.memberIds);
    const ids = await todaysWorkoutIds(scope.householdId, people.map(person => person.id), today);
    const [workouts, participants, sectioned] = ids.length ? await Promise.all([
      db.select().from(workoutsTable).where(inArray(workoutsTable.id, ids)),
      db.select({ workoutId: workoutParticipantsTable.workoutId, id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color })
        .from(workoutParticipantsTable)
        .innerJoin(familyMembersTable, eq(workoutParticipantsTable.memberId, familyMembersTable.id))
        .where(inArray(workoutParticipantsTable.workoutId, ids))
        .orderBy(asc(workoutParticipantsTable.createdAt)),
      sectionedExercises(db, ids),
    ]) : [[], [], new Map() as Awaited<ReturnType<typeof sectionedExercises>>];
    const exercises = [...sectioned.values()].flat();
    const sections = await sectionStates(db, workouts, sectioned);
    // Each card's people picked for this screen, and their weight per exercise (today's, else their last; on a shared
    // card only weights logged together). The planned weight never changes.
    const onScreen = new Set(people.map(person => person.id));
    const cardPeople = (workoutId: number) => participants.filter(row => row.workoutId === workoutId && onScreen.has(row.id)).map(row => row.id);
    const weightsByWorkout = new Map(await Promise.all(ids.map(async id => [id, await weightsFor(db, scope.householdId, cardPeople(id),
      exercises.filter(row => row.workoutId === id).map(row => row.name), today)] as const)).catch(err => {
      req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to read gym weights");
      return [] as Array<readonly [number, null]>;
    }));
    res.json({
      screenName: screen.name,
      date: today,
      people: people.map(person => ({ id: String(person.id), name: person.name, color: person.color })),
      workouts: ids.map(id => workouts.find(workout => workout.id === id)!).filter(Boolean).map(workout => ({
        id: String(workout.id),
        title: workout.title,
        // Harper's (or the app's) time of day for it, shown on its card; the screen keeps no time of its own.
        scheduledTime: workoutClock(workout.scheduledTime),
        // Planned workouts can be checked off here; logged ones are already done.
        planned: workout.scheduledDate !== null,
        done: workout.sessionStatus === "completed",
        status: workout.sessionStatus,
        durationMinutes: workout.durationMinutes,
        // Only household family members are listed; the workout's own notes stay in the app.
        participants: participants.filter(row => row.workoutId === workout.id)
          .map(row => ({ id: String(row.id), name: row.name, color: row.color })),
        // Its sections in order, each with when it was checked off here (the last one's check is the workout's).
        sections: sections.get(workout.id) ?? [],
        exercises: exercises.filter(row => row.workoutId === workout.id).map(row => ({
          id: String(row.id),
          name: row.name,
          sets: row.sets,
          reps: row.reps,
          weightLbs: row.weightLbs,
          durationSeconds: row.durationSeconds,
          notes: row.notes,
          section: row.section,
          perSide: row.perSide,
          ...(weightsByWorkout.get(workout.id) && takesWeight(row) ? {
            weights: weightsOnExercise(weightsByWorkout.get(workout.id)!, cardPeople(workout.id), row.name),
          } : {}),
        })),
      })),
      display: await display,
      theme: await theme,
    });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to load the workout screen");
    res.status(500).json({ error: "Couldn't load today's workouts." });
  }
});

// Check-offs from a screen are a few a workout: four sections, plus unchecks and corrections.
const CHANGES_PER_DAY = 120;
const CHANGES_PER_MINUTE = 30;
const changes = new Map<string, { day: string; used: number; minute: number; inMinute: number }>();
function takeChange(screenId: string, today: string, now = Date.now()): boolean {
  const minute = Math.floor(now / 60_000);
  let current = changes.get(screenId);
  if (!current || current.day !== today) {
    current = { day: today, used: 0, minute, inMinute: 0 };
    changes.set(screenId, current);
  }
  if (current.minute !== minute) { current.minute = minute; current.inMinute = 0; }
  if (current.used >= CHANGES_PER_DAY || current.inMinute >= CHANGES_PER_MINUTE) return false;
  current.used += 1;
  current.inMinute += 1;
  return true;
}

function workoutIdParam(value: unknown): number | null {
  return typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : null;
}

/**
 * Check off (done: true) or undo (done: false) one of today's planned
 * workouts for the screen's people. Only planned workouts dated today, only
 * scheduled ↔ completed.
 */
async function setDone(req: import("express").Request, res: import("express").Response, done: boolean) {
  const scope = getKioskScope(res);
  const screen = scope.screen!;
  const workoutId = workoutIdParam(req.params.id);
  if (!workoutId) {
    res.status(400).json({ error: "Not a workout." });
    return;
  }
  try {
    const timezone = await workoutTimezone(scope.householdId, req.body?.timezone);
    const today = screenToday(timezone);
    const people = await screenPeople(scope.householdId, screen.memberIds);
    const ids = await todaysWorkoutIds(scope.householdId, people.map(person => person.id), today);
    if (!ids.includes(workoutId)) {
      res.status(404).json({ error: "That isn't one of today's workouts here." });
      return;
    }
    if (!takeChange(screen.id, today)) {
      res.status(429).json({ error: "That's enough changes for today. Use the HomeHub app." });
      return;
    }
    const [updated] = await db.update(workoutsTable)
      .set(done
        ? { sessionStatus: "completed", completedAt: new Date(), followUpDismissedAt: new Date() }
        : { sessionStatus: "scheduled", completedAt: null })
      .where(and(
        eq(workoutsTable.id, workoutId),
        sql`${workoutsTable.scheduledDate} IS NOT NULL`,
        eq(workoutsTable.sessionStatus, done ? "scheduled" : "completed"),
      ))
      .returning({ status: workoutsTable.sessionStatus });
    if (!updated) {
      const [current] = await db.select({ status: workoutsTable.sessionStatus, scheduledDate: workoutsTable.scheduledDate })
        .from(workoutsTable).where(eq(workoutsTable.id, workoutId)).limit(1);
      // Already the way they asked: fine.
      if (current && current.scheduledDate !== null && current.status === (done ? "completed" : "scheduled")) {
        res.json({ done });
        return;
      }
      res.status(409).json({ error: "This workout can't be changed here." });
      return;
    }
    res.json({ done });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to change a workout from the gym screen");
    res.status(500).json({ error: "Couldn't save that." });
  }
}

router.post("/kiosk/workout/:id/complete", requireWorkoutScreen, requireGymUnlocked, (req, res) => setDone(req, res, true));
router.post("/kiosk/workout/:id/reopen", requireWorkoutScreen, requireGymUnlocked, (req, res) => setDone(req, res, false));

/**
 * One section of one of today's planned workouts checked off or unchecked: body { timezone, done, at? }, `at` being
 * when it was tapped if the screen was offline. The last section's check completes the workout at that time, and
 * unchecking it puts it back to scheduled (lib/workoutSections.ts). Repeating one changes nothing.
 */
router.post("/kiosk/workout/:id/sections/:section", requireWorkoutScreen, requireGymUnlocked, async (req, res) => {
  const scope = getKioskScope(res);
  const screen = scope.screen!;
  const workoutId = workoutIdParam(req.params.id);
  const section = req.params.section;
  if (!workoutId || !isGymSection(section) || typeof req.body?.done !== "boolean") {
    res.status(400).json({ error: "Not a section." });
    return;
  }
  try {
    const today = screenToday(await workoutTimezone(scope.householdId, req.body.timezone));
    const people = await screenPeople(scope.householdId, screen.memberIds);
    const ids = await todaysWorkoutIds(scope.householdId, people.map(person => person.id), today);
    if (!ids.includes(workoutId)) {
      res.status(404).json({ error: "That isn't one of today's workouts here." });
      return;
    }
    if (!takeChange(screen.id, today)) {
      res.status(429).json({ error: "That's a lot of changes. Try again in a minute." });
      return;
    }
    const result = await markSection(db, { workoutId, section, done: req.body.done, at: tappedAt(req.body.at) });
    if (result.kind === "missing") res.status(404).json({ error: "That part isn't in the workout any more." });
    else if (result.kind === "closed") res.status(409).json({ error: "This workout can't be changed here." });
    else if (result.kind === "needsMigration") res.status(503).json({ code: "not_ready", error: "Checking off parts isn't switched on yet." });
    else res.json({ done: result.done, sections: result.sections });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to check off a part of a workout");
    res.status(500).json({ error: "Couldn't save that." });
  }
});

/**
 * A participant's weight for an exercise of one of today's workouts on this screen (behind the workouts' PIN):
 * body { timezone, memberId, lbs } (pounds in halves, 0–999.5; null clears today's). The weight is that person's
 * for the exercise's words (lib/workoutWeights.ts); the planned weight never changes. Never logged.
 */
router.post("/kiosk/workout/:id/exercises/:exerciseId/weights", requireWorkoutScreen, requireGymUnlocked, async (req, res) => {
  const scope = getKioskScope(res);
  const screen = scope.screen!;
  const workoutId = workoutIdParam(req.params.id);
  const exerciseId = workoutIdParam(req.params.exerciseId);
  const memberId = typeof req.body?.memberId === "string" && /^\d{1,9}$/.test(req.body.memberId) ? Number(req.body.memberId)
    : typeof req.body?.memberId === "number" && Number.isInteger(req.body.memberId) && req.body.memberId > 0 ? req.body.memberId : null;
  const lbs = req.body?.lbs;
  if (!workoutId || !exerciseId || !memberId || (lbs !== null && !validWeight(lbs))) {
    res.status(400).json({ error: "That weight won't fit." });
    return;
  }
  try {
    const timezone = await workoutTimezone(scope.householdId, req.body?.timezone);
    const today = screenToday(timezone);
    const people = await screenPeople(scope.householdId, screen.memberIds);
    const ids = await todaysWorkoutIds(scope.householdId, people.map(person => person.id), today);
    if (!ids.includes(workoutId) || !people.some(person => person.id === memberId)) {
      res.status(404).json({ error: "That isn't one of today's workouts here." });
      return;
    }
    const [[exercise], [taking]] = await Promise.all([
      db.select().from(workoutExercisesTable).where(and(eq(workoutExercisesTable.id, exerciseId), eq(workoutExercisesTable.workoutId, workoutId))).limit(1),
      db.select({ id: workoutParticipantsTable.memberId }).from(workoutParticipantsTable)
        .where(and(eq(workoutParticipantsTable.workoutId, workoutId), eq(workoutParticipantsTable.memberId, memberId))).limit(1),
    ]);
    if (!exercise || !taking || !takesWeight(exercise)) {
      res.status(404).json({ error: "That exercise doesn't take a weight here." });
      return;
    }
    if (!allowWeight(scope.householdId)) {
      res.status(429).json({ error: "That's a lot of changes. Try again in a bit." });
      return;
    }
    const saved = await saveWeight(db, { householdId: scope.householdId, memberId, name: exercise.name, lbs, day: today, workoutId, exerciseId });
    if (saved.kind === "needsMigration") {
      res.status(503).json({ error: "Weights aren't switched on yet." });
      return;
    }
    res.json({ ok: true, memberId: String(memberId), lbs: saved.lbs });
  } catch (err) {
    req.log.error({ reason: err instanceof Error ? err.name : "unknown" }, "Failed to save a gym weight");
    res.status(500).json({ error: "Couldn't save that." });
  }
});

export default router;

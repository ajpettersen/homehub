// The parents' logged weights (lib/workoutWeights.ts, migration 0156), in the signed-in app. Weights are each
// adult's own health data: a parent sees their own, and another adult's only on workouts both take part in.
// Sharing is judged by who took part when a weight was logged (workout_weight_sharers), never by who is on the
// workout now. Harper's key (the owner, 2026-12-24) may read both parents' weights; adding, changing or deleting one stays
// refused to the key (AGENT_DENY_LIST). Never under /api/kiosk, never voice. Never logs a weight or an exercise.
import { Router, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, familyMembersTable, workoutExercisesTable, workoutParticipantsTable, workoutsTable } from "@workspace/db";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { mayChangeWeight, saveWeight, takesWeight, validWeight, weightHistory, weightsOnWorkout } from "../lib/workoutWeights";

const router = Router();

/** The signed-in parent (their own parent record), or null with the answer sent. */
async function me(res: Response): Promise<{ householdId: number; memberId: number } | null> {
  const scope = requireApprovedLinkedAdult(res);
  if (!scope) return null;
  const [member] = await db.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
    eq(familyMembersTable.id, scope.linkedFamilyMemberId!),
    eq(familyMembersTable.householdId, scope.householdId),
    eq(familyMembersTable.role, "parent"),
  )).limit(1);
  if (!member) {
    res.status(403).json({ error: "Workouts are for parents' own accounts" });
    return null;
  }
  return { householdId: scope.householdId, memberId: member.id };
}

const idOf = (value: unknown) => (typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : null);
const fail = (req: Request, res: Response, what: string, err: unknown) => {
  req.log.error({ errName: err instanceof Error ? err.name : "unknown" }, what);
  res.status(500).json({ error: "Internal server error" });
};

/** A workout of this household with its participants, or null. */
async function workoutWithPeople(householdId: number, workoutId: number) {
  const rows = await db.select({ workout: workoutsTable, memberId: workoutParticipantsTable.memberId })
    .from(workoutsTable)
    .innerJoin(workoutParticipantsTable, eq(workoutParticipantsTable.workoutId, workoutsTable.id))
    .innerJoin(familyMembersTable, eq(familyMembersTable.id, workoutParticipantsTable.memberId))
    .where(and(eq(workoutsTable.id, workoutId), eq(familyMembersTable.householdId, householdId)));
  if (!rows.length) return null;
  return { workout: rows[0].workout, people: rows.map(row => row.memberId) };
}

// Each parent's weights per exercise, latest first: your own, and another parent's logged on workouts you share.
// Harper's key reads both parents' (owner, 2026-12-24). ?recent=N days each (1–30, default 10).
router.get("/workout-weights", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const self = await me(res);
    if (!self) return;
    const parents = await db.select({ id: familyMembersTable.id, name: familyMembersTable.name }).from(familyMembersTable)
      .where(and(eq(familyMembersTable.householdId, self.householdId), eq(familyMembersTable.role, "parent")));
    const recent = Number(req.query.recent) || 10;
    const own = await weightHistory(db, self.householdId, [self.memberId], { recent });
    const others = parents.filter(parent => parent.id !== self.memberId).map(parent => parent.id);
    const theirs = await weightHistory(db, self.householdId, others, { recent, ...(req.homehubAgent ? {} : { sharedWith: self.memberId }) });
    const names = new Map(parents.map(parent => [String(parent.id), parent.name.trim().split(/\s+/)[0] ?? ""]));
    res.json({ people: [...own, ...theirs].map(person => ({ ...person, name: names.get(person.memberId) ?? "" })) });
  } catch (err) {
    fail(req, res, "Failed to read workout weights", err);
  }
});

// A workout's logged weights, for the parents taking part in it (and Harper's key).
router.get("/workout-sessions/:id/weights", async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const self = await me(res);
    if (!self) return;
    const workoutId = idOf(req.params.id);
    if (!workoutId) { res.status(400).json({ error: "Invalid workout id" }); return; }
    const found = await workoutWithPeople(self.householdId, workoutId);
    if (!found || (!found.people.includes(self.memberId) && !req.homehubAgent)) { res.status(404).json({ error: "Workout not found" }); return; }
    const exercises = await db.select().from(workoutExercisesTable).where(eq(workoutExercisesTable.workoutId, workoutId));
    // Yours, and others' logged while you took part; the key sees all.
    const weights = await weightsOnWorkout(db, self.householdId, workoutId, exercises, req.homehubAgent ? undefined : self.memberId);
    // `me`: who is asking, so the app offers adding a weight only for yourself.
    // `takes`: the exercises a new weight may be added to, by the gym screen's rule (takesWeight): not time-only,
    // bodyweight or planned 0. A weight already logged on another can still be fixed or removed.
    res.json({ weights, me: req.homehubAgent ? null : String(self.memberId), takes: exercises.filter(takesWeight).map(exercise => String(exercise.id)) });
  } catch (err) {
    fail(req, res, "Failed to read a workout's weights", err);
  }
});

// Fixes (or with lbs: null, removes) a participant's logged weight on one of this workout's exercises, for the
// workout's own day. Only a parent taking part; never the key.
router.put("/workout-sessions/:id/weights", async (req, res): Promise<void> => {
  try {
    const self = await me(res);
    if (!self) return;
    const workoutId = idOf(req.params.id);
    const exerciseId = idOf(String(req.body?.exerciseId ?? ""));
    const memberId = idOf(String(req.body?.memberId ?? ""));
    const lbs = req.body?.lbs;
    if (!workoutId || !exerciseId || !memberId || (lbs !== null && !validWeight(lbs))) { res.status(400).json({ error: "That weight won't fit (0 to 999.5 lb, in halves)." }); return; }
    const found = await workoutWithPeople(self.householdId, workoutId);
    if (!found || !found.people.includes(self.memberId)) { res.status(404).json({ error: "Workout not found" }); return; }
    const [exercise] = await db.select().from(workoutExercisesTable)
      .where(and(eq(workoutExercisesTable.id, exerciseId), eq(workoutExercisesTable.workoutId, workoutId))).limit(1);
    if (!exercise) { res.status(404).json({ error: "Exercise not found" }); return; }
    // Your own, or another's only when it was logged while you took part (joining later gives nothing).
    const allowed = await mayChangeWeight(db, self.householdId, workoutId, exercise.name, memberId, self.memberId, found.workout.scheduledDate ?? found.workout.workoutDate);
    if (!allowed) { res.status(404).json({ error: "Weight not found" }); return; }
    // Adding follows the gym screen's rule; fixing or removing one already logged always works.
    if (!allowed.logged && !takesWeight(exercise)) { res.status(404).json({ error: "That exercise doesn't take a weight." }); return; }
    // The logged row's own day (a moved workout's weight stays where it was logged), else the workout's.
    const day = allowed.day;
    const saved = await saveWeight(db, { householdId: self.householdId, memberId, name: exercise.name, lbs, day, workoutId, exerciseId });
    if (saved.kind === "needsMigration") { res.status(503).json({ error: "Weights aren't switched on yet." }); return; }
    res.json({ ok: true, lbs: saved.lbs });
  } catch (err) {
    fail(req, res, "Failed to save a workout weight", err);
  }
});

export default router;
